"""The issuer's pages: a browser signs in once, on the owner's sign-in page or the console, and every app follows."""

import base64
import json
import hashlib
from urllib.parse import parse_qs, urlsplit

import pytest

import front_helpers
from front_helpers import account, account_save, group_save, group_view
from test_weightroom import desk  # noqa: F401  (a fixture)
from turnstile.sso import b64
from weightroom import web_console

ISSUER, CONSOLE, PAGE, BACK = "https://auth.example", "https://owg.example", "https://home.example/sign-in", "https://kitchen.example/cb"
VERIFIER = "a-long-random-pkce-verifier-of-at-least-forty-three-characters"


@pytest.fixture
def issuer(desk):  # noqa: F811
    browser, switch, users = desk
    users.groups.put("kitchen", {"can": ["load"]})
    users.groups.put("pages", {"can": ["sign-in-page"]})
    users.add("kitchen", "kitchen")
    users.add("landing", "pages")
    landing = users.new_key("landing")
    sso = switch.front.state.sso
    told = {"sso_issuer": ISSUER, "sso_console_address": CONSOLE, "sso_sign_in_page": PAGE, "sso_sign_in_page_health": "", "sso_access_minutes": 5}
    sso.setting = told.get
    app, secret = sso.register("kitchen", {"title": "Kitchen", "redirects": [BACK], "groups": ["plain"], "trusted": True})
    browser.app.state.issuer.told = (0.0, {})  # read the settings again
    return browser, users, {"authorization": "Bearer " + landing}, app, secret, told


def authorize(**more):
    query = {"client_id": more.pop("client_id"), "redirect_uri": BACK, "response_type": "code", "scope": "openid profile",
             "state": "s1", "code_challenge": b64(hashlib.sha256(VERIFIER.encode()).digest()), "code_challenge_method": "S256", **more}
    return ISSUER + "/oauth/authorize?" + "&".join(f"{key}={value}" for key, value in query.items())


def console_sign_in(browser, landing, name, password="correct horse", where="/status"):
    """Sign this browser in to the console through its issuer, as a person does, and return the last answer.

    Any earlier sign-in of this browser ends first. Later relative requests go to the console's address,
    and unsafe ones carry the session's CSRF token, as the console's pages send it.
    """
    for cookie in ("__Host-session", "owg_sso"):
        browser.cookies.delete(cookie)
    browser.headers.pop("x-csrf-token", None)
    browser.base_url = CONSOLE
    login = browser.get(where, follow_redirects=False)  # to /auth/login, then the issuer, then the sign-in page
    sent = browser.get(browser.get(login.headers["location"], follow_redirects=False).headers["location"], follow_redirects=False)
    challenge = parse_qs(urlsplit(sent.headers["location"]).query)["challenge"][0]
    signed = browser.post(f"{ISSUER}/owg/sso/challenges/{challenge}/sign-in", headers=landing, json={"name": name, "password": password}).json()
    back = browser.get(browser.get(signed["redirect_to"], follow_redirects=False).headers["location"], follow_redirects=False)
    browser.headers["x-csrf-token"] = browser.get("/auth/session").json()["csrf_token"]
    return back


def console_key(browser):
    """The access token the console's session for this browser holds now."""
    import asyncio

    from weightroom.console_auth import SESSION_COOKIE

    auth = browser.app.state.console_auth.built[1]
    return asyncio.run(auth.store.get(browser.cookies.get(SESSION_COOKIE))).tokens.access_token


