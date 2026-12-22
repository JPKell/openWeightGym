"""`GET /health` and `GET /health/ready` in the suite's shape (galaxy-standards docs/health.md).

Every program answers the same way, so Weight Room reads them with the same code. Liveness says the
process can serve: no key, no checks. Readiness runs each check (an awaited one with a one second limit, all at once),
and returns the worst of the required ones (an optional check can only make it `degraded`). A check
never wakes compute and never shows an error's text, a host name or a person (HEALTH-003, HEALTH-004).
"""

from __future__ import annotations

import asyncio
import inspect
import time
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from loadcoach.suite_log import package_version

STANDARDS = "0.1.9"  # the suite-standards release whose health shape this answers in
LIMIT = 1.0  # seconds a single check may take before it is "down"
NO_STORE = {"cache-control": "no-store"}

Check = Callable[[], Any]


def worst(checks: dict[str, dict[str, Any]], required: set[str]) -> str:
    """Overall status: the worst required check; an optional one can only make it degraded."""
    status = "ok"
    for name, check in checks.items():
        state = check["status"]
        if state == "down" and name in required:
            return "down"
        if state != "ok":
            status = "degraded"
    return status


async def run_check(function: Check, failure: str) -> dict[str, Any]:
    """One check, timed. It returns {"status", "detail"?} or None for ok; any failure or timeout is `down`
    with `failure` as the only detail, so no error text, address or name leaves the process."""
    began = time.perf_counter()
    try:
        # A plain function runs here, on the event loop's thread: the stores' SQLite connections belong
        # to it. Checks are one trivial query, never anything that waits on a network.
        result = function()
        if inspect.isawaitable(result):
            result = await asyncio.wait_for(result, LIMIT)
    except Exception:  # noqa: BLE001 - any failure, including a timeout, is "down" without its text
        return {"status": "down", "latency_ms": round((time.perf_counter() - began) * 1000), "detail": failure}
    result = dict(result) if isinstance(result, dict) else {}  # anything else (a row, None) means ok
    result.setdefault("status", "ok")
    result["latency_ms"] = round((time.perf_counter() - began) * 1000)
    return result


def routes(service: str, checks: dict[str, tuple[Check, bool]] | None = None, version: str | None = None) -> list[Route]:
    """The two health routes for `service`. `checks` maps a name to (function, required).

    A function returns None (ok) or a dict such as {"status": "degraded", "detail": "compute_asleep"}.
    A function that raises, or is slower than a second, makes its check `down` with the detail
    `<name>_unavailable`.
    """
    checks = checks or {}
    started, shown = time.monotonic(), version or package_version()

    async def health(request: Request) -> JSONResponse:
        """Liveness: the process can serve. No checks, no key."""
        return JSONResponse({"status": "ok"}, headers=NO_STORE)

    async def ready(request: Request) -> JSONResponse:
        """Readiness in the suite shape; 503 only when a required check is down."""
        names = list(checks)
        results = await asyncio.gather(*(run_check(checks[name][0], f"{name}_unavailable") for name in names))
        done = dict(zip(names, results))
        status = worst(done, {name for name in names if checks[name][1]})
        body = {
            "status": status,
            "service": service,
            "version": shown,
            "standards": STANDARDS,
            "uptime_s": round(time.monotonic() - started),
            "time": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "checks": done,
        }
        return JSONResponse(body, status_code=503 if status == "down" else 200, headers=NO_STORE)

    return [Route("/health", health), Route("/health/ready", ready)]
