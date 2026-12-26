"""Adaptive contexts use observed GPU memory, never model file size or active-call eviction."""

import json
import time

import pytest

from loadcoach.config import Config
from loadcoach.models import Models, at_context, check_model
from loadcoach.runner import Runner, Server, Ticket
from test_app import fake_llama_server, fake_cards, in_an_empty_folder, gateway, model, ask, alive
from model_form import Form
from test_weightroom import change_model, desk, model_view, sign_in


def adaptive(name="new", maximum=10000):
    return {**model(name + ".gguf", ["GPU0"], **{"ctx-size": maximum, "mib": 1000, "context-mib": True}), "min_context": 2000}


def context(answer):
    arguments = answer.json()["arguments"]
    return int(arguments[arguments.index("--ctx-size") + 1])


def test_three_contexts_are_measured_and_recent_model_survives_shrinking(fake_llama_server, fake_cards):
    models = {"new": adaptive(), "old": model("old.gguf", ["GPU0"], mib=6000), "twin": adaptive()}
    with gateway(fake_llama_server, models, nvidia_smi=fake_cards[0], model_idle_minutes=3) as caller:
        first = ask(caller, "new")
        assert first.status_code == 200 and context(first) == 10000
        listed = caller.get("/loadcoach/models").json()["models"][0]
        assert [(p["context"], p["mib"]) for p in listed["measurements"]] == [(2000, [3000]), (6000, [7000]), (10000, [11000])]
        caller.post("/loadcoach/unload")
        old = ask(caller, "old").json()
        smaller = ask(caller, "new")
        assert smaller.status_code == 200 and context(smaller) == 6000
        assert alive(old["pid"])
        again = ask(caller, "new")
        assert again.json()["pid"] == smaller.json()["pid"]
        assert ask(caller, "twin").json()["pid"] == smaller.json()["pid"]
        listed = caller.get("/loadcoach/models").json()["models"][0]
        assert listed["context_loaded"] == 6000 and listed["flags"]["ctx-size"] == 10000 and not listed["stale"]


def test_failed_maximum_keeps_smaller_success_and_failure_details(fake_llama_server, fake_cards):
    with gateway(fake_llama_server, {"new": adaptive(maximum=20000)}, nvidia_smi=fake_cards[0]) as caller:
        answer = ask(caller, "new")
        assert answer.status_code == 200 and context(answer) == 11000
        points = caller.get("/loadcoach/models").json()["models"][0]["measurements"]
        assert points[0]["mib"] == [3000] and points[1]["mib"] == [12000]
        assert points[2]["mib"] is None and "out of memory" in points[2]["error"]
        caller.post("/loadcoach/unload")
        assert context(ask(caller, "new")) == 11000


def test_waiting_model_wakes_at_idle_expiry_and_uses_maximum(fake_llama_server, fake_cards):
    models = {"new": adaptive(), "old": model("old.gguf", ["GPU0"], mib=13000)}
    with gateway(fake_llama_server, models, nvidia_smi=fake_cards[0], model_idle_minutes=.02, max_wait=10) as caller:
        assert context(ask(caller, "new")) == 10000
        caller.post("/loadcoach/unload")
        old = ask(caller, "old").json()
        began = time.monotonic()
        answer = ask(caller, "new")
        assert answer.status_code == 200 and context(answer) == 10000
        assert time.monotonic() - began >= 1.1 and not alive(old["pid"])