def test_a_browser_signs_in_on_the_sign_in_page_and_comes_back_to_the_app(issuer):
    browser, users, landing, app, secret, _ = issuer
    sent = browser.get(authorize(client_id=app.client_id), follow_redirects=False)
    challenge = parse_qs(urlsplit(sent.headers["location"]).query)["challenge"][0]
    # The sign-in page's backend asks through the issuer's address: the challenge, then the sign-in.
    told = browser.get(f"{ISSUER}/owg/sso/challenges/{challenge}", headers=landing).json()
    signed = browser.post(f"{ISSUER}/owg/sso/challenges/{challenge}/sign-in", headers={**landing, "x-loadcoach-from": "203.0.113.9"},
                          json={"name": "pat", "password": "correct horse"}).json()
    back = browser.get(signed["redirect_to"], follow_redirects=False)  # the browser returns to the issuer
    code = parse_qs(urlsplit(back.headers["location"]).query)["code"][0]
    tokens = browser.post(ISSUER + "/oauth/token", auth=(app.client_id, secret),
                          data={"grant_type": "authorization_code", "code": code, "redirect_uri": BACK, "code_verifier": VERIFIER})
    info = browser.get(ISSUER + "/oauth/userinfo", headers={"authorization": "Bearer " + tokens.json()["access_token"]}).json()
    again = browser.get(authorize(client_id=app.client_id, prompt="none"), follow_redirects=False)  # the next app: no questions
    discovered = browser.get(ISSUER + "/.well-known/openid-configuration").json()
    console_here = browser.get(ISSUER + "/status", follow_redirects=False)
    issuer_elsewhere = browser.get("/oauth/authorize", follow_redirects=False)

    assert sent.status_code == 303 and sent.headers["location"].startswith(PAGE + "?challenge=")
    assert sent.headers["x-frame-options"] == "DENY" and "owg_flow" in sent.headers["set-cookie"]
    assert told["app"] == "Kitchen"
    assert back.headers["location"].startswith(BACK + "?code=") and "owg_sso=" in back.headers["set-cookie"]
    assert "secure" in back.headers["set-cookie"].lower() and "httponly" in back.headers["set-cookie"].lower()
    assert tokens.status_code == 200 and info["preferred_username"] == "pat"
    assert "code=" in again.headers["location"]
    assert discovered["issuer"] == ISSUER and discovered["authorization_endpoint"] == ISSUER + "/oauth/authorize"
    assert console_here.status_code == 404 and issuer_elsewhere.status_code == 404
    assert ISSUER in issuer_elsewhere.text  # says where single sign-on answers
    console_sign_in(browser, landing, 'jordan')
    assert account(browser, 'pat')['user']['sign_in_id'] == info['sub']


def test_while_single_sign_on_is_off_its_addresses_say_so(issuer):
    browser, _, landing, _, _, told = issuer
    told["sso_issuer"] = ""
    browser.app.state.issuer.told = (0.0, {})
    discovery = browser.get(ISSUER + "/.well-known/openid-configuration")
    relayed = browser.get(ISSUER + "/owg/sso/challenges/x", headers=landing)
    page = browser.get(ISSUER + "/oauth/authorize?client_id=x")
    browser.app.state.issuer.told = (1e18, {})  # turnstile not answering
    silent = browser.get(ISSUER + "/.well-known/openid-configuration")

    assert discovery.status_code == 503 and "Settings → Security" in discovery.json()["error_description"]
    assert discovery.json()["error"] == "temporarily_unavailable"
    assert relayed.status_code == 503 and "not set up" in relayed.json()["error"]["message"]
    assert page.status_code == 503 and "not set up" in page.text and page.headers["x-frame-options"] == "DENY"
    assert silent.status_code == 503 and "not answering" in silent.json()["error_description"]


def test_without_the_sign_in_page_the_issuer_shows_its_own_form(issuer):
    browser, users, landing, app, secret, told = issuer
    told["sso_sign_in_page_health"] = "https://home.example/health"
    browser.app.state.issuer.told = (0.0, {})
    browser.app.state.issuer.checked["https://home.example/health"] = (1e18, False)  # it did not answer
    form = browser.get(authorize(client_id=app.client_id), follow_redirects=False)
    challenge = front_helpers.issuer_state(form.text)["hidden"]["challenge"]
    wrong = browser.post(ISSUER + "/oauth/sign-in", data={"challenge": challenge, "name": "pat", "password": "wrong horse"}, follow_redirects=False)
    right = browser.post(ISSUER + "/oauth/sign-in", data={"challenge": challenge, "name": "pat", "password": "correct horse"}, follow_redirects=False)
    back = browser.get(right.headers["location"], follow_redirects=False)

    drawn = front_helpers.issuer_state(form.text)
    assert form.status_code == 200 and drawn["view"] == "sign-in" and drawn["action"] == "/oauth/sign-in" and drawn["restart"].startswith("/oauth/cancel?")
    assert wrong.status_code == 401 and front_helpers.issuer_state(wrong.text)["why"] == "Wrong name or password."
    assert front_helpers.issuer_state(wrong.text)["password"] == ""  # no second question: what was typed is not sent back
    assert right.status_code == 303 and back.headers["location"].startswith(BACK + "?code=")


