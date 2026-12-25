"""The issuer's pages: a browser signs in once, on the owner's sign-in page or the console, and every app follows."""

import base64
import hashlib
from urllib.parse import parse_qs, urlsplit

import pytest

from test_weightroom import desk  # noqa: F401  (a fixture)
from turnstile.sso import b64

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
    assert f'id="account-sign-in-id" class="text-break">{info["sub"]}</code>' in browser.get('/users/pat').text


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
    challenge = form.text.split('name="challenge" value="')[1].split('"')[0]
    wrong = browser.post(ISSUER + "/oauth/sign-in", data={"challenge": challenge, "name": "pat", "password": "wrong horse"}, follow_redirects=False)
    right = browser.post(ISSUER + "/oauth/sign-in", data={"challenge": challenge, "name": "pat", "password": "correct horse"}, follow_redirects=False)
    back = browser.get(right.headers["location"], follow_redirects=False)

    assert form.status_code == 200 and 'action="/oauth/sign-in"' in form.text and "Cancel" in form.text
    assert wrong.status_code == 401 and "Wrong name or password." in wrong.text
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
    page = browser.get(CONSOLE + "/account")  # a Jinja page: Model requests is React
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
    assert page.status_code == 200 and users.by_key(key).name == "pat"
    assert f'<meta name="csrf-token" content="{token}">' in page.text and "/static/csrf.js" in page.text
    assert f'<form method="post" action="/sign-out" class="m-0"><input type="hidden" name="csrf_token" value="{token}">' in page.text
    assert "code=" in silent.headers["location"]
    assert form.headers["location"] == "/auth/login?return_to=%2Fstatus"
    assert posted.status_code == 303 and posted.headers["location"] == "/auth/login?return_to=%2Fchat"
    assert again.headers["location"].startswith(ISSUER + "/oauth/authorize?")
    assert quietly.headers["location"] == "/status" and "__Host-session=" in quietly.headers["set-cookie"]
    assert old.headers["location"] == "/auth/login?return_to=%2Fstatus"
    assert elsewhere.headers["location"] == CONSOLE + "/requests?part=x"  # the session cookie is the console address's alone


def test_without_the_console_extra_the_console_signs_in_itself_through_the_shared_sign_in(issuer, monkeypatch):
    browser, users, landing, app, secret, _ = issuer
    monkeypatch.setattr("weightroom.console_auth.available", lambda: False)  # suite-auth is not installed
    nobody = browser.get(CONSOLE + "/requests", follow_redirects=False)
    asked = browser.get(nobody.headers["location"], follow_redirects=False)  # the issuer: nobody is signed in here
    form = browser.get(asked.headers["location"], follow_redirects=False)
    again = browser.get(CONSOLE + "/requests", follow_redirects=False)  # not asked again for a minute
    signed = browser.post(CONSOLE + "/sign-in", data={"name": "pat", "password": "correct horse", "next": "/status"}, follow_redirects=False)
    adopted = browser.get(signed.headers["location"], follow_redirects=False)
    silent = browser.get(authorize(client_id=app.client_id, prompt="none"), follow_redirects=False)
    # Another browser profile signed in on the issuer only: the console signs it in silently.
    browser.cookies.delete("weightroom")
    browser.cookies.delete("owg_sso_tried")
    asked_again = browser.get(browser.get(CONSOLE + "/requests", follow_redirects=False).headers["location"], follow_redirects=False)
    done = browser.get(asked_again.headers["location"], follow_redirects=False)

    assert nobody.headers["location"] == ISSUER + "/sso/console?next=%2Frequests"
    assert asked.headers["location"] == CONSOLE + "/sign-in?next=%2Frequests&sso=none"
    assert form.status_code == 200 and "owg_sso_tried" in form.headers["set-cookie"]
    assert again.headers["location"] == "/sign-in?next=%2Frequests"
    assert signed.headers["location"].startswith(ISSUER + "/sso/adopt?ticket=")
    assert adopted.headers["location"] == CONSOLE + "/status" and "owg_sso=" in adopted.headers["set-cookie"]
    assert "code=" in silent.headers["location"]
    assert asked_again.headers["location"].startswith(CONSOLE + "/sso/console/done?ticket=")
    assert done.headers["location"] == "/requests" and users.by_key(browser.cookies.get("weightroom", domain="owg.example")).name == "pat"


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
    missing = browser.post("/users/cleo", data={"do": "save"}, follow_redirects=False)
    wrong = browser.post("/users/cleo", data={"do": "save"}, headers={"x-csrf-token": "not-it"}, follow_redirects=False)
    in_form = browser.post("/account/notices/read", data={"csrf_token": token, "theme": "nonsense"}, follow_redirects=False)
    in_header = browser.post("/account/notices/read", data={"theme": "nonsense"}, headers={"x-csrf-token": token}, follow_redirects=False)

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
    assert page.status_code == 401 and "The sign-in was cancelled." in page.text
    assert 'href="/auth/login?return_to=%2Fstatus"' in page.text and 'name="password"' not in page.text
    assert "could not be completed" in unknown.text


