"""The suite's event envelope and a transactional outbox on OWG's own database layer.

Phase 12 of the migration plan (galaxy-standards docs/events.md, EVT-002, -003 and -008). The outbox sits in
the store that holds the change (the accounts store: responses, images, video and audio), and each producer
calls `emit` inside the transaction that makes it (docs/contracts.md). The lower-level form:

    with database.transaction() as connection:
        connection.execute("INSERT INTO responses ...")
        record(connection, envelope("response.created", subject("response", object_id, 1), "s2", owner, {}))

`relay_once` publishes pending rows in order with the event id as the message id (JetStream drops repeats),
and `readiness` turns the oldest unsent row's age into EVT-008's states.
"""

from __future__ import annotations

import json
import mimetypes
import os
import re
import time
from collections.abc import Awaitable, Callable, Mapping
from datetime import UTC, datetime
from typing import Any
from pathlib import Path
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
# The suite's own names (templates/app/compose.yaml): the NATS server and the app's credentials file.
URL_VARIABLE, CREDS_VARIABLE = "SUITE_EVENTS_URL", "SUITE_EVENTS_CREDS_FILE"
# What a person keeps, which becomes an asset: images and video (Mirrorwall), takes, sounds and speech
# (Soundroom). Uploads, references, masks and recordings are a person's input, not OWG's product.
OUTPUT_KINDS = {"output": "image", "video": "video", "take": "audio", "sound": "audio", "speech": "audio"}
DEFAULT_MEDIA = {"image": "image/png", "video": "video/webm", "audio": "audio/wav"}


def enabled() -> bool:
    """Events are written once this machine has its NATS address and credentials (ops/nats/new-app.sh).

    Until then nothing is recorded, so an installation without the suite's NATS keeps no outbox rows.
    """
    url, creds = os.environ.get(URL_VARIABLE, ""), os.environ.get(CREDS_VARIABLE, "")
    return bool(url and creds and Path(creds).is_file())


def prepare(database: Any, connection: Any) -> None:
    """Make the outbox in the producer's store (each producer calls this as it opens)."""
    from db import migrate
    from db.schemas import SUITE_OUTBOX

    migrate(database, connection, "suite.outbox", SUITE_OUTBOX)


def emit(connection: Any, event_type: str, suite_id: str | None, actor_sub: str | None, sensitivity: str, data: Mapping[str, Any]) -> None:
    """Record one event about a shared object in the caller's transaction, when events are on.

    A row made before its object had a suite id (none should be) is skipped rather than given a new one.
    """
    if not suite_id or not enabled():
        return
    object_type = event_type.split(".", 1)[0]
    record(connection, envelope(event_type, subject(object_type, UUID(suite_id), 1), sensitivity, actor_sub or None, data))


def asset_summary(owg_id: str, kind: str, filename: str) -> dict[str, str] | None:
    """The `asset.*` data for a kept result, or None for a person's own upload (no event)."""
    family = OUTPUT_KINDS.get(kind)
    if family is None:
        return None
    guessed = mimetypes.guess_type(filename)[0] or ""
    media_type = guessed if guessed.split("/", 1)[0] == family else DEFAULT_MEDIA[family]
    return {"owg_id": owg_id, "kind": family, "media_type": media_type}


def sensitivity_of(level: str) -> str:
    """The suite sensitivity for one of OWG's levels (normal, sensitive, restricted); unknown levels refuse."""
    try:
        return LEVELS[level]
    except KeyError:
        raise ValueError(f"unknown OWG sensitivity level {level!r}") from None


def stored_sensitivity(level: str | None) -> str:
    """The sensitivity of a record already kept: an unrecognised level is labelled as the highest, s3,
    so a deletion is never refused over its label."""
    return LEVELS.get(level or "", "s3")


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


KEEP_SENT_S = 7 * 86400  # sent rows are kept a week, for looking back; JetStream holds the events themselves


def prune(connection: Any, *, now: float | None = None) -> int:
    """Drop rows sent more than a week ago."""
    cursor = connection.execute(
        "DELETE FROM suite_outbox WHERE published_at IS NOT NULL AND published_at < ?",
        ((time.time() if now is None else now) - KEEP_SENT_S,),
    )
    return int(getattr(cursor, "rowcount", 0) or 0)


class JetStream:
    """Publishes to the suite's stream SUITE over TLS with the app's credentials (ops/nats/new-app.sh)."""

    def __init__(self, url: str, creds_file: str, ca_file: str | None) -> None:
        """Connect on the first publish, not here, so a slow NATS never holds up Turnstile's start."""
        self.url, self.creds_file, self.ca_file = url, creds_file, ca_file
        self._nc: Any = None
        self._js: Any = None

    async def publish(self, subject_name: str, payload: bytes, message_id: str) -> None:
        """One event, with its id as JetStream's message id so a repeat is dropped."""
        if self._js is None:
            import ssl

            import nats

            tls = ssl.create_default_context(cafile=self.ca_file) if self.ca_file else None
            self._nc = await nats.connect(self.url, user_credentials=self.creds_file, tls=tls, name="openweightgym-outbox")
            self._js = self._nc.jetstream()
        try:
            await self._js.publish(subject_name, payload, stream="SUITE", headers={"Nats-Msg-Id": message_id})
        except Exception:
            await self.close()  # the next attempt connects again
            raise

    async def close(self) -> None:
        """Let go of the connection."""
        nc, self._nc, self._js = self._nc, None, None
        if nc is not None:
            try:
                await nc.close()
            except Exception:  # noqa: BLE001 - already gone
                pass


def publisher_from_environment() -> JetStream | None:
    """The relay's publisher when this machine has the suite's NATS; None otherwise."""
    if not enabled():
        return None
    return JetStream(os.environ[URL_VARIABLE], os.environ[CREDS_VARIABLE], os.environ.get("SUITE_CA_FILE") or None)


async def relay_forever(connection: Any, publish: Publish, *, interval: float = 1.0, say: Callable[[str], None] = print) -> None:
    """Publish waiting events every `interval`, keeping order; prune sent rows hourly. Runs until cancelled."""
    import asyncio

    pruned = 0.0
    failing = False
    while True:
        try:
            sent = await relay_once(connection, publish)
            if time.monotonic() - pruned > 3600:
                prune(connection)
                pruned = time.monotonic()
            connection.commit()
            if failing and sent:
                say("suite events: publishing again")
            failing = False
        except Exception as problem:  # noqa: BLE001 - the rows stay; readiness reports the delay
            connection.rollback()
            if not failing:
                say(f"suite events: relay failed: {type(problem).__name__}")
            failing = True
        await asyncio.sleep(interval)