def test_the_console_signs_in_through_its_issuer_and_old_cookies_no_longer_count(issuer):
    browser, users, landing, app, secret, _ = issuer
    nobody = browser.get(CONSOLE + "/requests", follow_redirects=False)
    login = browser.get(CONSOLE + nobody.headers["location"], follow_redirects=False)
    asked = browser.get(login.headers["location"], follow_redirects=False)  # nobody is signed in at the issuer: its sign-in page
    challenge = parse_qs(urlsplit(asked.headers["location"]).query)["challenge"][0]
    signed = browser.post(f"{ISSUER}/owg/sso/challenges/{challenge}/sign-in", headers=landing, json={"name": "pat", "password": "correct horse"}).json()
    back = browser.get(signed["redirect_to"], follow_redirects=False)
    done = browser.get(back.headers["location"], follow_redirects=False)
    page = browser.get(CONSOLE + "/no-such-page")  # signed in: a notice in the React frame, which asks /auth/session for its token
    key = console_key(browser)
    token = browser.get(CONSOLE + "/auth/session").json()["csrf_token"]
    silent = browser.get(authorize(client_id=app.client_id, prompt="none"), follow_redirects=False)  # the next app: no questions
    form = browser.get(CONSOLE + "/sign-in", follow_redirects=False)
    posted = browser.post(CONSOLE + "/sign-in", data={"name": "pat", "password": "correct horse", "next": "/chat"}, follow_redirects=False)
    # Another browser profile signed in at the issuer only: the console signs it in without a question.
    browser.cookies.delete("__Host-session")
    again = browser.get(CONSOLE + browser.get(CONSOLE + "/status", follow_redirects=False).headers["location"], follow_redirects=False)
    quietly = browser.get(browser.get(again.headers["location"], follow_redirects=False).headers["location"], follow_redirects=False)
    # A console cookie from before, alone, is no sign-in any more.
    browser.cookies.delete("__Host-session")
    browser.cookies.set("weightroom", users.new_key("pat"), domain="owg.example")
    old = browser.get(CONSOLE + "/status", follow_redirects=False)
    elsewhere = browser.get("http://10.0.0.5:8440/requests?part=x", follow_redirects=False)

    assert nobody.status_code == 303 and nobody.headers["location"] == "/auth/login?return_to=%2Frequests"
    query = parse_qs(urlsplit(login.headers["location"]).query)
    assert login.headers["location"].startswith(ISSUER + "/oauth/authorize?") and query["client_id"] == ["console"]
    assert query["redirect_uri"] == [CONSOLE + "/auth/callback"] and "owg-console" in query["scope"][0].split()
    assert asked.headers["location"].startswith(PAGE + "?challenge=")
    assert back.headers["location"].startswith(CONSOLE + "/auth/callback?code=")
    cookie = done.headers["set-cookie"]
    assert done.headers["location"] == "/requests" and "__Host-session=" in cookie
    assert all(flag in cookie.lower() for flag in ("secure", "httponly", "samesite=lax", "path=/"))
    assert page.status_code == 404 and users.by_key(key).name == "pat"
    assert token and token not in page.text and front_helpers.issuer_state(page.text)["signed_in"] is True  # the page itself carries no token
    assert "code=" in silent.headers["location"]
    assert form.headers["location"] == "/auth/login?return_to=%2Fstatus"
    assert posted.status_code == 303 and posted.headers["location"] == "/auth/login?return_to=%2Fchat"
    assert again.headers["location"].startswith(ISSUER + "/oauth/authorize?")
    assert quietly.headers["location"] == "/status" and "__Host-session=" in quietly.headers["set-cookie"]
    assert old.headers["location"] == "/auth/login?return_to=%2Fstatus"
    assert elsewhere.headers["location"] == CONSOLE + "/requests?part=x"  # the session cookie is the console address's alone


def test_without_the_console_extra_the_console_signs_in_itself(issuer, monkeypatch):
    browser, users, landing, app, secret, _ = issuer
    monkeypatch.setattr("weightroom.console_auth.available", lambda: False)  # suite-auth is not installed
    nobody = browser.get(CONSOLE + "/requests", follow_redirects=False)
    form = browser.get(CONSOLE + nobody.headers["location"].removeprefix(CONSOLE), follow_redirects=False)
    signed = browser.post(CONSOLE + "/sign-in", data={"name": "pat", "password": "correct horse", "next": "/status"}, follow_redirects=False)
    retired = [browser.get(CONSOLE + path, follow_redirects=False).status_code for path in ("/sso/console", "/sso/console/done", "/sso/adopt")]

    assert nobody.headers["location"].endswith("/sign-in?next=%2Frequests")
    assert form.status_code == 200 and "owg_sso_tried" not in form.headers.get("set-cookie", "")
    assert signed.headers["location"] == "/status"
    assert users.by_key(browser.cookies.get("weightroom", domain="owg.example")).name == "pat"
    assert all(code == 404 for code in retired)