def test_an_administrator_registers_an_app_and_ends_a_shared_sign_in_from_the_users_page(issuer):
    browser, users, landing, app, secret, _ = issuer
    sent = browser.get(authorize(client_id=app.client_id), follow_redirects=False)  # pat signs in on the sign-in page
    challenge = parse_qs(urlsplit(sent.headers["location"]).query)["challenge"][0]
    browser.post(f"{ISSUER}/owg/sso/challenges/{challenge}/sign-in", headers=landing, json={"name": "pat", "password": "correct horse"})
    console_sign_in(browser, landing, "jordan")
    users.add("recipes", "kitchen")
    registered = browser.post("/users/recipes", data={"do": "sso-save", "sso_title": "Recipes", "sso_kind": "confidential", "offline": "on",
                                                      "sso_redirects": "https://recipes.example/cb\n", "sso_group": ["plain"], "trusted": "on"})
    shown = browser.get("/users/recipes")
    emailed = browser.post("/users/pat", data={"do": "email", "email": "pat@example.com"}, follow_redirects=False)
    pats = browser.get("/users/pat")
    sid = pats.text.split('name="session" value="')[1].split('"')[0]
    ended = browser.post("/users/pat", data={"do": "sso-end", "session": sid}, follow_redirects=False)
    # This browser's own shared sign-in is now jordan's, from signing in to the console, and jordan's group may not use the app.
    as_jordan = browser.get(authorize(client_id=app.client_id, prompt="none"), follow_redirects=False)
    left = users.db.execute("SELECT COUNT(*) FROM sso_sessions WHERE account=?", (users.identity("pat"),)).fetchone()[0]
    bad = browser.post("/users/recipes", data={"do": "sso-save", "sso_redirects": "http://recipes.example/cb"})

    assert registered.status_code == 200 and "Client secret" in registered.text and "owgs_" in registered.text
    assert "Recipes" in shown.text and "Save registration" in shown.text and "owgs_" not in shown.text
    assert 'name="offline" type="checkbox" class="form-check-input" checked' in shown.text
    assert emailed.status_code == 303 and users.email("pat") == "pat@example.com"
    assert "none yet" in pats.text and "sign-in page" in pats.text  # signed in, not yet back at any app
    assert ended.status_code == 303 and left == 0
    assert "access_denied" in as_jordan.headers["location"]
    assert bad.status_code == 400 and "must use HTTPS" in bad.text


def test_my_account_lists_shared_sign_ins_and_ends_one(issuer):
    browser, users, landing, app, secret, _ = issuer
    console_sign_in(browser, landing, "pat")  # signing in to the console starts a shared sign-in for this browser
    page = browser.get("/account")
    sid = users.db.execute("SELECT id FROM sso_sessions WHERE account=?", (users.identity("pat"),)).fetchone()[0]
    assert "Single sign-on" in page.text and "Signed in on the sign-in page" in page.text and "Current" in page.text
    ended = browser.post(f"/account/shared-sign-ins/{sid}/remove", follow_redirects=False)
    after = browser.get("/account", follow_redirects=False)  # the console's tokens ended with the shared sign-in
    assert ended.status_code == 303 and users.db.execute("SELECT COUNT(*) FROM sso_sessions").fetchone()[0] == 0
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
        page = browser.get("/users/pat" if administrator else "/account")
        assert "Offline grants" in page.text and "Kitchen" in page.text and ">Revoke</button>" in page.text
        if administrator:
            answer = browser.post("/users/pat", data={"do": "sso-end", "session": "offline_console"}, follow_redirects=False)
        else:
            answer = browser.post("/account/shared-sign-ins/offline_console/remove", follow_redirects=False)
            assert "Offline%20access%20revoked" in answer.headers["location"]
        assert answer.status_code == 303
        assert users.db.execute("SELECT 1 FROM sso_offline_grants WHERE id='offline_console'").fetchone() is None


def test_a_polling_fragment_is_sent_to_sign_in_as_its_whole_page(issuer):
    browser, *_ = issuer
    fragment = browser.get(CONSOLE + "/requests?part=list", headers={"hx-request": "true", "hx-current-url": CONSOLE + "/requests?state=done"},
                           follow_redirects=False)
    posted = browser.post(CONSOLE + "/account/notices/read", headers={"referer": CONSOLE + "/requests"}, follow_redirects=False)
    page = browser.get(CONSOLE + "/requests", follow_redirects=False)

    assert fragment.status_code == 204 and fragment.headers["hx-redirect"] == "/auth/login?return_to=%2Frequests%3Fstate%3Ddone"
    assert "location" not in fragment.headers
    assert posted.headers["location"] == "/auth/login?return_to=%2Frequests"
    assert page.headers["location"] == "/auth/login?return_to=%2Frequests"


