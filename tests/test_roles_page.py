"""Checks of the Roles API behind the React studio: a role made, its models weighted, and what it would pick shown."""

import json

import pytest

from loadcoach.models import Models
from loadcoach.roles import Roles
from test_app import gguf
from test_weightroom import desk, sign_in  # noqa: F401  (the first sets a check up)


def change(browser, **body):
    """Send one change to `/api/v1/roles`, as the studio does."""
    return browser.post("/api/v1/roles", json=body)


def test_the_roles_api_makes_a_role_weights_its_models_and_shows_what_it_would_pick(desk, tmp_path):
    browser, _, _ = desk
    kept, roles = Models(str(tmp_path / "loadcoach.db")), Roles(str(tmp_path / "data" / "roles.db"))  # kept on the control node, beside the accounts
    for name in ("strong", "quick"):
        kept.put(name, {"gpus": 1, "flags": {"model": gguf(tmp_path / f"{name}.gguf", general__name=name), "ctx-size": 2048}})
    sign_in(browser, "pat")
    refused = browser.get("/api/v1/roles")
    assert refused.status_code == 403 and refused.json()["error"]["message"] == "You may not manage roles."
    browser.post("/sign-out")
    sign_in(browser, "jordan")
    assert browser.get("/roles").status_code == 200  # the React console page
    found = browser.get("/api/v1/roles").json()
    assert found["roles"] == [] and found["role"] is None and found["picks"] == {}

    wrong = change(browser, do="add", name="a:b", models={"strong": 1})
    assert wrong.status_code == 422 and "with no colon" in wrong.json()["error"]["message"]
    added = change(browser, do="add", name="chat", models={"quick": 1})
    assert added.json() == {"said": "Saved."} and roles.get("chat") == {"models": {"quick": 1}}
    change(browser, do="save", name="chat", models={"quick": 1, "strong": "2.5"})
    assert roles.get("chat") == {"models": {"quick": 1, "strong": 2.5}}
    found = browser.get("/api/v1/roles?role=chat").json()
    assert found["roles"] == ["chat"] and found["role"]["models"] == {"quick": 1, "strong": 2.5}
    assert {"coding", "chat"} <= set(found["presets"]) and found["publication_warning"] == ""
    # What it would pick right now, each way of asking, and why. Nothing is loaded here, so each way comes to the top of the list.
    assert set(found["picks"]) == {"chat", "chat:best", "chat:available", "chat:fast"}
    assert all(pick["picked"] == "strong" for pick in found["picks"].values())
    said = json.dumps(found["picks"])
    assert "the top of the list" in said and "nothing in the list is warm, so the top of it" in said

    # A role is among what the chat page offers, each way of asking for it.
    offered = [model["id"] for model in browser.get("/api/v1/chat").json()["models"]]
    assert {"chat", "chat:best", "chat:available", "chat:fast"} <= set(offered)
    change(browser, do="save", name="chat", models={"quick": "", "strong": 0})  # an emptied weight takes a model out; 0 keeps it listed and out of the picking
    assert roles.get("chat") == {"models": {"strong": 0}}
    removed = change(browser, do="remove", name="chat")
    assert removed.json() == {"said": "Removed the role chat."} and roles.get("chat") is None


@pytest.mark.parametrize("weight", ["NaN", "Infinity", "-Infinity", "1e999", "-1", "true", "invalid"])
def test_an_invalid_role_weight_is_refused_and_keeps_the_saved_role(desk, tmp_path, weight):
    browser, _, _ = desk
    Models(str(tmp_path / "loadcoach.db")).put("small", {"gpus": 1, "flags": {"model": gguf(tmp_path / "small.gguf"), "ctx-size": 2048}})
    roles = Roles(str(tmp_path / "data" / "roles.db"))  # kept on the control node, beside the accounts
    roles.put("chat", {"models": {"small": 1}})
    sign_in(browser, "jordan")
    response = change(browser, do="save", name="chat", models={"small": weight})
    assert response.status_code == 422 and "finite number" in response.json()["error"]["message"]
    assert roles.get("chat") == {"models": {"small": 1}}


def test_benchmark_preferences_requirements_and_invalid_preferences_keep_settings(desk, tmp_path):
    browser, _, _ = desk
    Models(str(tmp_path / "loadcoach.db")).put("small", {"gpus": 1, "flags": {"model": gguf(tmp_path / "small.gguf"), "ctx-size": 2048}})
    roles = Roles(str(tmp_path / "data" / "roles.db"))  # kept on the control node, beside the accounts
    roles.put("chat", {"models": {"small": 1}})
    sign_in(browser, "jordan")
    found = browser.get("/api/v1/roles").json()
    assert {"context", "speed"} <= {one["id"] for one in found["benchmarks"]}
    form = {"do": "save", "name": "chat", "models": {"small": "2"},
            "evidence": {"benchmarks": {"context": "1", "speed": 3, "ifeval": 0}, "missing": "exclude", "stale": "warn", "max_age_days": "30",
                         "requires": {"tokens": "4096", "tools": True, "stays": True}}}
    saved = browser.post("/api/v1/roles", json=form)
    assert saved.json() == {"said": "Saved."}
    settings = roles.get("chat")
    assert settings == {"models": {"small": 2}, "benchmarks": {"context": 1, "speed": 3}, "missing": "exclude", "stale": "warn", "max_age_days": 30,
                        "requires": {"pictures": False, "tools": True, "stays": True, "tokens": 4096}}
    found = browser.get("/api/v1/roles").json()
    assert found["role"]["benchmark_shares"] == {"context": 0.25, "speed": 0.75}
    said = json.dumps(found["picks"])
    assert "no compatible result" in said and "it does not take tools" in said
    for bad in ({"evidence": {**form["evidence"], "benchmarks": {"context": "NaN"}}},
                {"evidence": {**form["evidence"], "requires": {"tokens": "12.5"}}},
                {"loaded_bonus": "NaN"}, {"fast_loaded_bonus": 501}):
        refused = browser.post("/api/v1/roles", json={**form, **bad})
        assert refused.status_code == 422 and roles.get("chat") == settings, bad
    assert browser.post("/api/v1/roles", json={"do": "rename", "name": "chat"}).status_code == 400


def test_roles_reports_failed_publication_and_keeps_accepted_definitions(desk, tmp_path, monkeypatch):
    browser, _, _ = desk
    Models(str(tmp_path / "loadcoach.db")).put("small", {"gpus": 1, "flags": {"model": gguf(tmp_path / "small.gguf"), "ctx-size": 2048}})
    roles = Roles(str(tmp_path / "data" / "roles.db"))  # kept on the control node, beside the accounts
    roles.put("chat", {"models": {"small": 1}})
    sign_in(browser, "jordan")
    assert browser.get("/api/v1/roles").json()["publication_warning"] == ""
    def unavailable(*args, **kwargs):
        raise ValueError("Snapshot publication unavailable.")
    monkeypatch.setattr(browser.app.state.benchmarks.state.store, 'role_snapshot', unavailable)
    found = browser.get("/api/v1/roles").json()
    assert found["publication_warning"] == "Evidence could not be refreshed. LoadCoach keeps the last accepted snapshot."
    assert any(one["id"] == "context" for one in found["benchmarks"]) and "the top of the list" in json.dumps(found["picks"])
    assert roles.get("chat") == {"models": {"small": 1}}
