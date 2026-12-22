"""Structured logs in the suite's shape (galaxy-standards docs/logging.md, LOG-001 to LOG-003).

Every program writes one JSON object per line on stdout, which journald keeps (Docker's json-file
driver will keep the same lines after the front moves into Docker). The fields are fixed; anything
else goes under `data`. A redaction filter removes secrets by key name and by value pattern from the
message, the fields and error text, and the one `http.request` line per request carries the route
template, never the raw path or query, so a key in an address is never written.

The redaction rules are the same as `suite_common.redact` in galaxy-standards' backend-common; keep
them equal (tests/test_suite_log.py compares the two when that package is installed). A request made
without a log (`x-loadcoach-log: off`) writes nothing here, as it writes nothing to the event log.
"""

from __future__ import annotations

import json
import logging
import os
import re
import sys
import time
import traceback
from datetime import UTC, datetime
from importlib.metadata import PackageNotFoundError, version as installed_version
from collections.abc import Mapping
from typing import Any

from loadcoach import observability

SECRET_KEYS = re.compile(
    r"(pass(word)?|secret|token|api[_-]?key|authorization|cookie|set-cookie|session|code_verifier|"
    r"^code$|^state$|^nonce$|totp|otp|private[_-]?key|credential|prompt|response_text|completion|body|content)",
    re.IGNORECASE,
)
VALUE_PATTERNS = [
    (re.compile(r"Bearer\s+[A-Za-z0-9._~+/=-]+", re.IGNORECASE), "Bearer [redacted]"),
    (re.compile(r"\b(lc|owgr|owg|sk|pk|ghp|gho|github_pat|xox[bap])_[A-Za-z0-9_-]{8,}"), "[redacted-token]"),
    (re.compile(r"eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"), "[redacted-jwt]"),
    (re.compile(r"AGE-SECRET-KEY-1[0-9A-Z]+"), "[redacted-age-key]"),
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----"), "[redacted-key]"),
    (re.compile(r"(postgres(?:ql)?(?:\+\w+)?://[^:/\s]+:)[^@\s]+@"), r"\1[redacted]@"),
    (re.compile(r"\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b"), r"***@\1"),
]
REDACTED = "[redacted]"
QUIET_PATHS = ("/health", "/health/ready")
_STANDARD = set(logging.LogRecord("", 0, "", 0, "", (), None).__dict__) | {"message", "asctime", "taskName"}


def redact_text(text: str) -> str:
    """Replace tokens, keys, JWTs, connection passwords and e-mail addresses inside free text."""
    for pattern, replacement in VALUE_PATTERNS:
        text = pattern.sub(replacement, text)
    return text