def test_the_console_session_uses_its_token_refreshes_it_and_ends_with_the_shared_sign_in(issuer, monkeypatch):
    browser, users, landing, app, secret, _ = issuer
    console_sign_in(browser, landing, "pat")
    first = console_key(browser)
    me = users.by_key(first)
    from suite_auth.issuer import TokenSet
    with monkeypatch.context() as later:
        later.setattr(TokenSet, "expiring", lambda self, margin_s=30: True)  # as if five minutes had passed
        refreshed = browser.get("/status", follow_redirects=False)
    second = console_key(browser)
    still = browser.get("/status", follow_redirects=False)
    alive = users.by_key(second)
    sid = users.db.execute("SELECT id FROM sso_sessions WHERE account=?", (users.identity("pat"),)).fetchone()[0]
    users.db.execute("DELETE FROM keys WHERE hash IN (SELECT hash FROM keys WHERE sso=?)", (sid,))  # the issuer ended the tokens
    users.db.commit()
    ended = browser.get("/status", follow_redirects=False)
    rows = users.db.execute("SELECT COUNT(*) FROM suite_sessions").fetchone()[0]

    assert me.name == "pat" and refreshed.status_code == 200 and still.status_code == 200
    assert second != first and alive.name == "pat"
    assert ended.headers["location"] == "/auth/login?return_to=%2Fstatus" and rows == 0


def test_unsafe_console_requests_need_the_sessions_csrf_token(issuer):
    browser, users, landing, app, secret, _ = issuer
    console_sign_in(browser, landing, "jordan")
    token = browser.headers.pop("x-csrf-token")
    missing = browser.post("/api/v1/users/cleo", json={"do": "save"}, follow_redirects=False)
    wrong = browser.post("/api/v1/users/cleo", json={"do": "save"}, headers={"x-csrf-token": "not-it"}, follow_redirects=False)
    in_form = browser.post("/account/notifications/test/email", data={"csrf_token": token}, follow_redirects=False)
    in_header = browser.post("/api/v1/account/notices/read", headers={"x-csrf-token": token}, follow_redirects=False)

    assert missing.status_code == 403 and "safety token" in missing.text
    assert wrong.status_code == 403
    assert in_form.status_code != 403 and in_header.status_code != 403


def test_signing_out_of_the_console_ends_the_shared_sign_in_and_comes_back(issuer):
    browser, users, landing, app, secret, _ = issuer
    console_sign_in(browser, landing, "pat")
    key = console_key(browser)
    out = browser.post("/sign-out", follow_redirects=False)
    ended = browser.get(out.headers["location"], follow_redirects=False)
    after = browser.get("/status", follow_redirects=False)

    query = parse_qs(urlsplit(out.headers["location"]).query)
    assert out.headers["location"].startswith(ISSUER + "/oauth/end-session?") and query["post_logout_redirect_uri"] == [CONSOLE + "/"]
    assert "__Host-session=" in out.headers["set-cookie"] and users.db.execute("SELECT COUNT(*) FROM suite_sessions").fetchone()[0] == 0
    assert ended.headers["location"] == CONSOLE + "/" and users.by_key(key) is None  # the console's token ended with it
    assert users.db.execute("SELECT COUNT(*) FROM sso_sessions").fetchone()[0] == 0
    assert after.headers["location"] == "/auth/login?return_to=%2Fstatus"


def test_a_sign_in_that_comes_back_without_one_says_why_and_never_loops(issuer):
    browser, *_ = issuer
    cancelled = browser.get(CONSOLE + "/?auth_error=sign_in_cancelled", follow_redirects=False)
    page = browser.get(CONSOLE + cancelled.headers["location"])
    unknown = browser.get(CONSOLE + "/sign-in?auth_error=other")

    assert cancelled.headers["location"] == "/sign-in?auth_error=sign_in_cancelled"
    drawn = front_helpers.issuer_state(page.text)
    assert page.status_code == 401 and drawn["why"] == "The sign-in was cancelled."
    assert drawn["sso_restart"] == "/auth/login?return_to=%2Fstatus"  # only a link back to the issuer, no form
    assert "could not be completed" in front_helpers.issuer_state(unknown.text)["why"]


