"""An app is told enough to use a model, and nothing of how the system is built."""

import pytest

from loadcoach.capture import AsAsked
from loadcoach.groups import Group
from loadcoach.users import User
from test_app import SIGNING_IN, fake_llama_server, gateway, in_an_empty_folder, people  # noqa: F401  (two of them set a check up)
from turnstile.accounts import sees_internals
from turnstile.app_view import scrubbed, without_identity

IDENTITY = ("x-loadcoach-model-id", "x-loadcoach-fingerprint", "x-loadcoach-configured-fingerprint", "x-loadcoach-build")


def test_the_site_and_programs_see_inside_and_apps_do_not():
    plain = Group(can=frozenset({"load"}))
    assert sees_internals(None)  # a task's own token
    assert sees_internals(User("pat", "plain", plain, session=True))  # signed in at the site
    assert sees_internals(User("panel", "front", Group(can=frozenset({"sign-in"}))))  # the site's own key
    assert not sees_internals(User("pat", "plain", plain))  # an API key
    assert not sees_internals(User("pat", "plain", plain, session=True, via="kitchen-app"))  # signed in through an app
    assert sees_internals(User("jordan", "admin", Group(can=frozenset({"manage-models"}))))  # reads every model's settings and files anyway
    assert not sees_internals(User("pat", "plain", Group(can=frozenset({"load", "use-tools", "benchmark", "see-log", "hosted"}))))


def test_identity_members_are_taken_out_at_any_depth():
    listed = {"data": [{"id": "small", "model_id": "m", "fingerprint": "f", "build": "b", "content_sha256": "h", "logical_id": "sha256:h",
                        "name_history": [{"name": "old"}], "context": {"max": 2048},
                        "image_workflow": {"family": "sdxl", "qualification": {"last": {"build": "b"}}, "envelope": {}},
                        "locations": [{"machine": "gpu-1", "model_id": "m", "fingerprint": "f", "build": "b", "loaded_context": 2048}]}]}
    assert without_identity(listed) == {"data": [{"id": "small", "context": {"max": 2048}, "image_workflow": {"family": "sdxl"},
                                                  "locations": [{"machine": "gpu-1", "loaded_context": 2048}]}]}
    assert scrubbed("/v1/models") and scrubbed("/v1/models/org/big") and scrubbed("/owg/extractions/x1") and scrubbed("/loadcoach/me")
    assert not scrubbed("/v1/chat/completions") and not scrubbed("/owg/extractions/x1/export") and not scrubbed("/v1/modelsx")


@pytest.mark.parametrize("answer", [b'{"id":"1","system_fingerprint":"b7123-abc","model":"/m/x.gguf"}\n',
                                    b'data: {"model":"/m/x.gguf","system_fingerprint":"b7123-abc"}\n\n',
                                    b'{"system_fingerprint" : "b7123-abc" , "model":"/m/x.gguf"}'])
def test_the_engine_build_is_left_out_of_an_answer(answer):
    relabel = AsAsked("small", "text/event-stream" if answer.startswith(b"data:") else "application/json", False)
    said = relabel.feed(answer) + relabel.end()
    assert b"b7123" not in said and b"system_fingerprint" not in said and b'"model":"small"' in said


def test_an_app_is_not_told_which_exact_model_build_or_weights_answered(fake_llama_server):
    with gateway(fake_llama_server, groups=SIGNING_IN) as caller:
        _, front, keys = people(caller, pat="plain")
        app = keys["pat"]
        signed = caller.post("/loadcoach/sign-in", json={"name": "pat", "password": "correct horse"}, headers=front)
        site = {"authorization": "Bearer " + signed.json()["key"]}

        ask = {"model": "small", "messages": [{"role": "user", "content": "hello"}]}
        by_app, by_site = (caller.post("/v1/chat/completions", json=ask, headers=who) for who in (app, site))
        listed_app, listed_site = (caller.get("/v1/models", headers=who).json()["data"] for who in (app, site))
        one_app = caller.get("/v1/models/small", headers=app).json()
        me_app, me_site = (caller.get("/loadcoach/me", headers=who).json() for who in (app, site))
        by_query = caller.get("/v1/models?key=" + app["authorization"].split()[1]).json()["data"]  # a key in the address is an app's too

    assert by_app.status_code == by_site.status_code == 200
    assert not [header for header in IDENTITY if header in by_app.headers]
    assert all(header in by_site.headers for header in ("x-loadcoach-model-id", "x-loadcoach-fingerprint", "x-loadcoach-build"))
    assert by_app.headers["x-loadcoach-request-id"] and by_app.headers["x-loadcoach-context-tokens"]  # what an app needs stays

    hidden = ("model_id", "fingerprint", "build", "content_sha256", "logical_id", "name_history")
    small_app, small_site = (next(one for one in listed if one["id"] == "small") for listed in (listed_app, listed_site))
    assert not [field for field in hidden if field in small_app or field in one_app or field in by_query[0]]
    assert not [field for location in small_app.get("locations", []) for field in hidden if field in location]
    assert small_app["capabilities"] == small_site["capabilities"] and small_app["context"] == small_site["context"]
    assert "model_id" in small_site and "fingerprint" in small_site and "build" in small_site
    chat_app, chat_site = (me["chat"]["models"]["small"] for me in (me_app, me_site))
    assert "model_id" not in chat_app and "name_history" not in chat_app and "model_id" in chat_site


def test_only_weightroom_s_signed_call_counts_as_the_site(tmp_path):
    import asyncio

    import httpx

    from loadcoach import statement
    from loadcoach.client_origin import SITE_HEADER, sign_site, site_call

    key_file = tmp_path / "weightroom.key"
    key_file.write_text("weightroom's own key\n")
    request = httpx.Request("GET", "http://door:8442/v1/models?x=1", headers={"authorization": "Bearer app-key"})
    asyncio.run(sign_site(request, "weightroom's own key"))

    def scope(path="/v1/models", authorization=b"Bearer app-key", signed=request.headers[SITE_HEADER]):
        return {"method": "GET", "path": path, "raw_path": path.encode(), "query_string": b"x=1",
                "headers": [(b"authorization", authorization), (SITE_HEADER.encode(), signed.encode())]}

    nonces = statement.Nonces()
    assert site_call(scope(), str(key_file), nonces)
    assert not site_call(scope(), str(key_file), nonces)  # a copy of the same call
    assert not site_call(scope(path="/v1/chat/completions"), str(key_file), statement.Nonces())  # bound to its address
    assert not site_call(scope(authorization=b"Bearer other"), str(key_file), statement.Nonces())  # and to its key
    assert not site_call(scope(signed="forged.signature"), str(key_file), statement.Nonces())
    assert not site_call(scope(), "", statement.Nonces())  # no key file here: nothing is the site's by saying so
