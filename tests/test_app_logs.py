"""Apps -> Logs: the front machine's log helper asked at its socket, and its lines shown as System logs shows a journal."""

import json
import socketserver
import threading

import pytest

from weightroom import app_logs
from weightroom.suite_apps import Entry
from test_console_browser import browser_context, playwright
from test_suite_apps import apps_listed  # noqa: F401
from test_weightroom import desk, sign_in  # noqa: F401

REQUEST = {
    "time": "2027-01-01T10:00:02.000Z",
    "level": "error",
    "service": "jot",
    "msg": "GET /api/v1/notes 500",
    "route": "/api/v1/notes",
    "method": "GET",
    "status": 500,
    "duration_ms": 12.5,
    "error": {"type": "KeyError", "message": "gone"},
    "data": {"api_key": "plain-to-see"},
}
APP = {
    "service": "app",
    "state": "running",
    "lines": [
        "2027-01-01T10:00:01.123456789Z INFO: started with lc_abcdefghijklmnop",
        "2027-01-01T10:00:02.000000000Z " + json.dumps(REQUEST),
        "2027-01-01T10:00:04.000000000Z Traceback (most recent call last):",
        '2027-01-01T10:00:04.000000100Z   File "x.py", line 1',
        "2027-01-01T10:00:04.000000200Z ValueError: bad",
    ],
}
MIGRATE = {"service": "migrate", "state": "exited", "lines": ["2027-01-01T10:00:00.000000000Z migrated", "2027-01-01T10:00:03Z done"]}


@pytest.fixture
def helper(tmp_path, monkeypatch):
    """A stand-in for ops/app-logs at a real socket; its `asked` are the questions, `read` what it answers to one."""

    class Answer(socketserver.StreamRequestHandler):
        def handle(self):
            question = json.loads(self.rfile.readline())
            server.asked.append(question)
            listed = {"apps": [{"name": "tasky", "port": 42020}, {"name": "jot-suite", "port": 42019}, {"name": "pantry", "port": 42023}]}
            self.wfile.write(json.dumps(listed if question["do"] == "list" else server.read).encode() + b"\n")

    path = tmp_path / "logs.sock"
    server = socketserver.ThreadingUnixStreamServer(str(path), Answer)
    server.asked, server.read = [], {"app": "jot-suite", "truncated": True, "containers": [APP, MIGRATE]}
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(app_logs, "SOCKET", path)
    yield server
    server.shutdown()
    server.server_close()


def test_containers_become_one_journal_in_time_order_without_secrets():
    shown = app_logs.journal([APP, MIGRATE], "jot")
    assert [(one["source"], one["level"]) for one in shown["entries"]] == [
        ("migrate", "unclassified"),
        ("app", "info"),
        ("app", "error"),
        ("migrate", "unclassified"),
        ("app", "error"),
    ]
    assert shown["entries"][2]["message"] == "GET /api/v1/notes 500 · 12.5 ms · KeyError: gone"
    assert shown["entries"][4]["raw"].count("\n") == 2  # the traceback is one entry
    assert shown["count"] == 5 and shown["errors"] == 2 and shown["duration"] == "4 s"
    told = json.dumps(shown)
    assert "plain-to-see" not in told and "lc_abcdefghijklmnop" not in told and "[redacted-token]" in told


def test_lines_that_are_not_suite_json_are_kept_as_printed():
    lines = ["2027-01-01T10:00:01Z {not json", "2027-01-01T10:00:02Z [1, 2]", '2027-01-01T10:00:03Z {"a": 1}', "no time at all", ""]
    shown = app_logs.journal([{"service": "app", "state": "running", "lines": lines}], "jot")
    assert {"2027-01-01T10:00:01Z {not json", "2027-01-01T10:00:02Z [1, 2]"} <= {one["raw"] for one in shown["entries"]}
    same = {"service": "app", "state": "running", "lines": ["2027-01-01T10:00:01Z same"]}
    twice = app_logs.journal([same, {**same, "service": "worker"}], "jot")["entries"]
    assert sorted(one["source"] for one in twice) == ["app", "worker"] and len({one["id"] for one in twice}) == 2


def test_an_app_is_titled_from_the_catalogue_by_its_port():
    listed = [{"name": "ai-debate", "port": 42002}, {"name": "pantry", "port": 42023}]
    assert app_logs.choices(listed, [Entry("aidebate", "AI Debate", port=42002)]) == [
        {"name": "ai-debate", "title": "AI Debate"},
        {"name": "pantry", "title": "pantry"},
    ]


