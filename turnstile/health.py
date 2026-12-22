"""Turnstile's liveness and readiness in the suite's shape (galaxy-standards docs/health.md).

`GET /health` says the process can serve. `GET /health/ready` adds the accounts store and the
compute nodes as Turnstile last saw them: it never asks a node anything, so it never wakes one.
Neither needs a key, and neither names a machine, an address or a person. The shape and the timing
come from `loadcoach.suite_health`, which every other program uses too.
"""

from __future__ import annotations

from starlette.routing import Route

from loadcoach import suite_health

STANDARDS = suite_health.STANDARDS
READY = "ready"  # turnstile.machines: a node that answered within three polls


def routes(database, report) -> list[Route]:
    """`database()` runs a trivial query on the accounts store; `report()` is the machines' last-seen state."""

    def models() -> dict:
        """Some node accepting work answered its last poll; otherwise compute is taken as asleep."""
        nodes = [one for one in report() if one.get("lifecycle") != "retired" and one.get("accepting_work", True)]
        if not nodes or any(one.get("state") == READY for one in nodes):
            return {"status": "ok"}
        return {"status": "degraded", "detail": "compute_asleep"}

    return suite_health.routes("turnstile", {"database": (database, True), "models": (models, False)})
