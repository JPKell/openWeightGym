"""The Apps tab: the catalogue in Weight Room's settings, readiness read from each app, and the read-only status page."""

import asyncio

import httpx
import pytest

from weightroom import suite_apps
from weightroom.suite_apps import Entry, Watch, catalogue, entry, present, reading, span
from test_weightroom import desk, sign_in  # noqa: F401
from settings_files import write_settings


def test_the_catalogue_reads_each_table_and_reports_the_ones_it_cannot_use():
    entries, problems = catalogue(
        {
            "jot": {
                "title": "Jot",
                "url": "https://jot.jpk.sh",
                "machine": "k-srv",
                "lan_ip": "10.77.10.42",
                "port": 42019,
                "sensitivity": "S2",
            },
            "babel": {"port": 42016},
            "bad port": {"port": 1},
            "worse": {"port": 99999},
            "typo": {"port": 1, "colour": "red"},
            "lan": {"port": 1, "lan_ip": "not-an-ip"},
            "level": {"port": 1, "sensitivity": "S9"},
            "scheme": {"port": 1, "url": "ftp://x"},
            "nothing": {},
        }
    )
    assert [one.key for one in entries] == ["babel", "jot"]
    jot = entries[1]
    assert (jot.title, jot.machine, jot.lan_ip, jot.address, jot.port) == ("Jot", "k-srv", "10.77.10.42", "127.0.0.1", 42019)
    assert jot.check == "http://127.0.0.1:42019/health/ready" and entries[0].title == "babel"
    assert len(problems) == 7 and all(text.startswith("[apps.") for text in problems)
    assert any("unknown setting colour" in text for text in problems) and any("give a port" in text for text in problems)
    assert catalogue([])[1] and catalogue({})[0] == []


def test_a_health_url_stands_in_for_the_port():
    assert entry("jot", {"health_url": "https://jot.suite.internal/health/ready"}).check == "https://jot.suite.internal/health/ready"


def test_a_reading_keeps_only_the_suites_health_fields():
    ready = {
        "status": "degraded",
        "service": "jot",
        "version": "1.4.2",
        "standards": "0.1.9",
        "uptime_s": 86400,
        "time": "x",
        "checks": {
            "database": {"status": "ok", "latency_ms": 3},
            "models": {"status": "degraded", "latency_ms": 5, "detail": "compute_asleep"},
        },
        "secret": "never shown",
    }
    seen = reading(httpx.Response(200, json=ready), 0.0123)
    assert seen["state"] == "degraded" and seen["version"] == "1.4.2" and seen["uptime_s"] == 86400 and seen["took_ms"] == 12
    assert seen["detail"] == "models compute_asleep" and "secret" not in seen and seen["checks"]["database"]["latency_ms"] == 3
    assert reading(httpx.Response(200, text="<html>"), 0)["state"] == "down"
    assert reading(httpx.Response(404, json={"status": "weird"}), 0)["detail"].startswith("HTTP 404")
    assert reading(None, 2)["state"] == "unreachable"


def test_span_names_two_units():
    assert [span(value) for value in (None, 5, 65, 3700, 90000)] == ["\u2014", "5 s", "1 min 5 s", "1 h 1 min", "1 d 1 h"]


def watched(handler, clock):
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return Watch(client, clock=lambda: clock[0], wall=lambda: 1000 + clock[0])


def test_each_app_is_asked_for_readiness_without_waking_anything_and_not_again_for_a_few_seconds():
    asked, clock = [], [0.0]

    def handler(request):
        asked.append((str(request.url), request.headers.get("x-turnstile-no-wake")))
        if request.url.port == 2:
            raise httpx.ConnectError("refused")
        return httpx.Response(200, json={"status": "ok"})

    one, two = Entry("a", "A", port=1), Entry("b", "B", port=2)
    watch = watched(handler, clock)
    first = asyncio.run(watch.look([one, two]))
    assert first["a"]["state"] == "ok" and first["b"]["state"] == "unreachable"
    assert sorted(asked) == [("http://127.0.0.1:1/health/ready", "1"), ("http://127.0.0.1:2/health/ready", "1")]
    asyncio.run(watch.look([one, two]))
    assert len(asked) == 2  # reused
    clock[0] = 6
    asyncio.run(watch.look([one, two]))
    assert len(asked) == 4
    assert watch.last["a"]["since"] == 1000 and watch.last["b"]["since"] == 1000  # still the same states, so still "since" the first look