def redact(value: Any, key: str | None = None) -> Any:
    """Redact recursively: a secret-looking key hides its whole value, other strings are scrubbed."""
    if key is not None and SECRET_KEYS.search(key):
        return REDACTED
    if isinstance(value, str):
        return redact_text(value)
    if isinstance(value, dict):
        return {k: redact(v, str(k)) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [redact(v) for v in value]
    return value


def package_version() -> str:
    """The installed openWeightGym version, or 0.0.0 from a bare checkout."""
    try:
        return installed_version("openWeightGym")
    except PackageNotFoundError:
        return "0.0.0"


class Quiet(logging.Filter):
    """Drop every record made while serving a request that asked not to be logged."""

    def filter(self, record: logging.LogRecord) -> bool:
        """Keep the record unless the current request asked for no log."""
        current = observability.CURRENT.get()
        return not (current is not None and current.root.quiet)


class JsonFormatter(logging.Formatter):
    """One JSON object per record with the LOG-002 fields; the message and every value are redacted."""

    def __init__(self, service: str, version: str, env: str) -> None:
        """Fix the `service`, `version` and `env` fields every line carries."""
        super().__init__()
        self.static = {"service": service, "version": version, "env": env}

    def format(self, record: logging.LogRecord) -> str:
        """The record as one JSON line, with the request's ids and user from the current observation."""
        extra = {k: v for k, v in record.__dict__.items() if k not in _STANDARD}
        current = observability.CURRENT.get()
        root = current.root if current is not None else None
        out: dict[str, Any] = {
            "time": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
            "level": record.levelname.lower(),
            **self.static,
            "msg": redact_text(record.getMessage()),
            "event": extra.pop("event", None) or f"log.{record.name}",
            "request_id": extra.pop("request_id", None) or (root.request_id if root else None),
            "trace_id": extra.pop("trace_id", None) or (root.trace_id if root else None),
            "user_sub": extra.pop("user_sub", None) or ((root.owner_id or None) if root else None),
            "route": extra.pop("route", None),
            "method": extra.pop("method", None),
            "status": extra.pop("status", None),
            "duration_ms": extra.pop("duration_ms", None),
        }
        data = extra.pop("data", None) or {}
        data.update(extra)
        if data:
            out["data"] = redact(data)
        if record.exc_info and record.exc_info[1] is not None:
            problem = record.exc_info[1]
            out["error"] = {"type": type(problem).__name__, "message": redact_text(str(problem))}
            if record.levelno >= logging.ERROR:
                out["error"]["stack"] = redact_text("".join(traceback.format_exception(problem)))
        return json.dumps(out, default=str, ensure_ascii=False)


def configure(service: str, level: str | None = None) -> None:
    """Send the root, Uvicorn and httpx loggers to JSON lines on stdout.

    Uvicorn's access log stays off: `request_line` writes one `http.request` line per request, from the
    route template. Call this once, at the start of a service's `serve` command, and pass
    `log_config=None` to Uvicorn so it leaves these handlers alone.
    """
    _SERVICE[0] = service
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter(service, package_version(), os.environ.get("ENV", "production")))
    handler.addFilter(Quiet())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel((level or os.environ.get("LOG_LEVEL", "info")).upper())
    for name in ("uvicorn", "uvicorn.error"):
        logger = logging.getLogger(name)
        logger.handlers[:] = []
        logger.propagate = True
    logging.getLogger("uvicorn.access").disabled = True
    logging.getLogger("httpx").setLevel("WARNING")
    logging.getLogger("httpcore").setLevel("WARNING")


_SERVICE = ["openweightgym"]
_LEVELS = {"debug": logging.DEBUG, "info": logging.INFO, "warning": logging.WARNING, "error": logging.ERROR}


def emit(event: str, msg: str = "", level: str = "info", stderr: bool = False, **data: Any) -> None:
    """Write one suite-shaped JSON line to stdout now, whatever the logging setup (for the lines that were `print`s).

    `event` is the stable dotted name (`voice.latency`), `msg` the human text, `data` the extra fields; all of it is
    redacted like any other line. `stderr=True` keeps a line that used to go to stderr there. Use `logging` for new code: this keeps the journal lines of existing programs, and
    the tests that read stdout, working.
    """
    record = logging.LogRecord(_SERVICE[0], _LEVELS.get(level, logging.INFO), "", 0, msg, (), None)
    record.event = event
    if data:
        record.data = data
    stream = sys.stderr if stderr else sys.stdout
    stream.write(JsonFormatter(_SERVICE[0], package_version(), os.environ.get("ENV", "production")).format(record) + "\n")
    stream.flush()


_request_log = logging.getLogger("suite.http")


def request_line(scope: Mapping[str, Any], status: int, began: float, route: str, quiet: bool = False, caller_id: str = "") -> None:
    """The `http.request` line: at info, and at debug for the health checks. Nothing for a no-log request.

    A caller's own `X-Request-ID` is only correlation (an external id is never trusted as ours, and the
    response carries our own): it is kept as `data.caller_request_id` when it is a plain label.
    """
    if quiet:
        return
    data = {"caller_request_id": caller_id} if caller_id and observability.LABEL.fullmatch(caller_id) else {}
    _request_log.log(
        logging.DEBUG if scope.get("path") in QUIET_PATHS else logging.INFO,
        "%s %s %s",
        scope.get("method", "GET"),
        route,
        status,
        extra={
            "event": "http.request",
            "method": scope.get("method"),
            "status": status,
            "route": route,
            "duration_ms": round((time.monotonic() - began) * 1000, 1),
            **({"data": data} if data else {}),
        },
    )