def test_stale_eviction_minimum_boundary_holds_and_finished_time():
    models = Models(":memory:")
    settings = adaptive()
    models.put("new", settings)
    for ctx, size in [(2000, 3000), (6000, 7000), (10000, 11000)]:
        models.measured("new", at_context(settings, ctx), [size])
    runner = Runner(Config(gpus=("GPU0",), card_margin=1000, model_idle_minutes=3), None, models=models)
    runner.seen = {"cards": {0: {"total": 16000, "used": 0}}, "pids": {}}
    old = Server("old", ("GPU0",), model("old.gguf", 1), ready=True, mib=[6000], used=time.monotonic() - 500)
    runner.servers["old"] = old
    assert runner.fit("new", settings, set())[0]["flags"]["ctx-size"] == 6000
    old.mib = [12000]
    assert runner.fit("new", settings, set())[0]["flags"]["ctx-size"] == 2000
    old.mib = [13000]
    assert runner.fit("new", settings, set()) is None  # never go below the minimum
    old.idle_since -= 181
    plan = runner.fit("new", settings, set())
    assert plan[0]["flags"]["ctx-size"] == 10000 and plan[2] == [old]
    runner.holds["old", "voice"] = time.monotonic() + 100
    assert runner.fit("new", settings, set()) is None
    runner.holds.clear()
    ticket = Ticket("old", "user", "here", "normal", server=old)
    runner.running.append(ticket)
    assert runner.fit("new", settings, set()) is None
    runner.release(ticket)
    assert time.monotonic() - old.idle_since < 1
    assert runner.fit("new", settings, set()) is None  # a long answer just finished: still recent


def test_measurement_migration_invalidation_and_range_validation():
    models = Models(":memory:")
    settings = adaptive()
    models.put("new", settings)
    legacy = {"settings": settings, "files": models.stamps(settings), "mib": [11000], "at": 1}
    models.db.execute("UPDATE models SET measured = ?", (json.dumps(legacy),))
    assert models.measure("new")["mib"] == [11000]
    models.measured("new", at_context(settings, 2000), [3000])
    models.measured("new", at_context(settings, 6000), [7000])
    assert models.calibrated("new") and len(models.measurements("new")) == 3
    models.put("new", at_context(settings, 12000))
    assert not models.calibrated("new") and len(models.measurements("new")) == 3
    models.put("new", {**settings, "flags": {**settings["flags"], "cache-type-k": "f16"}})
    assert models.measurements("new") == []
    for minimum in (0, -1, 10001, True, 2.5):
        with pytest.raises(ValueError, match="min_context"):
            check_model("new", {**settings, "min_context": minimum}, ("GPU0",))


def test_context_range_saved_and_shown_on_model_pages(desk, tmp_path):
    browser, _, _ = desk
    file = tmp_path / "example.gguf"
    file.touch()
    sign_in(browser, "jordan")
    Models(str(tmp_path / "loadcoach.db")).put("ranged", {"gpus":1,"min_context":2000,"flags":{"model":str(file),"ctx-size":10000}})
    kept = Models(str(tmp_path / "loadcoach.db"), {"flash-attn": "on"})
    settings = kept.get("ranged")
    assert settings["min_context"] == 2000
    for ctx, size in [(2000, 3000), (6000, 7000), (10000, 11000)]:
        kept.measured("ranged", at_context(settings, ctx), [size])
    view = model_view(browser, "/models/ranged")
    assert ["min_context", "2000"] in Form(view).fields
    # The page says the memory at the minimum and at the maximum, from the copy's measurements. The midpoint is not shown.
    assert view["model"]["min_context"] == 2000 and {one["context"]: one["mib"] for one in view["model"]["measurements"]}.items() >= {2000: [3000], 10000: [11000]}.items()
    copy = browser.get("/api/v1/models").json()["catalogue"]["rows"][0]["placements"][0]["copy"]  # its row's details: Memory at min and at max
    assert copy["min_context"] == 2000 and {one["context"] for one in copy["measurements"]} >= {2000, 10000}
    refused = change_model(browser, "/models/ranged", {"file": str(file), "ctx": "1000", "min_context": "2000", "cards": "1"})
    assert refused.status_code == 422 and "no larger than ctx-size" in refused.json()["error"]["message"]
    assert kept.get("ranged")["flags"]["ctx-size"] == 10000