def test_an_administrator_registers_an_app_and_ends_a_shared_sign_in_from_the_users_page(issuer):
    browser, users, landing, app, secret, _ = issuer
    sent = browser.get(authorize(client_id=app.client_id), follow_redirects=False)  # pat signs in on the sign-in page
    challenge = parse_qs(urlsplit(sent.headers["location"]).query)["challenge"][0]
    browser.post(f"{ISSUER}/owg/sso/challenges/{challenge}/sign-in", headers=landing, json={"name": "pat", "password": "correct horse"})
    console_sign_in(browser, landing, "jordan")
    users.add("recipes", "kitchen")
    registered = browser.post("/api/v1/users/recipes", json={"do": "sso-save", "sso_title": "Recipes", "sso_kind": "confidential", "offline": True,
                                                             "sso_redirects": "https://recipes.example/cb\n", "sso_group": ["plain"], "trusted": True})
    shown = browser.get("/api/v1/users?name=recipes")
    emailed = browser.post("/api/v1/users/pat", json={"do": "email", "email": "pat@example.com"})
    pats = account(browser, "pat")
    sid = pats["sso"]["sessions"][0]["id"]
    ended = browser.post("/api/v1/users/pat", json={"do": "sso-end", "session": sid})
    # This browser's own shared sign-in is now jordan's, from signing in to the console, and jordan's group may not use the app.
    as_jordan = browser.get(authorize(client_id=app.client_id, prompt="none"), follow_redirects=False)
    left = users.db.execute("SELECT COUNT(*) FROM sso_sessions WHERE account=?", (users.identity("pat"),)).fetchone()[0]
    bad = browser.post("/api/v1/users/recipes", json={"do": "sso-save", "sso_redirects": "http://recipes.example/cb"})

    once = registered.json()["once"]
    assert registered.status_code == 200 and once[0]["what"] == "Client secret" and once[0]["secret"].startswith("owgs_")
    app_shown = shown.json()["sso"]["app"]
    assert app_shown["title"] == "Recipes" and app_shown["offline"] is True and "owgs_" not in shown.text  # so its page says Save registration
    assert emailed.status_code == 200 and users.email("pat") == "pat@example.com"
    session = pats["sso"]["sessions"][0]
    assert session["apps"] == [] and "sign-in page" in session["via"]  # signed in, not yet back at any app
    assert ended.status_code == 200 and left == 0
    assert "access_denied" in as_jordan.headers["location"]
    assert bad.status_code == 422 and "must use HTTPS" in bad.json()["error"]["message"]


def test_my_account_lists_shared_sign_ins_and_ends_one(issuer):
    browser, users, landing, app, secret, _ = issuer
    console_sign_in(browser, landing, "pat")  # signing in to the console starts a shared sign-in for this browser
    shared = browser.get("/api/v1/account").json()["shared_sessions"]
    sid = users.db.execute("SELECT id FROM sso_sessions WHERE account=?", (users.identity("pat"),)).fetchone()[0]
    assert [row["id"] for row in shared] == [sid] and "sign-in page" in shared[0]["via"] and shared[0].get("current")  # "Signed in on the sign-in page", Current
    ended = browser.post("/api/v1/account", json={"do": "shared-end", "id": sid}, follow_redirects=False)
    after = browser.get("/account", follow_redirects=False)  # the console's tokens ended with the shared sign-in
    assert ended.json()["said"] == "Signed out of every app that sign-in reached."
    assert users.db.execute("SELECT COUNT(*) FROM sso_sessions").fetchone()[0] == 0
    assert after.headers["location"] == "/auth/login?return_to=%2Faccount"


