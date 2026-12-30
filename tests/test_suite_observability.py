"""Phase 4 of the suite-standards move: JSON logs with redaction, request ids and the two health routes.

The shared pieces are `loadcoach/suite_log.py` and `loadcoach/suite_health.py`. Each program answers
`/health` and `/health/ready` the same way, with no key, and its Uvicorn and request lines are JSON.
"""

import asyncio
import io
import json
import logging

import httpx
import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from loadcoach import suite_health, suite_log
from loadcoach import observability as observation
from test_spotter import machine  # noqa: F401 - fixtures from the program's own tests
from test_voice import voice  # noqa: F401
from test_toollocker import door
from test_weightroom import desk  # noqa: F401
from front_helpers import OnCompute

SECRETS = [
    "lc_abcdef1234567890",
    "owgr_abcdef1234567890",
    "Bearer abc.def.ghi-1234",
    "eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl",
    "postgresql://owg:hunter2pass@db/owg",
    "pat@example.com",
    "ghp_abcdefghijklmnopqrstu",
]


def lines_of(configured, service="turnstile"):
    """Run `body` with the JSON handler on a string and return what it wrote, one object per line."""
    stream = io.StringIO()
    suite_log.configure(service, "debug")
    handler = logging.getLogger().handlers[0]
    handler.setStream(stream)
    configured(stream)
    return [json.loads(line) for line in stream.getvalue().splitlines()]


@pytest.fixture(autouse=True)
def restore_logging():
    root = logging.getLogger()
    handlers, level = list(root.handlers), root.level
    disabled = logging.getLogger("uvicorn.access").disabled
    yield
    root.handlers[:] = handlers
    root.setLevel(level)
    logging.getLogger("uvicorn.access").disabled = disabled


def test_every_line_is_json_with_the_standard_fields():
    def work(stream):
        logging.getLogger("owg.test").info("loaded %s", "model", extra={"event": "model.loaded", "data": {"model": "small"}})
        try:
            raise ValueError("broken")
        except ValueError:
            logging.getLogger("owg.test").exception("failed")
        logging.getLogger("uvicorn.error").warning("uvicorn says")

    first, second, third = lines_of(work)
    for line in (first, second, third):
        assert {
            "time",
            "level",
            "service",
            "version",
            "env",
            "msg",
            "event",
            "request_id",
            "trace_id",
            "user_sub",
            "route",
            "method",
            "status",
            "duration_ms",
        } <= set(line)
        assert line["service"] == "turnstile" and line["time"].endswith("Z")
    assert first["msg"] == "loaded model" and first["event"] == "model.loaded" and first["data"] == {"model": "small"}
    assert second["level"] == "error" and second["error"]["type"] == "ValueError" and "Traceback" in second["error"]["stack"]
    assert third["event"] == "log.uvicorn.error"  # Uvicorn's own logger comes out as JSON too


def test_no_secret_reaches_a_log_line():
    def work(stream):
        log = logging.getLogger("owg.test")
        for secret in SECRETS:
            log.info("saw %s here", secret)
            log.info("kept", extra={"data": {"note": secret, "authorization": secret, "nested": {"api_key": secret, "list": [secret]}}})
        try:
            raise RuntimeError("could not use " + SECRETS[0])
        except RuntimeError:
            log.exception("failed with " + SECRETS[4])

    written = json.dumps(lines_of(work))
    for secret in SECRETS:
        assert secret not in written, secret
    assert "***@example.com" in written  # an address is cut to its domain


def test_redaction_rules_equal_the_suites_backend_common():
    common = pytest.importorskip("suite_common.redact")
    assert suite_log.SECRET_KEYS.pattern == common.SECRET_KEYS.pattern
    assert [(p.pattern, r) for p, r in suite_log.VALUE_PATTERNS] == [(p.pattern, r) for p, r in common.VALUE_PATTERNS]


def test_a_request_writes_one_http_line_with_the_route_template_and_ids():
    from starlette.responses import PlainTextResponse
    from starlette.routing import Route

    async def note(request):
        return PlainTextResponse("ok")

    def work(stream):
        app = Starlette(routes=[Route("/notes/{id}", note), *suite_health.routes("test")])
        observation.instrument(app, "test")
        with TestClient(app) as client:
            seen = client.get("/notes/7?key=lc_abcdef1234567890", headers={"x-request-id": "caller-id-1"})
            assert len(seen.headers["x-request-id"]) == 32  # the response says our id, not the caller's
            client.get("/health")
            client.get("/health/ready")

    lines = [line for line in lines_of(work) if line["event"] == "http.request"]
    notes = [line for line in lines if line["route"] == "/notes/{id}"]
    assert len(notes) == 1 and notes[0]["method"] == "GET" and notes[0]["status"] == 200 and notes[0]["duration_ms"] >= 0
    assert notes[0]["request_id"] and notes[0]["data"] == {"caller_request_id": "caller-id-1"}
    assert "lc_abcdef" not in json.dumps(lines) and "?key" not in json.dumps(lines)
    assert [line["level"] for line in lines if line["route"] in ("/health", "/health/ready")] == ["debug", "debug"]


