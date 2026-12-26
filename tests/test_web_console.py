"""The React console's server side (phase 11, wave 0): its page, its strict policy, its built files and the shell API."""

import json

import pytest

from weightroom import web_console
from test_weightroom import desk, sign_in  # noqa: F401


@pytest.fixture
def built(tmp_path, monkeypatch):
    """A stand-in for the Vite build, set up before Weight Room is built (the asset mount is fixed then)."""
    dist = tmp_path / "web-dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text(
        '<!doctype html><meta name="csp-nonce" content="__CSP_NONCE__"><div id="root"></div>'
        '<script type="module" src="/web/assets/index-abc.js"></script>'
    )
    (dist / "assets" / "index-abc.js").write_text("console.log('shell')")
    monkeypatch.setattr(web_console, "WEB_DIR", dist)
    return dist


def test_a_moved_page_is_the_react_app_with_a_fresh_nonce_and_the_strict_policy(built, desk):  # noqa: F811
    browser = desk[0]
    sign_in(browser, "jordan")
    first, second = browser.get("/log"), browser.get("/log")
    assert first.status_code == 200 and '<div id="root">' in first.text and "__CSP_NONCE__" not in first.text
    policy = first.headers["content-security-policy"]
    nonce = first.text.split('content="')[1].split('"')[0]
    assert f"'nonce-{nonce}'" in policy and "script-src 'self'" in policy and "unsafe-inline" not in policy
    assert nonce not in second.text  # a new nonce every time
    assert first.headers["cache-control"] == "no-store"
    assert browser.get("/web/assets/index-abc.js").text == "console.log('shell')"


def test_every_answer_carries_the_suites_strict_policy_and_a_page_keeps_its_own(built, desk):  # noqa: F811
    """SECURITY-006 everywhere: what sets no policy of its own (the API, assets, icons, a refusal in plain text)
    gets the suite's; the console's page keeps its nonce and the issuer's sign-in its policy without form-action."""
    from suite_common.middleware import DEFAULT_CSP

    browser = desk[0]
    sign_in(browser, "jordan")
    for path in ("/api/v1/shell?path=/status", "/web/assets/index-abc.js", "/static/favicon.svg", "/health"):
        assert browser.get(path).headers["content-security-policy"] == DEFAULT_CSP, path
    page = browser.get("/log").headers["content-security-policy"]
    assert page.startswith(web_console.POLICY) and "style-src-elem 'self' 'nonce-" in page
    browser.cookies.clear()
    signing_in = browser.get("/sign-in").headers["content-security-policy"]
    assert signing_in.startswith(web_console.ISSUER_POLICY) and "form-action" not in signing_in


def test_a_moved_page_sends_someone_signed_out_to_sign_in(built, desk):  # noqa: F811
    browser = desk[0]
    answer = browser.get("/log", follow_redirects=False)
    assert answer.status_code in (302, 303) and "sign-in" in answer.headers["location"]


def test_without_a_build_the_page_says_how_to_get_one(tmp_path, monkeypatch, desk):  # noqa: F811
    monkeypatch.setattr(web_console, "WEB_DIR", tmp_path / "nothing")
    browser = desk[0]
    sign_in(browser, "jordan")
    answer = browser.get("/log")
    assert answer.status_code == 503 and "owg update" in answer.text


def test_the_shell_api_refuses_in_the_suite_shape_when_nobody_is_signed_in(desk):  # noqa: F811
    answer = desk[0].get("/api/v1/shell?path=/log")
    assert answer.status_code == 401
    assert (
        set(answer.json()["error"]) == {"code", "message", "details", "request_id"} and answer.json()["error"]["code"] == "unauthenticated"
    )


def test_the_shell_api_is_the_frames_navigation_for_the_page(desk):  # noqa: F811
    browser = desk[0]
    sign_in(browser, "jordan")
    shell = browser.get("/api/v1/shell?path=/log").json()
    assert shell["section"] == "Logs" and shell["active"] == "/log" and shell["person"]["name"] == "jordan"
    names = [category["name"] for category in shell["categories"]]
    assert names.index("Apps") < names.index("Settings") and "Docs" in names
    rail = {link["href"]: link for link in shell["links"]}
    assert (
        rail["/usage"]["heading"] == "Overview"
        and rail["/requests"]["heading"] == "Model activity"
        and rail["/log"]["heading"] == "Diagnostics"
    )
    assert rail["/reliability"]["heading"] is None
    settings = next(category for category in shell["categories"] if category["name"] == "Settings")
    assert settings["href"] == settings["links"][0]["href"] and any(link["href"] == "/users" for link in settings["links"])
    assert "/log" in shell["migrated"] and isinstance(shell["unavailable_nodes"], list)
    assert browser.get("/api/v1/shell?path=/log").headers["cache-control"] == "no-store"


