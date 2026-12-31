"""Turnstile's liveness and readiness in the suite's shape (galaxy-standards docs/health.md).

`GET /health` says the process can serve. `GET /health/ready` adds the accounts store and the
compute nodes as Turnstile last saw them: it never asks a node anything, so it never wakes one.
Neither needs a key, and neither names a machine, an address or a person. The shape and the timing
come from `loadcoach.suite_health`, which every other program uses too.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

from starlette.routing import Route

from loadcoach import suite_events, suite_health

STANDARDS = suite_health.STANDARDS
READY = "ready"  # turnstile.machines: a node that answered within three polls


def routes(
    database: Callable[[], object],
    report: Callable[[], list[dict[str, Any]]],
    outbox_age: Callable[[], float | None] | None = None,
    storage_down: Callable[[float], list[str]] | None = None,
) -> list[Route]:
    """`database()` runs a trivial query on the accounts store; `report()` is the machines' last-seen state.

    With `outbox_age()` (seconds the oldest unsent suite event has waited, or None), readiness adds
    `events` (suite EVT-008): `events_delayed` after 5 minutes, `events_stuck` after an hour.
    With `storage_down(patience)` (the model storage folders that cannot be reached), it adds
    `model_storage`, which is `degraded` while the NAS is away: requests need none of its files.
    """

    def models() -> dict[str, Any]:
        """Some node accepting work answered its last poll; otherwise compute is taken as asleep."""
        nodes = [one for one in report() if one.get("lifecycle") != "retired" and one.get("accepting_work", True)]
        if not nodes or any(one.get("state") == READY for one in nodes):
            return {"status": "ok"}
        return {"status": "degraded", "detail": "compute_asleep"}

    def events() -> dict[str, Any]:
        """Whether the suite's events are leaving."""
        status, detail = suite_events.readiness(outbox_age())
        return {"status": status, **({"detail": detail} if detail else {})}

    checks: dict[str, tuple[suite_health.Check, bool]] = {"database": (database, True), "models": (models, False)}
    if outbox_age is not None:
        checks["events"] = (events, False)
    if storage_down is not None:
        ask = storage_down

        async def model_storage() -> dict[str, Any]:
            """Whether the control node's model storage answers; asked off the event loop."""
            if await asyncio.to_thread(ask, 0.5):
                return {"status": "degraded", "detail": "storage_unavailable"}
            return {"status": "ok"}

        checks["model_storage"] = (model_storage, False)
    return suite_health.routes("turnstile", checks)