def test_idle_setting_changes_live_and_resets_to_three_minutes(fake_llama_server):
    with gateway(fake_llama_server, model_idle_minutes=3) as caller:
        for value, expected in [(7, 7), (0, 0), (None, 3)]:
            answer = caller.post("/loadcoach/settings/loadcoach", json={"model_idle_minutes": value})
            assert answer.status_code == 200
            program = next(p for p in answer.json()["programs"] if p["program"] == "loadcoach")
            setting = next(s for s in program["settings"] if s["name"] == "model_idle_minutes")
            assert setting["value"] == expected and setting["when"] == "now"
        assert caller.post("/loadcoach/settings/loadcoach", json={"model_idle_minutes": -1}).status_code == 400


def test_fixed_multicard_split_shrinks_beside_recent_models():
    settings = {**adaptive(), "gpus": 2}
    settings["flags"]["tensor-split"] = [1, 1]
    models = Models(":memory:", first={"new": settings})
    for ctx, size in [(2000, 4000), (6000, 9000), (10000, 13000)]:
        models.measured("new", at_context(settings, ctx), [size, size])
    runner = Runner(Config(gpus=("GPU0", "GPU1"), card_margin=1000, model_idle_minutes=3), None, models=models)
    runner.seen = {"cards": {0: {"total": 16000, "used": 0}, 1: {"total": 16000, "used": 0}}, "pids": {}}
    old = Server("old", ("GPU0",), model("old.gguf", 1), ready=True, mib=[5000])
    runner.servers["old"] = old
    plan = runner.fit("new", settings, set())
    assert plan[0]["flags"]["ctx-size"] == 6000 and plan[1:] == (("GPU0", "GPU1"), [])
    old.idle_since -= 181
    plan = runner.fit("new", settings, set())
    assert plan[0]["flags"]["ctx-size"] == 10000 and plan[2] == [old]


LONG = [{"role": "user", "content": "abcd " * 7000}]  # 7000 fake tokens; about 11700 by the rough byte count


def test_an_idle_model_grows_its_window_for_a_long_request_when_room_frees(fake_llama_server, fake_cards):
    models = {"new": adaptive(), "old": model("old.gguf", ["GPU0"], mib=6000)}
    with gateway(fake_llama_server, models, nvidia_smi=fake_cards[0], model_idle_minutes=.02, max_wait=10) as caller:
        assert context(ask(caller, "new")) == 10000
        caller.post("/loadcoach/unload")
        old = ask(caller, "old").json()
        smaller = ask(caller, "new")  # the old model is still recent, so the window shrinks to fit beside it
        assert context(smaller) == 6000 and smaller.headers["x-loadcoach-context-tokens"] == "6000"
        listed = next(one for one in caller.get("http://front:8442/v1/models").json()["data"] if one["id"] == "new")
        assert listed["context"] == {"guaranteed": 2000, "max": 10000} and "loaded_context" not in listed
        assert listed["locations"][0]["loaded_context"] == 6000
        assert ask(caller, "new").json()["pid"] == smaller.json()["pid"]  # a short request never reloads
        time.sleep(1.3)  # now the old model is stale and its memory counts as room
        grown = ask(caller, "new", messages=LONG)
        assert grown.status_code == 200, grown.text
        assert context(grown) == 10000 and grown.headers["x-loadcoach-context-tokens"] == "10000"
        assert grown.json()["pid"] != smaller.json()["pid"] and not alive(old["pid"])
        assert ask(caller, "new").json()["pid"] == grown.json()["pid"]  # it stays large; no reload back
        growing = caller.get("/loadcoach/events", params={"kind": "model", "what": "growing"}).json()["events"]
        assert len(growing) == 1 and "loaded with 6000" in growing[0]["why"]