def test_since_moves_when_the_state_changes():
    state, clock = ["ok"], [0.0]
    watch = watched(lambda request: httpx.Response(200, json={"status": state[0]}), clock)
    entries = [Entry("a", "A", port=1)]
    asyncio.run(watch.look(entries))
    state[0], clock[0] = "degraded", 10
    seen = asyncio.run(watch.look(entries))
    assert seen["a"]["state"] == "degraded" and seen["a"]["since"] == 1010


def test_present_counts_states_and_shows_an_unasked_app_as_not_answering():
    entries = [Entry("a", "A", port=1), Entry("b", "B", port=2)]
    shown = present(entries, {"a": {"state": "ok", "uptime_s": 7200, "since": 100.0}}, now=400.0)
    assert shown["counts"] == {"ok": 1, "degraded": 0, "down": 0, "unreachable": 1} and shown["total"] == 2
    assert shown["rows"][0]["up_for"] == "2 h" and shown["rows"][0]["state_for"] == "5 min"
    assert shown["rows"][1]["state"] == "unreachable" and shown["rows"][1]["detail"] == "not asked yet"


@pytest.fixture
def apps_listed(monkeypatch):
    """Two apps in the catalogue, answering from memory, set up before Weight Room is built."""
    monkeypatch.setattr(
        suite_apps,
        "catalogue",
        lambda told: (
            [
                Entry("jot", "Jot", url="https://jot.jpk.sh", machine="k-srv", lan_ip="10.77.10.42", port=42019, sensitivity="S2"),
                Entry("tasky", "Tasky", port=42020),
            ],
            ["[apps.broken]: give a port, or a health_url"],
        ),
    )

    async def one(self, entry):
        return reading(
            httpx.Response(200, json={"status": "ok", "version": "1.4.2", "standards": "0.1.9", "uptime_s": 3700})
            if entry.key == "jot"
            else None,
            0.004,
        )

    monkeypatch.setattr(suite_apps.Watch, "one", one)


def test_the_apps_api_lists_each_app_read_only(apps_listed, desk):  # noqa: F811
    browser = desk[0]
    sign_in(browser, "jordan")
    page = browser.get("/apps")
    assert page.status_code in (200, 503) and 'id="apps-status"' not in page.text  # the React console draws it (503 until it is built)
    listed = browser.get("/api/v1/apps")
    assert listed.status_code == 200
    body = listed.json()
    jot, tasky = body["rows"]
    assert jot["entry"]["title"] == "Jot" and jot["state"] == "ok" and jot["version"] == "1.4.2" and jot["standards"] == "0.1.9"
    assert jot["entry"]["lan_ip"] == "10.77.10.42" and jot["entry"]["machine"] == "k-srv" and jot["entry"]["port"] == 42019
    assert jot["entry"]["sensitivity"] == "S2" and jot["up_for"] == "1 h 1 min" and jot["took_ms"] == 4
    assert "health_url" not in jot["entry"]
    assert (
        tasky["state"] == "unreachable" and body["counts"] == {"ok": 1, "degraded": 0, "down": 0, "unreachable": 1} and body["total"] == 2
    )
    assert body["problems"] == ["[apps.broken]: give a port, or a health_url"]
    assert browser.post("/api/v1/apps").status_code == 405  # nothing to change: read-only


def test_the_apps_tab_is_before_settings_with_a_status_link_and_only_for_managers(apps_listed, desk):  # noqa: F811
    browser = desk[0]
    sign_in(browser, "jordan")
    tabs = lambda: [category["href"] for category in browser.get("/api/v1/shell?path=/status").json()["categories"]]  # noqa: E731
    assert "/apps" in tabs() and tabs().index("/apps") < tabs().index("/settings")
    sign_in(browser, "pat")
    assert browser.get("/apps").status_code == 403
    refused = browser.get("/api/v1/apps")
    assert refused.status_code == 403 and refused.json()["error"]["code"] == "forbidden"
    assert "/apps" not in tabs()


def test_an_empty_catalogue_lists_nothing(desk):  # noqa: F811
    browser = desk[0]
    sign_in(browser, "jordan")
    body = browser.get("/api/v1/apps").json()
    assert body["rows"] == [] and body["total"] == 0


def test_the_settings_file_keeps_apps_out_of_weightroom_s_own_settings(tmp_path):
    from weightroom.app import load_settings

    (tmp_path / "weightroom.key").write_text("k")
    write_settings(
        tmp_path / "weightroom.toml", 'compute = "http://c:1"\nkey_file = "weightroom.key"\n[apps.jot]\nport = 42019\ntitle = "Jot"\n'
    )
    settings = load_settings(tmp_path / "weightroom.toml")
    assert settings.apps == {"jot": {"port": 42019, "title": "Jot"}}
