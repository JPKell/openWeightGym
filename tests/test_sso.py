"""Single sign-on: one sign-in on the owner's sign-in page or the console lets someone into every app they may use."""

import base64
import hashlib
import json
import sqlite3
from urllib.parse import parse_qs, urlsplit

import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from loadcoach.groups import ABILITIES, OWN_KEY, Group
from test_app import GROUPS, fake_llama_server, gateway, in_an_empty_folder  # noqa: F401  (two of them set a check up)
from turnstile.sso import b64

PEOPLE = {
    **GROUPS,
    "owner": Group(can=frozenset(ABILITIES) - OWN_KEY, max_sensitivity="restricted"),
    "kitchen": Group(can=frozenset({"load"})),  # what the kitchen app's own account may do caps its sessions
    "pages": Group(can=frozenset({"sign-in-page"})),  # the owner's sign-in page
    "careful": Group(can=frozenset({"load"}), second_step=True),
    "keepers": Group(can=frozenset({"load", "manage-users", "manage-groups"})),  # manage people, without superuser
}
VERIFIER = "a-long-random-pkce-verifier-of-at-least-forty-three-characters"
CHALLENGE = b64(hashlib.sha256(VERIFIER.encode()).digest())
BACK = "https://kitchen.example/callback"
ISSUER = "https://auth.example"


def bearer(key):
    return {"authorization": "Bearer " + key}


def basic(client_id, secret):
    return {"authorization": "Basic " + base64.b64encode(f"{client_id}:{secret}".encode()).decode()}


class Setup:
    """An admin, weightroom's key, a sign-in page, a registered app and people with passwords."""

    def __init__(self, caller, **app):
        self.caller = caller
        sso = caller.front.state.sso
        sso.setting = {"sso_issuer": ISSUER, "sso_access_minutes": 5}.get
        self.admin = self.add("jordan", "owner")
        self.front = self.add("panel", "front")
        self.page = self.add("landing", "pages")
        self.add("kitchen", "kitchen")
        self.pat = self.add("pat", "plain", password=True)
        self.add("sam", "careful", password=True)
        self.add("lee", "owner", password=True)  # not in a group the app allows
        made = caller.post("/owg/sso/apps/kitchen", headers=self.admin, json={
            "title": "Kitchen", "redirects": [BACK], "logout_redirects": ["https://kitchen.example/"],
            "groups": ["plain", "careful"], "trusted": True, "models": True, **app})
        assert made.status_code == 201, made.text
        self.app = made.json()

    def add(self, name, group, password=False):
        made = self.caller.post("/loadcoach/users", json={"name": name, "group": group}, headers=getattr(self, "admin", {}))
        assert made.status_code == 201, made.text
        key = bearer(made.json()["key"])
        if password:
            assert self.caller.post(f"/loadcoach/users/{name}", json={"password": "correct horse"}, headers=key).status_code == 200
        return key

    def params(self, **more):
        return {"client_id": self.app["client_id"], "redirect_uri": BACK, "response_type": "code",
                "scope": "openid profile groups owg-models", "state": "s1", "nonce": "n1",
                "code_challenge": CHALLENGE, "code_challenge_method": "S256", **more}

    def authorize(self, session=None, flow="browser-1", **more):
        return self.caller.post("/owg/sso/authorize", headers=self.front,
                                json={"params": self.params(**more), "session": session, "flow": flow})

    def sign_in(self, challenge, name="pat", password="correct horse", **more):
        return self.caller.post(f"/owg/sso/challenges/{challenge}/sign-in", headers=self.page,
                                json={"name": name, "password": password, **more})

    def through(self, name="pat", flow="browser-1", **more):
        """Sign in from the start, as a browser does: authorize, the sign-in page, resume. Returns the resumed decision."""
        challenge = self.authorize(flow=flow, **more).json()["challenge"]
        assert self.sign_in(challenge, name).status_code == 200
        return self.caller.post("/owg/sso/resume", headers=self.front, json={"challenge": challenge, "flow": flow}).json()

    def exchange(self, redirect, verifier=VERIFIER):
        code = parse_qs(urlsplit(redirect).query)["code"][0]
        return self.caller.post("/oauth/token", headers=basic(self.app["client_id"], self.app["client_secret"]),
                                data={"grant_type": "authorization_code", "code": code, "redirect_uri": BACK, "code_verifier": verifier})

    def refresh(self, token, **fields):
        return self.caller.post("/oauth/token", headers=basic(self.app["client_id"], self.app["client_secret"]),
                                data={"grant_type": "refresh_token", "refresh_token": token, **fields})


def claims_of(caller, id_token):
    """Check an ID token's signature against the published keys, and return its claims."""
    header, body, signature = id_token.split(".")
    padded = lambda part: base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))  # noqa: E731
    key = caller.get("/oauth/jwks").json()["keys"][0]
    assert json.loads(padded(header))["kid"] == key["kid"]
    public = rsa.RSAPublicNumbers(int.from_bytes(padded(key["e"]), "big"), int.from_bytes(padded(key["n"]), "big")).public_key()
    public.verify(padded(signature), f"{header}.{body}".encode(), padding.PKCS1v15(), hashes.SHA256())
    return json.loads(padded(body))