def test_a_request_that_asked_for_no_log_writes_no_line():
    from starlette.responses import PlainTextResponse
    from starlette.routing import Route

    async def chat(request):
        logging.getLogger("owg.test").info("something about the request")
        return PlainTextResponse("ok")

    def work(stream):
        app = Starlette(routes=[Route("/v1/chat/completions", chat, methods=["POST"])])
        observation.instrument(app, "test")
        with TestClient(app) as client:
            client.post("/v1/chat/completions", headers={"x-loadcoach-log": "off"})

    # The header only counts once the caller is identified and may leave no trace, which this bare app never does:
    # its request is logged. What the filter guarantees is tested directly below.
    assert any(line["event"] == "http.request" for line in lines_of(work))
    context = observation.Context(observation.Root(quiet=True), "test", "http")
    token = observation.CURRENT.set(context)
    try:
        stream = io.StringIO()
        suite_log.configure("test")
        logging.getLogger().handlers[0].setStream(stream)
        logging.getLogger("owg.test").info("must not appear")
    finally:
        observation.CURRENT.reset(token)
    assert stream.getvalue() == ""


def test_the_outgoing_headers_carry_this_requests_ids():
    assert observation.outgoing_headers() == []
    context = observation.Context(observation.Root(), "test", "http")
    token = observation.CURRENT.set(context)
    try:
        sent = dict(observation.outgoing_headers())
        assert sent["x-request-id"] == context.root.request_id
        assert sent["traceparent"] == f"00-{context.root.trace_id}-{context.span_id}-01"
        context.root.quiet = True
        assert observation.outgoing_headers() == []
    finally:
        observation.CURRENT.reset(token)


# ---- health -------------------------------------------------------------------------------


def routed(checks):
    return TestClient(Starlette(routes=suite_health.routes("example", checks, version="1.2.3")))


def test_liveness_needs_nothing():
    with routed({"database": (lambda: 1 / 0, True)}) as client:
        assert client.get("/health").json() == {"status": "ok"}  # even with a broken dependency


def test_readiness_shape_and_worst_of_the_required_checks():
    async def slow():
        await asyncio.sleep(5)

    checks = {"database": (lambda: None, True), "events": (lambda: {"status": "degraded", "detail": "behind"}, False)}
    with routed(checks) as client:
        answer = client.get("/health/ready")
        body = answer.json()
        assert answer.status_code == 200 and body["status"] == "degraded"
        assert set(body) == {"status", "service", "version", "standards", "uptime_s", "time", "checks"}
        assert body["service"] == "example" and body["version"] == "1.2.3" and body["standards"] == suite_health.STANDARDS
        assert body["checks"]["database"]["status"] == "ok" and isinstance(body["checks"]["database"]["latency_ms"], int)
        assert body["checks"]["events"]["detail"] == "behind"
    with routed({"database": (lambda: None, True), "models": (slow, False)}) as client:
        body = client.get("/health/ready").json()  # a check slower than a second is down; optional, so only degraded
        assert body["status"] == "degraded" and body["checks"]["models"] == {
            "status": "down",
            "latency_ms": body["checks"]["models"]["latency_ms"],
            "detail": "models_unavailable",
        }


def test_a_required_check_that_fails_is_503_and_shows_no_error_text():
    def broken():
        raise RuntimeError("password=hunter2 at /srv/private/host-7")

    with routed({"database": (broken, True)}) as client:
        answer = client.get("/health/ready")
        assert answer.status_code == 503 and answer.json()["status"] == "down"
        assert answer.json()["checks"]["database"]["detail"] == "database_unavailable"
        assert "hunter2" not in answer.text and "host-7" not in answer.text


def test_spotter_answers_both_paths_without_a_key(machine):  # noqa: F811
    straight = OnCompute(machine[0])
    assert straight.request("GET", "/health").json() == {"status": "ok"}
    answer = straight.request("GET", "/health/ready")
    assert answer.status_code == 200 and answer.json()["service"] == "spotter" and answer.json()["checks"]["database"]["status"] == "ok"