def test_offline_grant_can_be_revoked_in_my_account_and_users(issuer):

    browser, users, landing, app, _, _ = issuer
    account = users.identity("pat")
    console_sign_in(browser, landing, "pat")
    for administrator in (False, True):
        if administrator:
            console_sign_in(browser, landing, "jordan")
        with users.db:
            users.db.execute("INSERT INTO sso_offline_grants VALUES (?,?,?,?,?,?,?)",
                             ("offline_console", account, app.client_id, 1, 2e9, 1, '["pwd"]'))
        if administrator:
            assert [grant["app"] for grant in front_helpers.account(browser, "pat")["sso"]["offline_grants"]] == ["Kitchen"]
            answer = browser.post("/api/v1/users/pat", json={"do": "sso-end", "session": "offline_console"})
            assert answer.status_code == 200
        else:
            assert [grant["app"] for grant in browser.get("/api/v1/account").json()["offline_grants"]] == ["Kitchen"]
            answer = browser.post("/api/v1/account", json={"do": "shared-end", "id": "offline_console"})
            assert answer.json()["said"] == "Offline access revoked."
        assert users.db.execute("SELECT 1 FROM sso_offline_grants WHERE id='offline_console'").fetchone() is None


def test_a_page_and_a_form_are_sent_to_sign_in_with_where_they_return(issuer):
    browser, *_ = issuer
    posted = browser.post(CONSOLE + "/account/notifications/test/email", headers={"referer": CONSOLE + "/requests"}, follow_redirects=False)
    page = browser.get(CONSOLE + "/requests", follow_redirects=False)
    filtered = browser.get(CONSOLE + "/requests?state=done", follow_redirects=False)

    assert posted.headers["location"] == "/auth/login?return_to=%2Frequests"
    assert page.headers["location"] == "/auth/login?return_to=%2Frequests"
    assert filtered.headers["location"] == "/auth/login?return_to=%2Frequests%3Fstate%3Ddone"  # a deep link keeps its view


def test_the_users_and_groups_pages_choose_who_may_use_each_app(issuer):
    browser, users, landing, app, secret, _ = issuer
    console_sign_in(browser, landing, "jordan")
    own = lambda: users.db.execute("SELECT own FROM users WHERE name='cleo'").fetchone()[0]  # noqa: E731
    own_before = own()
    page = account(browser, "cleo")  # cleo's group may not use Kitchen
    saved = browser.post("/api/v1/users/cleo", json=account_save(page, app=[app.client_id]))
    after = account(browser, "cleo")
    own_after = own()
    group_page = group_view(browser, "careful")
    group_saved = browser.post("/api/v1/groups/careful", json=group_save(group_page, app=[app.client_id]))
    group_after = group_view(browser, "careful")
    kitchen = [row for row in users.db.execute("SELECT groups, accounts_added, accounts_removed FROM sso_apps WHERE client_id=?", (app.client_id,))][0]
    registered = browser.post("/api/v1/users/kitchen", json={"do": "sso-save", "sso_title": "Kitchen", "sso_kind": "confidential",
                                                             "sso_redirects": BACK, "sso_group": ["plain"], "trusted": True,
                                                             "sso_home": "https://kitchen.example/"})
    listed = browser.get(ISSUER + "/owg/sso/my-apps", headers={"authorization": "Bearer " + users.new_key("pat")}).json()

    kitchen_row = lambda found: next(row for row in found if row["client_id"] == app.client_id)  # noqa: E731
    assert not kitchen_row(page["sso"]["access"])["allowed"] and not kitchen_row(page["sso"]["access"])["group"]
    assert saved.status_code == 200
    assert own_after == own_before  # the rest of the form saved as it was
    assert kitchen_row(after["sso"]["access"])["allowed"] and not kitchen_row(after["sso"]["access"])["group"]  # so its page marks it given
    assert group_saved.status_code == 200 and kitchen_row(group_after["group"]["apps"])["allowed"]
    assert "careful" in kitchen[0] and users.identity("cleo") in kitchen[1]  # cleo's own gift stays hers, as a given ability does
    assert registered.status_code == 200 and listed["apps"][0]["home"] == "https://kitchen.example/"