def policy_form(html: str) -> list[tuple[str, str]]:
    """What a browser sends from the page's one permissions form (class account-policy), as it stands."""
    from html.parser import HTMLParser

    class Form(HTMLParser):
        def __init__(self):
            super().__init__()
            self.inside, self.fields, self.select, self.area, self.option = False, [], None, None, None

        def handle_starttag(self, tag, attrs):
            attrs = dict(attrs)
            if tag == "form" and "account-policy" in (attrs.get("class") or ""):
                self.inside = True
            if not self.inside or "disabled" in attrs:
                return
            name = attrs.get("name")
            if tag == "input" and name and attrs.get("type") not in ("submit", "button"):
                if attrs.get("type") in ("checkbox", "radio"):
                    if "checked" in attrs:
                        self.fields.append((name, attrs.get("value", "on")))
                else:
                    self.fields.append((name, attrs.get("value") or ""))
            elif tag == "select" and name:
                self.select = [name, None, None]
            elif tag == "option" and self.select:
                self.option = [attrs.get("value"), "", "selected" in attrs]  # without a value, a browser sends its text
            elif tag == "textarea" and name:
                self.area = [name, ""]

        def handle_data(self, data):
            if self.area is not None:
                self.area[1] += data
            if self.option is not None:
                self.option[1] += data

        def handle_endtag(self, tag):
            if tag == "option" and self.option is not None and self.select:
                value = self.option[0] if self.option[0] is not None else self.option[1].strip()
                if self.select[2] is None:
                    self.select[2] = value
                if self.option[2]:
                    self.select[1] = value
                self.option = None
            if tag == "form" and self.inside:
                self.inside = False
            elif tag == "select" and self.select:
                chosen = self.select[1] if self.select[1] is not None else self.select[2]
                self.fields.append((self.select[0], chosen or ""))
                self.select = None
            elif tag == "textarea" and self.area is not None:
                self.fields.append(tuple(self.area))
                self.area = None

    form = Form()
    form.feed(html)
    return form.fields


def as_data(fields: list[tuple[str, str]]) -> dict[str, list[str]]:
    """Form fields as the test client sends them: each name with its values in order."""
    data: dict[str, list[str]] = {}
    for name, value in fields:
        data.setdefault(name, []).append(value)
    return data


def test_the_users_and_groups_pages_choose_who_may_use_each_app(issuer):
    browser, users, landing, app, secret, _ = issuer
    console_sign_in(browser, landing, "jordan")
    own = lambda: users.db.execute("SELECT own FROM users WHERE name='cleo'").fetchone()[0]  # noqa: E731
    own_before = own()
    page = browser.get("/users/cleo").text  # cleo's group may not use Kitchen
    sent = [field for field in policy_form(page) if field[0] != "app"] + [("app", app.client_id), ("do", "save")]
    saved = browser.post("/users/cleo", data=as_data(sent), follow_redirects=False)
    after = browser.get("/users/cleo").text
    own_after = own()
    group_page = browser.get("/groups/careful").text
    group_sent = [field for field in policy_form(group_page) if field[0] != "app"] + [("app", app.client_id), ("do", "save")]
    group_saved = browser.post("/groups/careful", data=as_data(group_sent), follow_redirects=False)
    group_after = browser.get("/groups/careful").text
    kitchen = [row for row in users.db.execute("SELECT groups, accounts_added, accounts_removed FROM sso_apps WHERE client_id=?", (app.client_id,))][0]
    registered = browser.post("/users/kitchen", data={"do": "sso-save", "sso_title": "Kitchen", "sso_kind": "confidential",
                                                      "sso_redirects": BACK, "sso_group": ["plain"], "trusted": "on",
                                                      "sso_home": "https://kitchen.example/"}, follow_redirects=False)
    listed = browser.get(ISSUER + "/owg/sso/my-apps", headers={"authorization": "Bearer " + users.new_key("pat")}).json()

    assert 'name="apps_listed"' in page and f'value="{app.client_id}" type="checkbox" class="form-check-input" >' in page
    assert saved.status_code == 303
    assert own_after == own_before  # the rest of the form saved as it was
    assert f'value="{app.client_id}" type="checkbox" class="form-check-input" checked' in after and "given" in after
    assert group_saved.status_code == 303 and f'value="{app.client_id}" type="checkbox" class="form-check-input" checked' in group_after
    assert "careful" in kitchen[0] and users.identity("cleo") in kitchen[1]  # cleo's own gift stays hers, as a given ability does
    assert registered.status_code == 303 and listed["apps"][0]["home"] == "https://kitchen.example/"
