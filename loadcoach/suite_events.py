"""The suite's event envelope and a transactional outbox on OWG's own database layer.

Phase 12 of the migration plan (galaxy-standards docs/events.md, EVT-002, -003 and -008). Unwired: no store
migrates the outbox yet; it moves in beside each producer with the phase 8 tables (docs/contracts.md). Use it inside the transaction that makes the change:

    with database.transaction() as connection:
        connection.execute("INSERT INTO responses ...")
        record(connection, envelope("response.created", subject("response", object_id, 1), "s2", owner, {}))

`relay_once` publishes pending rows in order with the event id as the message id (JetStream drops repeats),
and `readiness` turns the oldest unsent row's age into EVT-008's states.
"""

from __future__ import annotations

import json
import re
import time
from collections.abc import Awaitable, Callable, Mapping
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from suite_common import uuid7

SOURCE = "openweightgym"
SPEC = "suite.event/1"
TYPE = re.compile(r"^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$")
SENSITIVITY = ("s0", "s1", "s2", "s3")
# OWG's request levels on the suite's scale (owner's decision 2026-12-22). The suite rates prompts and
# conversations S2 at least (docs/security.md), so Public is s2 too: an s1 label would tell subscribers a
# person's prompt is low-harm.
LEVELS = {"normal": "s2", "sensitive": "s2", "restricted": "s3"}
DATA_LIMIT = 4096  # bytes of JSON: a small summary, never the object itself (EVT-002)
DELAYED_S, STUCK_S = 300.0, 3600.0

Publish = Callable[[str, bytes, str], Awaitable[None]]


def sensitivity_of(level: str) -> str:
    """The suite sensitivity for one of OWG's levels (normal, sensitive, restricted); unknown levels refuse."""
    try:
        return LEVELS[level]
    except KeyError:
        raise ValueError(f"unknown OWG sensitivity level {level!r}") from None


def subject(object_type: str, object_id: UUID, version: int) -> dict[str, Any]:
    """An ObjectRef: which version of which shared object the event is about."""
    if version < 1:
        raise ValueError("an object version starts at 1")
    return {"type": object_type, "id": str(UUID(str(object_id))), "version": version}


def envelope(
    event_type: str,
    ref: Mapping[str, Any],
    sensitivity: str,
    actor_sub: str | None,
    data: Mapping[str, Any] | None = None,
    *,
    now: float | None = None,
) -> dict[str, Any]:
    """Build a `suite.event/1` envelope from OWG, refusing anything the schema or the size rule forbids."""
    if not TYPE.match(event_type) or event_type.split(".", 1)[0] != ref.get("type"):
        raise ValueError("event type must be <object>.<verb> about the subject's own type")
    if sensitivity not in SENSITIVITY:
        raise ValueError("sensitivity must be s0 to s3")
    summary = dict(data or {})
    if len(json.dumps(summary, separators=(",", ":")).encode()) > DATA_LIMIT:
        raise ValueError("event data is a small summary: fetch the object through the API instead")
    moment = datetime.fromtimestamp(time.time() if now is None else now, UTC)
    return {
        "spec": SPEC,
        "id": str(uuid7()),
        "type": event_type,
        "time": moment.isoformat().replace("+00:00", "Z"),
        "source": SOURCE,
        "subject": dict(ref),
        "actor_sub": actor_sub,
        "sensitivity": sensitivity,
        "data": summary,
    }


def subject_for(event: Mapping[str, Any]) -> str:
    """The NATS subject: suite.<source>.<object>.<verb>."""
    obj, verb = str(event["type"]).split(".", 1)
    return f"suite.{event['source']}.{obj}.{verb}"


def record(connection: Any, event: Mapping[str, Any], *, now: float | None = None) -> None:
    """Add the event to the outbox inside the caller's transaction (EVT-003)."""
    connection.execute(
        "INSERT INTO suite_outbox(id, subject, payload, created_at) VALUES (?, ?, ?, ?)",
        (event["id"], subject_for(event), json.dumps(event, separators=(",", ":")), time.time() if now is None else now),
    )


def oldest_unsent_age(connection: Any, *, now: float | None = None) -> float | None:
    """Seconds since the oldest event still waiting was written, or None when none waits."""
    row = connection.execute("SELECT MIN(created_at) FROM suite_outbox WHERE published_at IS NULL").fetchone()
    if not row or row[0] is None:
        return None
    return max(0.0, (time.time() if now is None else now) - float(row[0]))


def readiness(age: float | None) -> tuple[str, str | None]:
    """EVT-008: degraded (events_delayed) after 5 minutes, down (events_stuck) after an hour."""
    if age is None or age <= DELAYED_S:
        return "ok", None
    return ("down", "events_stuck") if age > STUCK_S else ("degraded", "events_delayed")


async def relay_once(connection: Any, publish: Publish, *, batch: int = 100, now: float | None = None) -> int:
    """Publish up to `batch` waiting events in order; stop at the first failure, which is kept for the next pass."""
    rows = connection.execute(
        "SELECT id, subject, payload, attempts FROM suite_outbox WHERE published_at IS NULL ORDER BY created_at, id LIMIT ?",
        (batch,),
    ).fetchall()
    sent = 0
    for identifier, event_subject, payload, attempts in rows:
        try:
            await publish(event_subject, payload.encode(), identifier)
        except Exception as problem:  # noqa: BLE001 - recorded on the row; order is kept by stopping here
            connection.execute(
                "UPDATE suite_outbox SET attempts = ?, last_error = ? WHERE id = ?",
                (attempts + 1, type(problem).__name__, identifier),
            )
            break
        connection.execute(
            "UPDATE suite_outbox SET published_at = ?, last_error = NULL WHERE id = ?",
            (time.time() if now is None else now, identifier),
        )
        sent += 1
    return sent