@pytest.mark.skipif(not (web_console.WEB_DIR / "index.html").exists(), reason="the React console is not built (make web)")
@pytest.mark.parametrize("width", [1440, 390])
def test_the_issuer_pages_sign_in_and_ask_consent_under_the_strict_policy(issuer, desk, width):  # noqa: F811
    """The issuer's own form and the consent page in a browser, with their real headers: the strict policy holds
    (nothing is refused), and the forms' answers still redirect to the app at its own address."""
    playwright = pytest.importorskip("playwright.sync_api")
    browser, users, landing, app, secret, told = issuer
    told["sso_sign_in_page_health"] = "https://home.example/health"
    browser.app.state.issuer.told = (0.0, {})
    browser.app.state.issuer.checked["https://home.example/health"] = (1e18, False)  # the sign-in page is not answering
    shy, _ = desk[1].front.state.sso.register("kitchen", {"title": "Notes", "redirects": [BACK], "groups": ["plain"], "trusted": False})

    def serve(route):
        asked = route.request
        sent = {name: value for name, value in asked.headers.items() if name in ("content-type", "origin", "referer")}
        answer = browser.request(asked.method, asked.url, content=asked.post_data_buffer, headers=sent, follow_redirects=False)
        if answer.is_redirect:  # a fulfilled redirect is not routed again, so the browser is sent on by a page of the test's
            there = json.dumps(answer.headers["location"])
            return route.fulfill(status=200, content_type="text/html", body=f"<!doctype html><script>location.replace({there})</script>")
        route.fulfill(status=answer.status_code, body=answer.content,
                      headers={name: value for name, value in answer.headers.items() if name not in ("content-length", "content-encoding", "set-cookie")})

    with playwright.sync_playwright() as engine:
        chromium = engine.chromium.launch(headless=True, args=["--disable-gpu"])
        context = chromium.new_context(viewport={"width": width, "height": 900})
        context.route(ISSUER + "/**", serve)
        context.route("https://kitchen.example/**", lambda route: route.fulfill(status=200, content_type="text/html", body="<!doctype html><h1>Back in Notes</h1>"))
        page = context.new_page()
        refused, errors = [], []
        page.on("console", lambda message: refused.append(message.text) if "Content Security Policy" in message.text else None)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(authorize(client_id=shy.client_id))
        playwright.expect(page.get_by_role("heading", name="Sign in", exact=True)).to_be_visible()
        playwright.expect(page.get_by_label("Name", exact=True)).to_be_focused()
        page.get_by_label("Name", exact=True).fill("pat")
        page.get_by_label("Password", exact=True).fill("wrong horse")
        page.get_by_role("button", name="Sign in", exact=True).click()
        playwright.expect(page.get_by_role("alert")).to_contain_text("Wrong name or password.")
        page.get_by_label("Password", exact=True).fill("correct horse")
        page.get_by_role("button", name="Sign in", exact=True).click()
        playwright.expect(page.get_by_role("heading", name="Allow Notes?", exact=True)).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.get_by_role("button", name="Allow", exact=True).click()
        playwright.expect(page.get_by_role("heading", name="Back in Notes")).to_be_visible()
        assert page.url.startswith(BACK + "?code=")
        assert refused == [] and errors == []
        chromium.close()
    shown = browser.get(authorize(client_id=shy.client_id, prompt="login"), follow_redirects=False)
    assert shown.headers["referrer-policy"] == "same-origin" and shown.headers["x-frame-options"] == "DENY"


def test_a_passkey_signs_in_on_the_issuers_own_form(issuer, desk):  # noqa: F811
    """While the sign-in page is down, a passkey made there works on the fallback form, which is under the same domain."""
    from test_passkeys import Device

    browser, users, landing, app, _, told = issuer
    told |= {"sso_sign_in_page": "https://example/sign-in", "sso_sign_in_page_health": ""}
    face, phone, sso = browser.app.state.issuer, Device(origin=ISSUER), desk[1].front.state.sso.passkeys
    made = sso.start_adding(users.identity("pat"), "pat")
    sso.add(users.identity("pat"), phone.make(made), "Phone")

    async def down(address):
        return False

    face.healthy, face.told = down, (0.0, {})
    form = browser.get(authorize(client_id=app.client_id), follow_redirects=False)
    state = front_helpers.issuer_state(form.text)
    challenge = state["hidden"]["challenge"]
    url, own = ISSUER + "/oauth/passkey", {"origin": ISSUER}
    elsewhere = browser.post(url, json={"challenge": challenge}, headers={"origin": "https://evil.example"})
    options = browser.post(url, json={"challenge": challenge}, headers=own).json()["options"]
    signed = browser.post(url, json={"challenge": challenge, "credential": phone.answer(options)}, headers=own)
    again = browser.post(url, json={"challenge": challenge, "credential": phone.answer(options)}, headers=own)
    back = browser.get(signed.json()["redirect_to"], follow_redirects=False)

    assert state["passkey"] is True and elsewhere.status_code == 403 and options["rpId"] == "example"
    assert signed.status_code == 200 and "code=" in back.headers["location"]
    assert again.status_code == 404 and browser.post(url, content=b"[1]", headers=own).status_code == 400