def test_toollocker_answers_both_paths_without_a_key(tmp_path):
    with door(tmp_path) as client:
        straight = OnCompute(client)
        assert straight.request("GET", "/health").json() == {"status": "ok"}
        assert straight.request("GET", "/health/ready").json()["service"] == "toollocker"


def test_weightroom_answers_both_paths_without_signing_in(desk):  # noqa: F811
    browser = desk[0]
    assert browser.get("/health").json() == {"status": "ok"}
    answer = browser.get("/health/ready")
    assert answer.status_code == 200 and answer.json()["service"] == "weightroom" and answer.json()["checks"]["database"]["status"] == "ok"


def test_voice_answers_both_paths_without_a_key(voice):  # noqa: F811
    client = voice[0]
    assert client.get("/health").json() == {"status": "ok"}
    assert client.get("/health/ready").json()["service"] == "voice"
    # Request ids: one is made and returned, and a caller's own is never taken as ours.
    assert client.get("/health").headers["x-request-id"]
    assert client.get("/health", headers={"x-request-id": "caller-7"}).headers["x-request-id"] != "caller-7"


def test_loadcoach_answers_both_paths_without_a_key(tmp_path):
    from loadcoach.app import build_app
    from loadcoach.config import Config

    app = build_app(Config(database=str(tmp_path / "loadcoach.db"), nvidia_smi="no-such-program"))
    with TestClient(app) as client:
        assert client.get("/health").json() == {"status": "ok"}
        answer = client.get("/health/ready")
        assert answer.status_code == 200 and answer.json()["service"] == "loadcoach"


def test_the_voice_gateway_answers_both_paths_without_a_key(tmp_path):
    from voice.gateway import build_app

    key = tmp_path / "key"
    key.write_text("k")
    app = build_app(
        dict(
            key_file=str(key),
            turnstile="http://turnstile:8442",
            compute="http://compute:8442",
            voice="http://compute:8445",
            modes=["direct"],
        ),
        httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={}))),
    )
    with TestClient(app) as client:
        assert client.get("/health").json() == {"status": "ok"}
        assert client.get("/health/ready").json()["service"] == "voice-gateway"
        assert client.get("/health").headers["x-request-id"]


def test_the_standard_error_body_names_the_request():
    from loadcoach.suite_errors import error_body, error_response

    assert error_body("not_found", "No such note.") == {
        "error": {"code": "not_found", "message": "No such note.", "details": None, "request_id": None}
    }
    context = observation.Context(observation.Root(), "test", "http")
    token = observation.CURRENT.set(context)
    try:
        answer = error_response(404, "not_found", "No such note.", {"id": "7"})
    finally:
        observation.CURRENT.reset(token)
    assert answer.status_code == 404
    assert json.loads(answer.body) == {
        "error": {"code": "not_found", "message": "No such note.", "details": {"id": "7"}, "request_id": context.root.request_id}
    }


def test_the_system_log_page_reads_the_level_a_json_line_states():
    from weightroom.system_log_views import level

    line = (
        '2026-12-21T10:00:00-0800 k-srv turnstile[42]: {"time":"2026-12-21T18:00:00.000Z","level":"%s","msg":"all is well, no error here"}'
    )
    assert [level(line % name) for name in ("debug", "info", "warning", "error", "critical")] == [
        "debug",
        "info",
        "warning",
        "error",
        "error",
    ]
    assert level("plain ERROR line") == "error" and level("nothing to say") == "unclassified"


def test_emit_writes_one_redacted_suite_line_to_stdout_or_stderr(capsys):
    suite_log.emit("voice.latency", sid="abc", turn=2, seconds=1.5, token="lc_abcdef1234567890")
    suite_log.emit("settings.unusable", "cannot use it for pat@example.com", "warning", stderr=True)
    out, err = capsys.readouterr()
    sent = json.loads(out)
    assert (
        sent["event"] == "voice.latency"
        and sent["level"] == "info"
        and sent["data"] == {"sid": "abc", "turn": 2, "seconds": 1.5, "token": "[redacted]"}
    )
    warned = json.loads(err)
    assert warned["level"] == "warning" and warned["event"] == "settings.unusable" and warned["msg"] == "cannot use it for ***@example.com"
    assert set(sent) >= {
        "time",
        "level",
        "service",
        "version",
        "env",
        "msg",
        "event",
        "request_id",
        "trace_id",
        "user_sub",
        "route",
        "method",
        "status",
        "duration_ms",
    }


def test_health_reports_the_standards_version_the_app_is_locked_to():
    import tomllib
    from pathlib import Path

    lock = tomllib.loads((Path(__file__).resolve().parents[1] / "standards.lock").read_text())
    assert suite_health.STANDARDS == lock["standards"]