def test_the_page_reads_one_app_and_one_container(helper, apps_listed, desk):  # noqa: F811
    browser = desk[0]
    sign_in(browser, "jordan")
    body = browser.get("/api/v1/apps/logs").json()
    assert [one["title"] for one in body["apps"]] == ["Jot", "pantry", "Tasky"] and body["app"] == "jot-suite"
    assert body["services"] == ["app", "migrate"] and body["truncated"] and body["journal"]["count"] == 5 and body["problem"] == ""
    assert helper.asked[-1] == {"do": "read", "app": "jot-suite", "lines": 200}
    one = browser.get("/api/v1/apps/logs?app=tasky&service=migrate&lines=50&at=2027-01-01T10:00:00Z&before=10&after=5")
    assert (
        one.headers["cache-control"] == "no-store" and one.json()["services"] == ["app", "migrate"] and one.json()["journal"]["count"] == 2
    )
    assert helper.asked[-1] == {"do": "read", "app": "tasky", "lines": 50, "since": 1798797590.0, "until": 1798797605.0}
    assert browser.get("/api/v1/apps/logs?app=nope").status_code == 404
    before = len(helper.asked)
    for query in ("lines=0", "lines=9999", "lines=x", "at=noon", "before=-1", "after=inf"):
        refused = browser.get("/api/v1/apps/logs?" + query).json()
        assert refused["problem"].startswith("Ask for 1 to 5000 lines") and refused["journal"]["count"] == 0, query
    assert all(asked == {"do": "list"} for asked in helper.asked[before:])
    assert browser.post("/api/v1/apps/logs").status_code == 405


def test_a_helper_that_refuses_or_is_not_there_is_explained(helper, desk, monkeypatch, tmp_path):  # noqa: F811
    browser = desk[0]
    sign_in(browser, "jordan")
    helper.read = {"error": {"code": "too_slow", "message": "Reading the log took too long. Ask for a shorter time."}}
    body = browser.get("/api/v1/apps/logs").json()
    assert body["problem"].startswith("Reading the log took too long") and len(body["apps"]) == 3
    monkeypatch.setattr(app_logs, "SOCKET", tmp_path / "missing.sock")
    body = browser.get("/api/v1/apps/logs").json()
    assert "ops/app-logs/setup.sh" in body["problem"] and body["apps"] == [] and body["journal"]["entries"] == []
    (tmp_path / "dead.sock").write_text("")
    monkeypatch.setattr(app_logs, "SOCKET", tmp_path / "dead.sock")
    assert "is not answering" in browser.get("/api/v1/apps/logs").json()["problem"]


def test_reading_apps_logs_needs_restart_services(helper, desk):  # noqa: F811
    browser = desk[0]
    sign_in(browser, "jordan")
    shell = browser.get("/api/v1/shell?path=/apps/logs").json()
    assert shell["section"] == "Apps" and shell["active"] == "/apps/logs"
    sign_in(browser, "pat")
    assert browser.get("/apps/logs").status_code == 403
    refused = browser.get("/api/v1/apps/logs")
    assert refused.status_code == 403 and refused.json()["error"]["code"] == "forbidden" and helper.asked == []


def test_the_page_in_a_browser_changes_app_and_fits_narrow_screens(helper, apps_listed, desk, tmp_path):  # noqa: F811
    server = desk[0]
    sign_in(server, "jordan")
    expect = playwright.expect
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto("http://console.test/apps/logs")
        expect(page.locator("#printed [data-entry]")).to_have_count(5)
        expect(page.locator("#older-left-out")).to_be_visible()
        page.screenshot(path=str(tmp_path / "app-logs.png"), full_page=True)
        page.locator("#search").fill("KeyError")
        expect(page.locator("#detail-raw")).to_contain_text("/api/v1/notes")
        page.locator("#clear-search").click()
        page.locator("#service").select_option("migrate")
        expect(page.locator("#printed [data-entry]")).to_have_count(2)
        page.locator("#app").select_option("tasky")
        expect(page.locator("#printed [data-entry]")).to_have_count(5)
        assert helper.asked[-1]["app"] == "tasky" and "service" not in page.url
        for width in (1440, 1024, 768, 390, 320):
            page.set_viewport_size({"width": width, "height": 1000})
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
        assert not errors
        browser.close()
