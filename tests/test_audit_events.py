"""The event log records every sign-in and permission change, and every refused try at one."""

import json
import time
from urllib.parse import parse_qs, urlsplit

import pytest

from loadcoach.users import code_at
from test_sso import BACK, PEOPLE, VERIFIER, Setup, basic, bearer, fake_llama_server, gateway, in_an_empty_folder  # noqa: F401


def entries(caller, *kinds):
    """(kind, what, user, detail) of each entry of these kinds, oldest first."""
    rows = caller.front.state.log.db.execute("SELECT kind, what, user, detail FROM events ORDER BY id").fetchall()
    return [(kind, what, user, json.loads(detail)) for kind, what, user, detail in rows if kind in kinds]


def test_every_app_entered_is_recorded_also_without_a_new_password(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        first = it.through()
        tokens = it.exchange(first["redirect"]).json()
        it.add("garden", "kitchen")
        garden = caller.post(
            "/owg/sso/apps/garden",
            headers=it.admin,
            json={"title": "Garden", "redirects": [BACK], "groups": ["plain"], "trusted": True, "models": True},
        ).json()
        again = it.authorize(session=first["session"], client_id=garden["client_id"]).json()["redirect"]
        code = parse_qs(urlsplit(again).query)["code"][0]
        known = basic(garden["client_id"], garden["client_secret"])
        form = {"grant_type": "authorization_code", "code": code, "redirect_uri": BACK, "code_verifier": VERIFIER}
        assert caller.post("/oauth/token", headers=known, data=form).status_code == 200
        entered = [(user, said["app"]) for _, what, user, said in entries(caller, "sso") if what == "app-signed-in"]
        assert entered == [("pat", "Kitchen"), ("pat", "Garden")]

        assert caller.post("/oauth/token", headers=basic(garden["client_id"], "wrong"), data=form).status_code == 401
        assert caller.post("/oauth/token", headers=basic("nobody", "wrong"), data=form).status_code == 401
        refused = [said for _, what, _, said in entries(caller, "sso") if what == "client-refused"]
        assert [(said["app"], said["why"]) for said in refused] == [("Garden", "Wrong client secret."), ("", "Unknown or disabled client.")]
        assert refused[1]["client_id"] == "nobody" and "wrong" not in json.dumps([said.get("client_id") for said in refused])

        kitchen = basic(it.app["client_id"], it.app["client_secret"])
        for _ in range(2):  # the second finds nothing to revoke, and records nothing
            assert caller.post("/oauth/revoke", headers=kitchen, data={"token": tokens["refresh_token"]}).status_code == 200
        revoked = [(user, said["app"]) for _, what, user, said in entries(caller, "sso") if what == "token-revoked"]
        assert revoked == [("pat", "Kitchen")]


@pytest.mark.parametrize("console", [False, True])
def test_what_a_sign_in_changes_in_the_account_is_recorded(fake_llama_server, console):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)

        def sign_in(name, password, **more):
            if console:
                return caller.post("/loadcoach/sign-in", headers=it.front, json={"name": name, "password": password, **more})
            return it.sign_in(it.authorize().json()["challenge"], name, password, **more)

        given = caller.post("/loadcoach/users/pat", headers=it.admin, json={"temporary_password": True}).json()["temporary_password"]
        assert sign_in("pat", given, new_password="a battery staple").status_code in (200, 201)
        secret = sign_in("sam", "correct horse").json()["error"]["secret"]
        assert sign_in("sam", "correct horse", code=code_at(secret, int(time.time() // 30))).status_code in (200, 201)
        changed = [(user, said) for _, what, user, said in entries(caller, "user") if what == "changed" and said.get("via") == "sign-in"]
        assert [user for user, _ in changed] == ["pat", "sam"]
        assert changed[0][1]["password"] is True and changed[1][1]["second_step"] == "confirm"
        assert "battery" not in json.dumps(changed) and secret not in json.dumps(changed)


def test_a_refused_change_is_recorded_with_who_tried_what(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        keeper = it.add("kim", "keepers")
        tries = [
            (it.pat, "PATCH", "/loadcoach/groups/plain", {"priority": "high"}),
            (keeper, "POST", "/loadcoach/users/kim", {"group": "owner"}),
            (keeper, "POST", "/loadcoach/users/jordan/keys", {"label": "mine"}),
            (it.pat, "POST", "/loadcoach/users/pat", {"password": "another long one", "current_password": "not it"}),
            (it.pat, "POST", "/owg/sso/access/accounts/pat", {"apps": []}),
        ]
        for key, method, path, body in tries:
            assert caller.request(method, path, headers=key, json=body).status_code == 403
        assert caller.get("/loadcoach/groups", headers=it.pat).status_code == 403  # reading changes nothing, and is not recorded
        refused = [(user, said["method"], said["path"]) for _, what, user, said in entries(caller, "refused") if what == "403"]
        assert refused == [(name, method, path) for name, (_, method, path, _) in zip(["pat", "kim", "kim", "pat", "pat"], tries)]
        assert all(said["why"] for _, what, _, said in entries(caller, "refused") if what == "403")
        assert "another long one" not in json.dumps(entries(caller, "refused"))


def test_nothing_is_changed_while_the_log_cannot_be_written(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        log = caller.front.state.log
        before = log.db.execute("SELECT count(*), max(id) FROM events").fetchone()
        assert log.writable()
        assert log.db.execute("SELECT count(*), max(id) FROM events").fetchone() == before  # the trial leaves nothing
        signed = caller.post("/loadcoach/sign-in", headers=it.front, json={"name": "lee", "password": "correct horse"}).json()["key"]
        log.db.execute("CREATE TRIGGER full BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'disk full'); END")
        for method, path, body in (
            ("PATCH", "/loadcoach/groups/plain", {"priority": "high"}),
            ("DELETE", "/loadcoach/users/pat", None),
            ("POST", "/loadcoach/users", {"name": "new", "group": "plain"}),
            ("POST", "/owg/sso/access/groups/plain", {"apps": []}),
        ):
            answer = caller.request(method, path, headers=it.admin, json=body)
            assert (answer.status_code, answer.json()["error"]["code"]) == (503, "audit_unavailable")
        users = caller.front.state.sso.users
        assert users.exists("pat") and not users.exists("new") and users.groups.stored("plain").get("priority") != "high"
        assert caller.post("/loadcoach/sign-in", headers=it.front, json={"name": "lee", "password": "correct horse"}).status_code == 201
        assert caller.post("/loadcoach/sign-out", headers=bearer(signed)).json() == {"signed_out": True}
        log.db.execute("DROP TRIGGER full")
        assert caller.patch("/loadcoach/groups/plain", headers=it.admin, json={"priority": "high"}).status_code == 200