def test_signing_in_on_the_sign_in_page_lets_an_app_in(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        discovered = caller.get("/.well-known/openid-configuration").json()
        started = it.authorize().json()
        told = caller.get(f"/owg/sso/challenges/{started['challenge']}", headers=it.page).json()
        wrong = it.sign_in(started["challenge"], password="wrong horse")
        right = it.sign_in(started["challenge"])
        elsewhere = caller.post("/owg/sso/resume", headers=it.front, json={"challenge": started["challenge"], "flow": "another-browser"})
        resumed = caller.post("/owg/sso/resume", headers=it.front, json={"challenge": started["challenge"], "flow": "browser-1"}).json()
        tokens = it.exchange(resumed["redirect"])
        again = it.exchange(resumed["redirect"])  # a code works once
        logged = [(entry["what"], entry["user"]) for entry in caller.log.read(0, 200, None, "sso")]

    assert discovered["issuer"] == ISSUER and discovered["code_challenge_methods_supported"] == ["S256"]
    assert discovered["token_endpoint"] == ISSUER + "/oauth/token"
    assert told["app"] == "Kitchen" and told["trusted"] is True and "owg-models" in told["scopes"]
    assert wrong.status_code == 401 and wrong.json()["error"]["code"] == "wrong"
    assert right.json()["redirect_to"].startswith(ISSUER + "/oauth/authorize/resume?challenge=")
    assert elsewhere.status_code == 403
    back = parse_qs(urlsplit(resumed["redirect"]).query)
    assert resumed["redirect"].startswith(BACK) and back["state"] == ["s1"] and back["iss"] == [ISSUER] and resumed["session"]
    assert tokens.status_code == 200 and tokens.headers["cache-control"] == "no-store"
    said = tokens.json()
    assert said["token_type"] == "Bearer" and said["expires_in"] == 300 and said["scope"] == "openid profile groups owg-models"
    assert again.status_code == 400 and again.json()["error"] == "invalid_grant"
    assert ("signed-in", "pat") in logged and ("token-refused", "pat") in logged


def test_the_id_token_and_userinfo_say_who_it_is_and_the_access_token_reaches_only_its_scopes(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        said = it.exchange(it.through()["redirect"]).json()
        claims = claims_of(caller, said["id_token"])
        identity = caller.users.identity("pat")
        info = caller.get("/oauth/userinfo", headers=bearer(said["access_token"])).json()
        me = caller.get("/loadcoach/me", headers=bearer(said["access_token"])).json()
        chat = caller.post("/v1/chat/completions", headers=bearer(said["access_token"]), json={"model": "small", "messages": [{"role": "user", "content": "hi"}]})
        # A narrower refresh: the same person, without models.
        narrow = caller.post("/oauth/token", headers=basic(it.app["client_id"], it.app["client_secret"]),
                             data={"grant_type": "refresh_token", "refresh_token": said["refresh_token"], "scope": "openid profile"}).json()
        refused = caller.post("/v1/chat/completions", headers=bearer(narrow["access_token"]), json={"model": "small", "messages": []})
        still = caller.get("/oauth/userinfo", headers=bearer(narrow["access_token"])).json()
        listed = caller.get("/loadcoach/sessions", headers=it.pat).json()["sessions"]
        shared = caller.get("/owg/sso/sessions", headers=it.pat).json()["sessions"]

    assert claims["iss"] == ISSUER and claims["aud"] == it.app["client_id"] and claims["sub"] == identity and claims["nonce"] == "n1"
    assert (claims["preferred_username"], claims["groups"], claims["amr"]) == ("pat", ["plain"], ["pwd"])
    assert info == {"sub": identity, "preferred_username": "pat", "name": "pat", "groups": ["plain"]}
    assert me["name"] == "pat" and me["via"] == "kitchen" and me["can"] == ["load"]
    assert chat.status_code == 200
    assert refused.status_code == 403 and refused.json()["error"]["code"] == "scope_missing"
    assert still == {"sub": identity, "preferred_username": "pat", "name": "pat"}
    assert listed == []  # an app's short tokens are not sign-ins of their own
    assert len(shared) == 1 and shared[0]["apps"] == ["Kitchen"] and shared[0]["via"] == "sign-in page"


def test_a_refresh_token_used_twice_ends_the_shared_sign_in(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        resumed = it.through()
        said = it.exchange(resumed["redirect"]).json()
        refresh = lambda token: caller.post("/oauth/token", headers=basic(it.app["client_id"], it.app["client_secret"]),  # noqa: E731
                                            data={"grant_type": "refresh_token", "refresh_token": token})
        first = refresh(said["refresh_token"])
        stolen = refresh(said["refresh_token"])
        after = refresh(first.json()["refresh_token"])
        info = caller.get("/oauth/userinfo", headers=bearer(first.json()["access_token"]))
        silent = it.authorize(session=resumed["session"], prompt="none").json()

    assert first.status_code == 200 and first.json()["refresh_token"] != said["refresh_token"]
    assert stolen.status_code == 400 and stolen.json()["error"] == "invalid_grant"
    assert after.status_code == 400 and info.status_code == 401
    assert parse_qs(urlsplit(silent["redirect"]).query)["error"] == ["login_required"]


def test_one_sign_in_reaches_the_next_app_without_asking_and_sign_out_ends_it(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        resumed = it.through()
        silent = it.authorize(session=resumed["session"], prompt="none").json()
        tokens = it.exchange(silent["redirect"]).json()
        again = it.authorize(session=resumed["session"], prompt="login").json()  # an app may insist on a fresh sign-in
        out = caller.post("/owg/sso/end-session", headers=it.front, json={"session": resumed["session"], "params": {
            "id_token_hint": tokens["id_token"], "post_logout_redirect_uri": "https://kitchen.example/", "state": "bye"}}).json()
        gone = caller.get("/oauth/userinfo", headers=bearer(tokens["access_token"]))
        after = it.authorize(session=resumed["session"], prompt="none").json()

    assert "code" in parse_qs(urlsplit(silent["redirect"]).query)
    assert "challenge" in again
    assert out == {"redirect": "https://kitchen.example/?state=bye"}
    assert gone.status_code == 401
    assert parse_qs(urlsplit(after["redirect"]).query)["error"] == ["login_required"]


OFFLINE_SCOPE = "openid profile owg-models offline_access"


def test_offline_refresh_outlives_shared_sign_out_without_extending_the_grant(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller, offline=True)
        resumed = it.through(scope=OFFLINE_SCOPE)
        offline = it.exchange(resumed["redirect"]).json()
        shared = it.exchange(it.authorize(session=resumed["session"], scope="openid").json()["redirect"]).json()
        assert caller.post("/owg/sso/end-session", headers=it.front, json={"session": resumed["session"]}).status_code == 200
        assert it.refresh(shared["refresh_token"]).json()["error"] == "invalid_grant"
        assert caller.get("/loadcoach/me", headers=bearer(offline["access_token"])).json()["via"] == "kitchen"
        listed = caller.get("/owg/sso/sessions", headers=it.pat).json()
        grant, = listed["offline_grants"]
        assert listed["sessions"] == [] and grant["expires"] - grant["created"] == 90 * 86400
        renewed = it.refresh(offline["refresh_token"], scope="openid profile")
        assert renewed.status_code == 200, renewed.text
        token = renewed.json()
        assert token["refresh_token"] != offline["refresh_token"] and token["scope"] == "openid profile"
        headers = bearer(token["access_token"])
        assert caller.get("/oauth/userinfo", headers=headers).json()["sub"] == caller.users.identity("pat")
        assert caller.get("/v1/models", headers=headers).json()["error"]["code"] == "scope_missing"
        assert caller.get("/loadcoach/sessions", headers=it.pat).json()["sessions"] == []
        assert caller.get("/owg/sso/sessions", headers=it.pat).json()["offline_grants"] == [grant]
        assert it.refresh(offline["refresh_token"]).json()["error"] == "invalid_grant"
        assert it.refresh(token["refresh_token"]).json()["error"] == "invalid_grant"
        assert caller.get("/oauth/userinfo", headers=headers).status_code == 401


@pytest.mark.parametrize("end_by", ["owner", "administrator", "disable", "password", "expiry", "registration", "remove", "revoke", "renew"])
def test_offline_grant_end_rules(fake_llama_server, end_by):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller, offline=True)
        tokens = it.exchange(it.through(scope=OFFLINE_SCOPE)["redirect"]).json()
        grant, = caller.get("/owg/sso/sessions", headers=it.pat).json()["offline_grants"]
        if end_by in ("owner", "administrator"):
            route = "/owg/sso/sessions/" + grant["id"]
            assert caller.delete(route, headers=it.add("other", "plain")).status_code == 403
            assert caller.delete(route, headers=it.pat if end_by == "owner" else it.admin).status_code == 200
        elif end_by == "disable":
            for enabled in (False, True):
                assert caller.post("/loadcoach/users/pat", headers=it.admin, json={"enabled": enabled}).status_code == 200
        elif end_by == "password":
            assert caller.post("/loadcoach/users/pat", headers=it.admin, json={"temporary_password": True}).status_code == 200
        elif end_by == "expiry":
            sso = caller.front.state.sso
            with sso.db:
                sso.db.execute("UPDATE sso_offline_grants SET expires=0")
            assert it.refresh(tokens["refresh_token"]).json()["error"] == "invalid_grant"
            sso.forget()
        elif end_by == "registration":
            for allowed in (False, True):
                assert caller.post("/owg/sso/apps/kitchen", headers=it.admin, json={"offline": allowed}).status_code == 200
        elif end_by == "remove":
            assert caller.delete("/owg/sso/apps/kitchen", headers=it.admin).status_code == 200
        elif end_by == "revoke":
            auth = basic(it.app["client_id"], it.app["client_secret"])
            assert caller.post("/oauth/revoke", headers=auth, data={"token": tokens["refresh_token"]}).status_code == 200
        else:
            new = it.exchange(it.through(scope=OFFLINE_SCOPE)["redirect"]).json()
            assert it.refresh(new["refresh_token"]).status_code == 200

        remaining = caller.get("/owg/sso/sessions", headers=it.pat).json()["offline_grants"]
        assert len(remaining) == (1 if end_by == "renew" else 0)
        assert grant not in remaining
        assert it.refresh(tokens["refresh_token"]).json()["error"] == ("invalid_client" if end_by == "remove" else "invalid_grant")
        assert caller.get("/oauth/userinfo", headers=bearer(tokens["access_token"])).status_code == 401


def test_offline_grants_require_app_permission_group_policy_and_consent(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller, trusted=False)
        denied = it.authorize(scope=OFFLINE_SCOPE).json()["redirect"]
        assert parse_qs(urlsplit(denied).query)["error"] == ["invalid_scope"]
        assert caller.post("/owg/sso/apps/kitchen", headers=it.admin, json={"offline": True}).status_code == 200
        asked = it.through(scope=OFFLINE_SCOPE)
        assert "offline_access" in {item["scope"] for item in asked["consent"]["scopes"]}
        assert caller.get("/owg/sso/sessions", headers=it.pat).json()["offline_grants"] == []
        agreed = caller.post("/owg/sso/consent", headers=it.front, json={
            "challenge": asked["consent"]["challenge"], "flow": "browser-1", "allow": True}).json()
        assert it.exchange(agreed["redirect"]).status_code == 200
        assert "offline_access" in caller.get("/.well-known/openid-configuration").json()["scopes_supported"]
        grant, = caller.get("/owg/sso/sessions", headers=it.pat).json()["offline_grants"]
        assert caller.delete("/owg/sso/sessions/" + grant["id"], headers=it.pat).status_code == 200
        silent = it.authorize(session=asked["session"], scope=OFFLINE_SCOPE, prompt="none").json()["redirect"]
        assert parse_qs(urlsplit(silent).query)["error"] == ["consent_required"]
        assert caller.patch("/loadcoach/groups/plain", headers=it.admin, json={"offline_days": 0}).status_code == 200
        denied = it.authorize(session=asked["session"], scope=OFFLINE_SCOPE).json()["redirect"]
        assert parse_qs(urlsplit(denied).query)["error"] == ["access_denied"]


def test_who_may_use_an_app_and_what_an_app_may_ask_for(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller, trusted=False, models=False)
        denied = it.through("lee", scope="openid")
        too_much = it.authorize().json()  # owg-models, which this app was not allowed
        stranger = it.authorize(redirect_uri="https://evil.example/cb")
        no_pkce = it.authorize(code_challenge_method="plain", scope="openid").json()
        asked = it.through(scope="openid profile")
        consent = asked["consent"]
        agreed = caller.post("/owg/sso/consent", headers=it.front, json={"challenge": consent["challenge"], "flow": "browser-1", "allow": True}).json()
        silent = it.authorize(session=asked["session"], prompt="none", scope="openid profile").json()  # consent is remembered
        wider = it.authorize(session=asked["session"], prompt="none", scope="openid profile groups").json()  # but only for what was agreed
        wrong_verifier = it.exchange(agreed["redirect"], verifier="x" * 50)

    assert parse_qs(urlsplit(denied["redirect"]).query)["error"] == ["access_denied"]
    assert parse_qs(urlsplit(too_much["redirect"]).query)["error"] == ["invalid_scope"]
    assert stranger.status_code == 400 and "redirect" not in stranger.json()  # never sent to an address the app did not register
    assert parse_qs(urlsplit(no_pkce["redirect"]).query)["error"] == ["invalid_request"]
    assert consent["app"] == "Kitchen" and [one["scope"] for one in consent["scopes"]] == ["openid", "profile"]
    assert "code" in parse_qs(urlsplit(agreed["redirect"]).query)
    assert "code" in parse_qs(urlsplit(silent["redirect"]).query)
    assert parse_qs(urlsplit(wider["redirect"]).query)["error"] == ["consent_required"]
    assert wrong_verifier.json()["error"] == "invalid_grant"


def test_the_sign_in_page_shows_each_step_the_console_form_does(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        challenge = it.authorize().json()["challenge"]
        setup = it.sign_in(challenge, "sam")
        from loadcoach.users import code_at
        import time
        secret = setup.json()["error"]["secret"]
        done = it.sign_in(challenge, "sam", code=code_at(secret, int(time.time() // 30)))
        by_app_key = caller.get(f"/owg/sso/challenges/{challenge}", headers=it.pat)
        page_as_issuer = caller.post("/owg/sso/authorize", headers=it.page, json={"params": it.params(), "flow": "x"})
        cancelled = it.authorize().json()["challenge"]
        gave_up = caller.post(f"/owg/sso/challenges/{cancelled}/cancel", headers=it.page).json()

    assert setup.status_code == 403 and setup.json()["error"]["code"] == "second_step_setup" and "otpauth://totp/LoadCoach:sam" in setup.json()["error"]["uri"]
    assert done.status_code == 200
    assert by_app_key.status_code == 403 and page_as_issuer.status_code == 403
    assert parse_qs(urlsplit(gave_up["redirect"]).query)["error"] == ["access_denied"]


def test_the_console_form_starts_the_shared_sign_in_and_its_sign_out_ends_it(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        signed = caller.post("/loadcoach/sign-in", headers=it.front, json={"name": "pat", "password": "correct horse", "sso": True}).json()
        adopted = caller.post("/owg/sso/adopt", headers=it.front, json={"ticket": signed["adopt"]}).json()
        twice = caller.post("/owg/sso/adopt", headers=it.front, json={"ticket": signed["adopt"]})
        silent = it.authorize(session=adopted["session"], prompt="none").json()
        # Silent console sign-in in another tab: a ticket for the shared sign-in, redeemed for a console session.
        ticket = caller.post("/owg/sso/console", headers=it.front, json={"session": adopted["session"]}).json()["ticket"]
        console = caller.post("/owg/sso/console/redeem", headers=it.front, json={"ticket": ticket}).json()
        nobody = caller.post("/owg/sso/console", headers=it.front, json={"session": "not-a-cookie"}).json()
        caller.post("/loadcoach/sign-out", headers=bearer(signed["key"]))
        other_tab = caller.get("/loadcoach/me", headers=bearer(console["key"]))
        after = it.authorize(session=adopted["session"], prompt="none").json()

    assert adopted["session"] and twice.status_code == 404
    assert "code" in parse_qs(urlsplit(silent["redirect"]).query)
    assert console["name"] == "pat" and nobody == {"ticket": None}
    assert other_tab.status_code == 401
    assert parse_qs(urlsplit(after["redirect"]).query)["error"] == ["login_required"]


def test_registering_apps_needs_manage_users_and_secrets_are_shown_once(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        listed = caller.get("/owg/sso/apps", headers=it.admin).json()
        by_pat = caller.post("/owg/sso/apps/kitchen", headers=it.pat, json={"title": "Mine"})
        plain_http = caller.post("/owg/sso/apps/kitchen", headers=it.admin, json={"redirects": ["http://kitchen.example/cb"]})
        renewed = caller.post("/owg/sso/apps/kitchen/secret", headers=it.admin).json()
        old = it.exchange(it.through()["redirect"])
        public = caller.post("/owg/sso/apps/kitchen", headers=it.admin, json={"kind": "public"}).json()
        removed = caller.delete("/owg/sso/apps/kitchen", headers=it.admin)
        unknown = it.authorize()

    assert it.app["client_secret"].startswith("owgs_") and "client_secret" not in listed["apps"][0]
    assert listed["apps"][0]["account"] == "kitchen" and listed["issuer"] == ISSUER
    assert by_pat.status_code == 403 and plain_http.status_code == 400
    assert renewed["client_secret"] != it.app["client_secret"] and old.status_code == 401
    assert public["kind"] == "public" and "client_secret" not in public
    assert removed.status_code == 200 and unknown.status_code == 400


def test_app_sign_in_becomes_phone_sessions_only_where_it_fronted_voice():
    from db.schemas import _account_phone_sessions, _group_phone_sessions, _retired_app_sign_in

    assert _retired_app_sign_in(["app-sign-in", "load", "front-voice"]) == ["load", "front-voice", "phone-sessions"]
    assert _retired_app_sign_in(["app-sign-in", "load"]) == ["load"]
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE groups (name TEXT PRIMARY KEY, settings TEXT NOT NULL)")
    db.execute("CREATE TABLE users (name TEXT PRIMARY KEY, own TEXT)")
    db.execute("INSERT INTO groups VALUES ('app', ?)", (json.dumps({"can": ["app-sign-in", "front-phone"]}),))
    db.execute("INSERT INTO users VALUES ('voice-gateway', ?), ('chat', ?)",
               (json.dumps({"add": ["app-sign-in", "load", "front-voice"], "max_requests": 4}), json.dumps({"add": ["app-sign-in"]})))
    _group_phone_sessions(None, db)
    _account_phone_sessions(None, db)
    assert json.loads(db.execute("SELECT settings FROM groups").fetchone()[0])["can"] == ["front-phone", "phone-sessions"]
    owns = dict(db.execute("SELECT name, own FROM users"))
    assert json.loads(owns["voice-gateway"]) == {"add": ["load", "front-voice", "phone-sessions"], "max_requests": 4}
    assert owns["chat"] is None


@pytest.mark.parametrize("off", ["", None])
def test_without_an_issuer_single_sign_on_is_off(fake_llama_server, off):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        caller.front.state.sso.setting = {"sso_issuer": off}.get
        assert caller.get("/.well-known/openid-configuration").status_code == 503
        assert caller.get("/oauth/jwks").status_code == 503


def test_max_age_asks_for_a_fresh_sign_in_once_the_shared_one_is_older(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        session = it.through()["session"]
        sso = caller.front.state.sso
        sso.db.execute("UPDATE sso_sessions SET auth_time=auth_time-120")  # signed in two minutes ago
        sso.db.commit()
        recent_enough = it.authorize(session=session, max_age="3600").json()
        too_old = it.authorize(session=session, max_age="60").json()
        too_old_silently = it.authorize(session=session, max_age="60", prompt="none").json()
        nonsense = it.authorize(session=session, max_age="soon").json()
        fresh = it.sign_in(too_old["challenge"])
        resumed = caller.post("/owg/sso/resume", headers=it.front, json={"challenge": too_old["challenge"], "flow": "browser-1"}).json()
        claims = claims_of(caller, it.exchange(resumed["redirect"]).json()["id_token"])

    assert "code" in parse_qs(urlsplit(recent_enough["redirect"]).query)
    assert "challenge" in too_old
    assert parse_qs(urlsplit(too_old_silently["redirect"]).query)["error"] == ["login_required"]
    assert parse_qs(urlsplit(nonsense["redirect"]).query)["error"] == ["invalid_request"]
    assert fresh.status_code == 200 and claims["auth_time"] > claims["iat"] - 60


def test_wrong_passwords_lock_the_name_from_the_address_the_sign_in_page_reports(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        challenge = it.authorize().json()["challenge"]
        attempt = lambda password, address: caller.post(  # noqa: E731
            f"/owg/sso/challenges/{challenge}/sign-in", headers={**it.page, "x-loadcoach-from": address},
            json={"name": "pat", "password": password})
        tries = [attempt("guess", "203.0.113.9").status_code for _ in range(5)]
        locked = attempt("correct horse", "203.0.113.9")  # even the right password now waits
        elsewhere = attempt("correct horse", "198.51.100.4")  # someone else's guesses do not lock the person out
        logged = [(entry["what"], entry["caller"]) for entry in caller.log.read(0, 200, None, None)
                  if entry["kind"] in ("refused", "sign-in") and entry["user"] == "pat"]

    assert tries == [401] * 4 + [429]
    assert locked.status_code == 429 and locked.json()["error"]["code"] == "throttled" and int(locked.headers["retry-after"]) >= 1
    assert elsewhere.status_code == 200
    assert ("sign-in", "203.0.113.9") in logged and ("throttled", "203.0.113.9") in logged


def test_only_the_sign_in_page_is_believed_about_where_a_person_is(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        challenge = it.authorize().json()["challenge"]
        forged = {"x-loadcoach-from": "192.0.2.66", "x-loadcoach-agent": "forged"}
        as_person = caller.post(f"/owg/sso/challenges/{challenge}/sign-in", headers={**it.pat, **forged},
                                json={"name": "pat", "password": "correct horse"})
        as_app = caller.post(f"/owg/sso/challenges/{challenge}/sign-in", headers={**bearer_of(caller, "kitchen"), **forged},
                             json={"name": "pat", "password": "correct horse"})
        reported = {"x-loadcoach-from": "203.0.113.9", "x-loadcoach-agent": "Firefox"}
        by_page = caller.post(f"/owg/sso/challenges/{challenge}/sign-in", headers={**it.page, **reported},
                              json={"name": "pat", "password": "correct horse"})
        shared = caller.get("/owg/sso/sessions", headers=it.pat).json()["sessions"]
        addresses = [entry["caller"] for entry in caller.log.read(0, 200, None, None) if entry["user"] == "pat"]

    assert as_person.status_code == 403 and as_app.status_code == 403
    assert by_page.status_code == 200 and shared[0]["peer"] == "203.0.113.9"
    assert "192.0.2.66" not in addresses and "203.0.113.9" in addresses


def bearer_of(caller, name):
    return bearer(caller.users.new_key(name))


def test_a_new_password_or_a_disabled_account_ends_what_apps_were_given(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        refresh = lambda token: caller.post("/oauth/token", headers=basic(it.app["client_id"], it.app["client_secret"]),  # noqa: E731
                                            data={"grant_type": "refresh_token", "refresh_token": token})
        resumed = it.through()
        said = it.exchange(resumed["redirect"]).json()
        before = caller.get("/oauth/userinfo", headers=bearer(said["access_token"]))
        caller.post("/loadcoach/users/pat", headers=it.admin, json={"password": "a different horse"})
        after_password = caller.get("/oauth/userinfo", headers=bearer(said["access_token"]))
        refreshed = refresh(said["refresh_token"])
        silent = it.authorize(session=resumed["session"], prompt="none").json()
        # Signed in again, then turned away by an administrator.
        challenge = it.authorize(flow="browser-2").json()["challenge"]
        assert it.sign_in(challenge, password="a different horse", new_password="the newest horse").status_code == 200  # an admin's password is changed first
        again = caller.post("/owg/sso/resume", headers=it.front, json={"challenge": challenge, "flow": "browser-2"}).json()
        second = it.exchange(again["redirect"]).json()
        caller.post("/loadcoach/users/pat", headers=it.admin, json={"enabled": False})
        after_disable = caller.get("/oauth/userinfo", headers=bearer(second["access_token"]))
        refreshed_after_disable = refresh(second["refresh_token"])
        silent_after_disable = it.authorize(session=again["session"], prompt="none").json()

    assert before.status_code == 200
    assert after_password.status_code == 401 and refreshed.status_code == 400
    assert parse_qs(urlsplit(silent["redirect"]).query)["error"] == ["login_required"]
    assert after_disable.status_code == 401 and refreshed_after_disable.status_code == 400
    assert parse_qs(urlsplit(silent_after_disable["redirect"]).query)["error"] == ["login_required"]


def test_a_person_lists_the_apps_they_may_use_and_each_account_can_differ_from_its_group(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller, home="https://kitchen.example/")
        it.add("pantry", "kitchen")
        pantry = caller.post("/owg/sso/apps/pantry", headers=it.admin, json={
            "title": "Pantry", "redirects": ["https://pantry.example/cb"], "groups": ["owner"]}).json()
        mine = lambda key: [app["title"] for app in caller.get("/owg/sso/my-apps", headers=key).json()["apps"]]  # noqa: E731
        listed = caller.get("/owg/sso/my-apps", headers=it.pat).json()
        token = it.exchange(it.through(scope="openid")["redirect"]).json()["access_token"]  # an access token without owg-models
        with_token = caller.get("/owg/sso/my-apps", headers=bearer(token))
        before = (mine(it.pat), mine(it.add("lee2", "owner")))
        # Pantry given to pat alone; Kitchen taken away from pat alone.
        set_pat = caller.post("/owg/sso/access/accounts/pat", headers=it.admin, json={"apps": [pantry["client_id"]]})
        after = mine(it.pat)
        sam2 = it.add("sam2", "careful")
        sam_still = mine(sam2)  # an account in another group the app allows is unaffected
        # The group loses Kitchen: pat's own exception for Pantry stays.
        group_set = caller.post("/owg/sso/access/groups/careful", headers=it.admin, json={"apps": []})
        sam_after = mine(sam2)
        shown = caller.get("/owg/sso/access/accounts/pat", headers=it.admin).json()["apps"]
        by_plain = caller.post("/owg/sso/access/accounts/sam", headers=it.pat, json={"apps": []})
        unknown = caller.post("/owg/sso/access/accounts/pat", headers=it.admin, json={"apps": ["owg_nothing"]})
        bad_home = caller.post("/owg/sso/apps/kitchen", headers=it.admin, json={"home": "http://kitchen.example/"})
        nobody = caller.get("/owg/sso/my-apps")
        logged = [entry["what"] for entry in caller.log.read(0, 300, None, "sso")]

    assert listed == {"apps": [{"client_id": it.app["client_id"], "title": "Kitchen", "home": "https://kitchen.example/",
                                "icon": None, "description": None, "sign_in_page": False}]}
    assert with_token.status_code == 200 and [app["title"] for app in with_token.json()["apps"]] == ["Kitchen"]
    assert before == (["Kitchen"], ["Pantry"])
    assert set_pat.status_code == 200 and after == ["Pantry"]
    assert sam_still == ["Kitchen"] and group_set.status_code == 200 and sam_after == []
    assert {(app["title"], app["group"], app["allowed"]) for app in shown} == {
        ("Kitchen", True, False), ("Pantry", False, True), ("openWeightGym", False, False)}
    assert by_plain.status_code == 403 and unknown.status_code == 400
    assert bad_home.status_code == 400 and nobody.status_code == 401
    assert logged.count("access-changed") == 2


def test_the_console_is_listed_by_group_and_account_and_apps_carry_an_icon_and_description(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller, icon="https://kitchen.example/icon.png", description="Recipes and shopping lists")
        sso = caller.front.state.sso
        told = {"sso_issuer": ISSUER, "sso_console_title": "Gym", "sso_console_address": "https://owg.example/",
                "sso_console_icon": "https://owg.example/gym.png", "sso_console_description": "Models and chat"}
        sso.setting = told.get
        mine = lambda key: caller.get("/owg/sso/my-apps", headers=key).json()["apps"]  # noqa: E731
        hidden = mine(it.pat)
        set_group = caller.post("/owg/sso/access/groups/plain", headers=it.admin, json={"apps": [it.app["client_id"], "console"]})
        shown = mine(it.pat)
        told["sso_console_home"] = "https://owg.example/chat"
        moved = mine(it.pat)[0]["home"]
        taken = caller.post("/owg/sso/access/accounts/pat", headers=it.admin, json={"apps": [it.app["client_id"]]})
        after = [app["title"] for app in mine(it.pat)]
        lee3, lee4 = it.add("lee3", "owner"), it.add("lee4", "owner")
        given = caller.post("/owg/sso/access/accounts/lee3", headers=it.admin, json={"apps": ["console"]})
        lee = [app["title"] for app in mine(lee4)], [app["title"] for app in mine(lee3)]
        pat_row = [row for row in caller.get("/owg/sso/access/accounts/pat", headers=it.admin).json()["apps"] if row["client_id"] == "console"]
        console_oauth = it.authorize(client_id="console")  # an entry in lists, never an OAuth client
        keeper = it.add("keeper", "keepers")
        own_rules = [caller.post("/owg/sso/access/groups/keepers", headers=keeper, json={"apps": ["console"]}),
                     caller.post("/owg/sso/access/accounts/keeper", headers=keeper, json={"apps": ["console"]}),
                     caller.post("/owg/sso/access/groups/owner", headers=it.admin, json={"apps": ["console"]}),
                     caller.post("/owg/sso/access/accounts/jordan", headers=it.admin, json={"apps": []})]
        long_description = caller.post("/owg/sso/apps/kitchen", headers=it.admin, json={"description": "x" * 201})
        bad_icon = caller.post("/owg/sso/apps/kitchen", headers=it.admin, json={"icon": "http://kitchen.example/icon.png"})
        registration = caller.get("/owg/sso/apps/kitchen", headers=it.admin).json()

    assert hidden == [{"client_id": it.app["client_id"], "title": "Kitchen", "home": None, "icon": "https://kitchen.example/icon.png",
                       "description": "Recipes and shopping lists", "sign_in_page": False}]
    assert set_group.status_code == 200
    assert shown[0] == {"client_id": "console", "title": "Gym", "home": "https://owg.example/", "icon": "https://owg.example/gym.png",
                        "description": "Models and chat", "sign_in_page": False}
    assert [app["title"] for app in shown] == ["Gym", "Kitchen"] and moved == "https://owg.example/chat"
    assert taken.status_code == 200 and after == ["Kitchen"]
    assert pat_row == [{"client_id": "console", "title": "Gym", "group": True, "allowed": False, "enabled": True}]
    assert given.status_code == 200 and lee == ([], ["Gym"])
    assert "code=" not in console_oauth.text
    assert [answer.status_code for answer in own_rules] == [403, 403, 200, 200]  # only someone who can do everything changes their own
    assert long_description.status_code == 400 and bad_icon.status_code == 400
    assert registration["icon"] == "https://kitchen.example/icon.png" and registration["description"] == "Recipes and shopping lists"


def test_an_account_taken_off_an_app_cannot_sign_in_to_it_or_keep_its_tokens(fake_llama_server):
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        resumed = it.through()
        said = it.exchange(resumed["redirect"]).json()
        caller.post("/owg/sso/access/accounts/pat", headers=it.admin, json={"apps": []})
        refreshed = caller.post("/oauth/token", headers=basic(it.app["client_id"], it.app["client_secret"]),
                                data={"grant_type": "refresh_token", "refresh_token": said["refresh_token"]})
        again = it.authorize(session=resumed["session"], prompt="none").json()
        caller.post("/owg/sso/access/accounts/lee", headers=it.admin, json={"apps": [it.app["client_id"]]})
        lee = it.through("lee")

    assert refreshed.status_code == 400 and refreshed.json()["error"] == "invalid_grant"
    assert parse_qs(urlsplit(again["redirect"]).query)["error"] == ["access_denied"]
    assert "code" in parse_qs(urlsplit(lee["redirect"]).query)  # given to lee, although the owner group may not


def test_each_sso_body_refuses_any_other_field_and_names_the_fields_it_may_set(fake_llama_server):
    """Phase 7: the bodies are Pydantic models in turnstile/api.py, and each answer is what the literal sets gave."""
    apps = ["description", "enabled", "groups", "home", "icon", "kind", "logout_redirects", "models", "offline",
            "redirects", "sign_in_page", "title", "trusted"]
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        cases = [("/owg/sso/challenges/x/sign-in", it.page, ["code", "name", "new_password", "password"]),
                 ("/owg/sso/authorize", it.front, ["flow", "params", "session"]),
                 ("/owg/sso/resume", it.front, ["challenge", "flow"]),
                 ("/owg/sso/consent", it.front, ["allow", "challenge", "flow"]),
                 ("/owg/sso/end-session", it.front, ["params", "session"]),
                 ("/owg/sso/adopt", it.front, ["ticket"]),
                 ("/owg/sso/console", it.front, ["session"]),
                 ("/owg/sso/console/redeem", it.front, ["ticket"]),
                 ("/owg/sso/apps/kitchen", it.admin, apps),
                 ("/owg/sso/access/accounts/pat", it.admin, ["apps"]),
                 ("/owg/sso/access/groups/plain", it.admin, ["apps"])]
        answers = {path: caller.post(path, headers=headers, json={"other": 1}) for path, headers, _ in cases}
    for path, _, fields in cases:
        assert answers[path].status_code == 400, path
        assert answers[path].json()["error"]["message"] == f"The body may set {fields}, nothing else.", path


CONSOLE = "https://console.example"


def test_the_console_is_its_own_client_and_its_tokens_reach_what_the_person_may(fake_llama_server):
    """Phase 10: the console signs in through its issuer; `owg-console` tokens reach what the person may, and only it gets them."""
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        it = Setup(caller)
        caller.front.state.sso.setting = {"sso_issuer": ISSUER, "sso_access_minutes": 5, "sso_console_address": CONSOLE}.get
        by_pat = caller.post("/owg/sso/console/client", headers=it.pat)
        first = caller.post("/owg/sso/console/client", headers=it.front).json()
        client = caller.post("/owg/sso/console/client", headers=it.front).json()  # each start makes a new secret
        params = {"client_id": "console", "redirect_uri": CONSOLE + "/auth/callback", "response_type": "code",
                  "scope": client["scope"], "state": "s1", "nonce": "n1", "code_challenge": CHALLENGE, "code_challenge_method": "S256"}
        challenge = caller.post("/owg/sso/authorize", headers=it.front, json={"params": params, "flow": "f"}).json()["challenge"]
        assert it.sign_in(challenge, "lee").status_code == 200  # lee's group may use no app: the console admits everyone
        back = caller.post("/owg/sso/resume", headers=it.front, json={"challenge": challenge, "flow": "f"}).json()
        code = parse_qs(urlsplit(back["redirect"]).query)["code"][0]
        token_form = {"grant_type": "authorization_code", "code": code, "redirect_uri": CONSOLE + "/auth/callback", "code_verifier": VERIFIER}
        stale = caller.post("/oauth/token", headers=basic("console", first["client_secret"]), data=token_form)
        tokens = caller.post("/oauth/token", headers=basic("console", client["client_secret"]), data=token_form).json()
        as_console = caller.get("/owg/sso/apps", headers=bearer(tokens["access_token"]))
        kitchen = {**it.params(), "scope": "openid owg-console"}
        asked_by_kitchen = caller.post("/owg/sso/authorize", headers=it.front, json={"params": kitchen, "flow": "k"}).json()
        apps_token = it.exchange(it.through()["redirect"]).json()["access_token"]
        as_kitchen = caller.get("/owg/sso/apps", headers=bearer(apps_token))
        listed = caller.get("/owg/sso/apps", headers=it.admin).json()["apps"]

    assert by_pat.status_code == 403
    assert client["client_id"] == "console" and client["redirect_uri"] == CONSOLE + "/auth/callback" and "owg-console" in client["scope"]
    assert stale.status_code == 401 and tokens["scope"] == client["scope"]
    assert as_console.status_code == 200  # an administrators' route: lee may, so the console's token may
    assert "invalid_scope" in asked_by_kitchen.get("redirect", "") and as_kitchen.status_code == 403
    assert all(app["client_id"] != "console" for app in listed)  # the console is not a registered app