def test_a_long_request_without_room_is_refused_with_both_windows_and_nothing_reloads(fake_llama_server, fake_cards):
    models = {"new": adaptive(), "old": model("old.gguf", ["GPU0"], mib=6000)}
    with gateway(fake_llama_server, models, nvidia_smi=fake_cards[0], model_idle_minutes=3) as caller:
        assert context(ask(caller, "new")) == 10000
        caller.post("/loadcoach/unload")
        old = ask(caller, "old").json()
        smaller = ask(caller, "new")
        assert context(smaller) == 6000
        began = time.monotonic()
        refused = ask(caller, "new", messages=LONG)
        assert time.monotonic() - began < 5  # refused at once, not left waiting for room
        problem = refused.json()["error"]
        assert refused.status_code == 400 and problem["code"] == "context_too_small"
        assert problem["type"] == "exceed_context_size_error"  # what the console's chat store recognizes
        assert (problem["loaded_context"], problem["max_context"]) == (6000, 10000)
        assert "loaded with a 6000-token window now and allows up to 10000" in problem["message"]
        assert refused.headers["x-loadcoach-context-tokens"] == "6000"
        assert ask(caller, "new").json()["pid"] == smaller.json()["pid"] and alive(old["pid"])
        endings = caller.get("/loadcoach/events", params={"kind": "request", "limit": 10}).json()["events"]
        logged = next(one for one in endings if one.get("status") == 400)
        assert logged["why"] == "the request exceeds the available context size, try increasing it"  # the engine's own words


def test_context_range_and_refusal_shapes():
    from loadcoach.app import context_range, context_refusal
    assert context_range({"flags": {"model": "m.gguf", "ctx-size": 8192, "parallel": 2}, "min_context": 4096}) == {"guaranteed": 2048, "max": 4096}
    assert context_range({"flags": {"model": "m.gguf", "ctx-size": 8192}}) == {"guaranteed": 8192, "max": 8192}
    assert context_range({"engine": "sdcpp", "flags": {}, "sdcpp": {}}) is None
    raw = json.dumps({"error": {"code": 400, "message": "the request exceeds the available context size", "type": "exceed_context_size_error"}}).encode()
    at_most = json.loads(context_refusal(raw, "m", 8192, {"guaranteed": 8192, "max": 8192}))["error"]
    assert at_most["code"] == "context_too_small" and "largest window m allows" in at_most["message"]
    assert context_refusal(b'{"error": {"message": "bad grammar"}}', "m", 8192, None) is None
    assert context_refusal(b"not json", "m", 8192, None) is None


def test_a_set_hold_loads_a_large_member_at_the_context_that_leaves_room_for_the_rest(fake_llama_server, fake_cards):
    """Loaded first at its largest context, `new` would leave `say` no room; the hold plans and loads a smaller measured one."""
    models = {"new": adaptive(), "say": model("say.gguf", ["GPU0"], mib=6000)}
    with gateway(fake_llama_server, models, nvidia_smi=fake_cards[0], max_wait=8) as caller:
        assert context(ask(caller, "new")) == 10000  # measured at 2000, 6000 and 10000
        assert ask(caller, "say").status_code == 200
        held = caller.post("/loadcoach/holds", json={"models": ["say", "new"], "seconds": 60})
        assert held.status_code == 201, held.text
        assert held.json()["models"] == ["new", "say"]
        listed = {one["name"]: one for one in caller.get("/loadcoach/models").json()["models"]}
        assert listed["new"]["context_loaded"] == 6000 and listed["say"]["loaded"]
        assert caller.delete(f"/loadcoach/holds/{held.json()['id']}").status_code == 200
        caller.post("/loadcoach/unload")
        assert context(ask(caller, "new")) == 10000  # loaded alone, at its largest: an idle server that would still answer
        held = caller.post("/loadcoach/holds", json={"models": ["new", "say"], "seconds": 60})
        assert held.status_code == 201, held.text
        listed = {one["name"]: one for one in caller.get("/loadcoach/models").json()["models"]}
        assert listed["new"]["context_loaded"] == 6000 and listed["say"]["loaded"]