def test_the_own_form_keeps_a_new_password_while_it_asks_for_a_code(issuer):
    """Someone who must choose a password and enter a code is asked for each once."""
    import time

    from loadcoach.users import code_at

    browser, users, _, app, _, told = issuer
    told["sso_sign_in_page"] = ""
    browser.app.state.issuer.told = (0.0, {})
    users.change("pat", password="first password", must_change=True)
    secret = users.start_second_step("pat")
    users.confirm_second_step("pat", code_at(secret, int(time.time() // 30) - 1))
    read = lambda page: front_helpers.issuer_state(page.text)  # noqa: E731
    state = read(browser.get(authorize(client_id=app.client_id), follow_redirects=False))
    fields = {**state["hidden"], "name": "pat", "password": "first password"}
    send = lambda **more: browser.post(ISSUER + "/oauth/sign-in", data={**fields, **more}, headers={"origin": ISSUER}, follow_redirects=False)  # noqa: E731
    code = code_at(secret, int(time.time() // 30))
    assert read(send())["wants"] == "code"
    assert read(send(code=code))["wants"] == "password"
    asked = read(send(new_password="a battery staple", new_again="a battery staple"))
    assert asked["wants"] == "code" and asked["new_password"] == "a battery staple"
    assert send(code=code, new_password=asked["new_password"], new_again=asked["new_password"]).status_code == 303


def test_a_locked_password_check_tells_the_sign_in_page_how_long(issuer):
    """The issuer passes `Retry-After` on."""
    browser, _, landing, app, _, _ = issuer
    sent = browser.get(authorize(client_id=app.client_id), follow_redirects=False)
    challenge = parse_qs(urlsplit(sent.headers["location"]).query)["challenge"][0]
    for _ in range(30):
        answer = browser.post(f"{ISSUER}/owg/sso/challenges/{challenge}/sign-in", headers=landing, json={"name": "pat", "password": "wrong"})
        if answer.status_code == 429:
            break
    assert int(answer.headers["retry-after"]) > 0


def test_a_real_browser_makes_a_passkey_and_signs_in_with_it(issuer, desk):  # noqa: F811
    """Chromium, with a virtual authenticator, reads the server's options and answers the issuer's own form."""
    from playwright.sync_api import sync_playwright

    browser, users, _, app, _, told = issuer
    told["sso_sign_in_page"] = ""
    browser.app.state.issuer.told = (0.0, {})
    passkeys, account_id = desk[1].front.state.sso.passkeys, users.identity("pat")
    arrived = []

    def answer(route):
        if route.request.url.startswith(BACK):
            arrived.append(route.request.url)
            return route.fulfill(status=200, body="in")
        asked = route.request
        said = browser.request(asked.method, asked.url, content=asked.post_data_buffer, follow_redirects=False,
                               headers={name: value for name, value in asked.headers.items() if name in ("content-type", "origin")})
        if "location" in said.headers:  # a fulfilled redirect is not intercepted again, so the page goes on by itself
            return route.fulfill(status=200, content_type="text/html", body=f"<script>location.replace({json.dumps(said.headers['location'])})</script>")
        return route.fulfill(status=said.status_code, body=said.content, headers={
            name: value for name, value in said.headers.items() if name in ("content-type", "content-security-policy")})

    with sync_playwright() as driver:
        chromium = driver.chromium.launch()
        page = chromium.new_page()
        page.set_default_timeout(8000)
        page.route("**/*", answer)
        devtools = page.context.new_cdp_session(page)
        devtools.send("WebAuthn.enable")
        devtools.send("WebAuthn.addVirtualAuthenticator", {"options": {
            "protocol": "ctap2", "transport": "internal", "hasResidentKey": True, "hasUserVerification": True,
            "isUserVerified": True, "automaticPresenceSimulation": True}})
        page.goto(authorize(client_id=app.client_id))
        made = page.evaluate("""async (options) => (await navigator.credentials.create(
            {publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options)})).toJSON()""", passkeys.start_adding(account_id, "pat"))
        passkeys.add(account_id, made, "Laptop")
        page.get_by_role("button", name="Sign in with a passkey").click()
        page.wait_for_url(BACK + "**")
        chromium.close()
    assert "code=" in arrived[0] and users.factors.passkeys(account_id)[0]["last_used"]