def test_the_shell_api_shows_only_what_the_account_may_open(desk):  # noqa: F811
    browser = desk[0]
    sign_in(browser, "pat")
    names = [category["name"] for category in browser.get("/api/v1/shell?path=/chat").json()["categories"]]
    assert "Apps" not in names and "Interact" in names


def test_the_shell_api_takes_only_the_consoles_own_addresses(desk):  # noqa: F811
    browser = desk[0]
    sign_in(browser, "jordan")
    for path in ("https://elsewhere.example/", "//elsewhere.example/", "log", "/" + "x" * 600):
        answer = browser.get("/api/v1/shell", params={"path": path})
        assert answer.status_code == 422 and answer.json()["error"]["code"] == "validation_failed", path


def test_the_strip_stream_sends_the_meters_as_json(desk):  # noqa: F811
    browser = desk[0]
    assert browser.get("/api/v1/strip/stream?once=1").json()["error"]["code"] == "unauthenticated"
    sign_in(browser, "jordan")
    answer = browser.get("/api/v1/strip/stream?once=1")
    assert answer.status_code == 200 and answer.headers["content-type"].startswith("text/event-stream")
    frame = answer.text.split("data: ", 1)[1].split("\n\n", 1)[0]
    meters = json.loads(frame)
    assert isinstance(meters, list) and all({"hostname", "href", "gpu", "memory_percent", "load"} <= set(meter) for meter in meters)


def test_the_strip_meters_are_the_hosts_bars():
    hosts = [
        {
            "hostname": "jpk-main",
            "fingerprint": "abc",
            "state": "awake",
            "telemetry": {"cards": [{"memory_used": 12000, "memory_total": 24000, "load": 37.4}]},
        },
        {
            "hostname": "k-srv",
            "state": "awake",
            "disabled_nodes": ["old"],
            "telemetry": {"memory": {"used": 3, "total": 4}, "processor": {"load": 9.6}},
        },
        {"hostname": "asleep", "state": "asleep", "telemetry": None},
    ]
    gpu, plain, quiet = web_console.meters(hosts)
    assert gpu == {
        "hostname": "jpk-main",
        "href": "/telemetry/abc",
        "state": "awake",
        "disabled_nodes": [],
        "gpu": True,
        "memory_percent": 50,
        "load": 37,
    }
    assert (
        plain["gpu"] is False
        and plain["memory_percent"] == 75
        and plain["load"] == 10
        and plain["href"] == "/telemetry"
        and plain["disabled_nodes"] == ["old"]
    )
    assert quiet["memory_percent"] is None and quiet["load"] is None


def test_a_moved_page_may_accept_either_of_two_abilities():
    from weightroom import web_console

    assert web_console.allowed("/voice/desktop", ["front-voice"]) and web_console.allowed("/voice/desktop", ["superuser"])
    assert not web_console.allowed("/voice/desktop", ["manage-settings"])
    assert web_console.allowed("/apps", ["manage-settings"]) and not web_console.allowed("/apps", ["front-voice"])
    assert web_console.allowed("/log", [])  # a page with no rule


def test_the_sign_in_page_is_the_react_app_with_its_state_in_a_data_block(built, desk):  # noqa: F811
    """The console's own sign-in form (no issuer): web/src/issuer/ draws it from `#owg-issuer`, under the strict
    policy without `form-action` (an issuer form's answer is a redirect to the app that asked)."""
    from front_helpers import issuer_state

    browser = desk[0]
    shown = browser.get("/sign-in?next=/chat")
    assert shown.status_code == 200 and '<div id="root">' in shown.text and "__CSP_NONCE__" not in shown.text
    policy = shown.headers["content-security-policy"]
    assert (
        "script-src 'self'" in policy
        and "frame-ancestors 'none'" in policy
        and "form-action" not in policy
        and "unsafe-inline" not in policy
    )
    assert shown.headers["cache-control"] == "no-store"
    state = issuer_state(shown.text)
    assert state["view"] == "sign-in" and state["action"] == "/sign-in" and state["next"] == "/chat" and state["password"] == ""
    # What a person typed comes back escaped: it cannot end the data block, and reads back as typed.
    typed = "</script><script>alert(1)</script>&"
    refused = browser.post("/sign-in", data={"name": typed, "password": "wrong", "next": "/chat"})
    assert refused.status_code == 401 and "<script>alert(1)" not in refused.text and "</script><script>" not in refused.text
    assert issuer_state(refused.text)["name"] == typed and issuer_state(refused.text)["password"] == ""


def test_an_issuer_page_names_a_view_it_draws():
    with pytest.raises(ValueError):
        web_console.issuer_page("account", {}, "Account")
