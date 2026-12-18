"""Turnstile's liveness and readiness in the suite's shape (galaxy-standards docs/health.md).

`GET /health` says the process can serve. `GET /health/ready` adds the accounts store and the
compute nodes as Turnstile last saw them: it never asks a node anything, so it never wakes one.
Neither needs a key, and neither names a machine, an address or a person.
"""

from __future__ import annotations

import time
from datetime import datetime, timezone
from importlib.metadata import PackageNotFoundError, version as installed_version

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

STANDARDS = "0.1.9"  # the suite-standards release whose health shape this answers in
READY = "ready"  # turnstile.machines: a node that answered within three polls


def _version() -> str:
    """The installed openWeightGym version, or 0.0.0 when run from a bare checkout."""
    try:
        return installed_version("openWeightGym")
    except PackageNotFoundError:
        return "0.0.0"


def _worst(checks: dict, required: set[str]) -> str:
    """Overall status: the worst required check; an optional one can only make it degraded."""
    status = "ok"
    for name, check in checks.items():
        state = check["status"]
        if state == "down" and name in required:
            return "down"
        if state != "ok":
            status = "degraded"
    return status


def routes(database, report) -> list[Route]:
    """`database()` runs a trivial query on the accounts store; `report()` is the machines' last-seen state."""
    started, version = time.monotonic(), _version()

    async def health(request: Request) -> JSONResponse:
        """Liveness: the process can serve. No checks, no key."""
        return JSONResponse({"status": "ok"}, headers={"cache-control": "no-store"})

    def database_check() -> dict:
        """The accounts store answers a trivial query; its error text is never shown."""
        began = time.perf_counter()
        try:
            database()
        except Exception:  # noqa: BLE001 - any failure of the store is "down", without its text
            return {"status": "down", "latency_ms": round((time.perf_counter() - began) * 1000), "detail": "database_unavailable"}
        return {"status": "ok", "latency_ms": round((time.perf_counter() - began) * 1000)}

    def models_check() -> dict:
        """Some node accepting work answered its last poll; otherwise compute is taken as asleep."""
        began = time.perf_counter()
        nodes = [one for one in report() if one.get("lifecycle") != "retired" and one.get("accepting_work", True)]
        took = round((time.perf_counter() - began) * 1000)
        if not nodes or any(one.get("state") == READY for one in nodes):
            return {"status": "ok", "latency_ms": took}
        return {"status": "degraded", "latency_ms": took, "detail": "compute_asleep"}

    async def ready(request: Request) -> JSONResponse:
        """Readiness in the suite shape; 503 only when a required check is down."""
        checks = {"database": database_check(), "models": models_check()}
        status = _worst(checks, required={"database"})
        body = {"status": status, "service": "turnstile", "version": version, "standards": STANDARDS,
                "uptime_s": round(time.monotonic() - started),
                "time": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "checks": checks}
        return JSONResponse(body, status_code=503 if status == "down" else 200, headers={"cache-control": "no-store"})

    return [Route("/health", health), Route("/health/ready", ready)]
