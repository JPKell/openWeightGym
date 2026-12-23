"""The event envelope and outbox (migration plan phase 12), checked against the suite's own schemas."""

import asyncio
import json
from pathlib import Path
from uuid import UUID

import pytest
from jsonschema import Draft202012Validator
from referencing import Registry, Resource

from db import migrate
from db.database import Database
from db.schemas import STREAMS, SUITE_OUTBOX
from loadcoach import suite_events

SCHEMAS = Path(__file__).parent / "contracts/schemas"
OBJECT = UUID("0193b7e0-0000-7000-8000-000000000001")


def validator(name: str) -> Draft202012Validator:
    """A validator for one suite schema, resolving its references to the copied files."""
    resources = []
    for path in SCHEMAS.rglob("*.json"):
        document = json.loads(path.read_text())
        resources.append((document["$id"], Resource.from_contents(document)))
    schema = json.loads((SCHEMAS / name).read_text())
    return Draft202012Validator(schema, registry=Registry().with_resources(resources), format_checker=Draft202012Validator.FORMAT_CHECKER)


def outbox(tmp_path):
    """A scratch store with the outbox stream migrated."""
    database = Database.sqlite(tmp_path / "events.db", "events")
    connection = database.connect()
    migrate(database, connection, "suite.outbox", SUITE_OUTBOX)
    return connection


@pytest.mark.parametrize(
    "event_type,object_type",
    [("asset.created", "asset"), ("asset.deleted", "asset"), ("response.created", "response"), ("response.deleted", "response")],
)
def test_every_event_owg_will_send_matches_the_suite_envelope(event_type, object_type):
    """EVT-006: the contract's four events validate against event.v1.json."""
    event = suite_events.envelope(
        event_type, suite_events.subject(object_type, OBJECT, 1), "s2", "user-sub", {"kind": "image"}, now=1797975550.25
    )
    errors = sorted(validator("event.v1.json").iter_errors(event), key=str)
    assert not errors, [error.message for error in errors]
    assert event["time"] == "2026-12-22T21:39:10.250000Z" and UUID(event["id"]).version == 7
    assert suite_events.subject_for(event) == f"suite.openweightgym.{event_type}"


def test_envelopes_refuse_what_the_standard_forbids():
    """A wrong type, sensitivity or version, or a large payload, never reaches the outbox."""
    ref = suite_events.subject("asset", OBJECT, 1)
    for bad in (("asset", ref, "s2"), ("response.created", ref, "s2"), ("asset.created", ref, "s4")):
        with pytest.raises(ValueError):
            suite_events.envelope(*bad, None)
    with pytest.raises(ValueError, match="small summary"):
        suite_events.envelope("asset.created", ref, "s1", None, {"text": "x" * 5000})
    with pytest.raises(ValueError):
        suite_events.subject("asset", OBJECT, 0)


def test_outbox_relays_in_order_and_keeps_a_failure_for_the_next_pass(tmp_path):
    """EVT-003: rows leave in write order with their id as message id; a failed publish stops the pass."""
    connection = outbox(tmp_path)
    events = [suite_events.envelope("asset.created", suite_events.subject("asset", OBJECT, n), "s1", None) for n in (1, 2, 3)]
    for offset, event in enumerate(events):
        suite_events.record(connection, event, now=100.0 + offset)
    sent, fail = [], {"on": events[1]["id"]}

    async def publish(subject, payload, message_id):
        if message_id == fail["on"]:
            raise ConnectionError
        sent.append((subject, json.loads(payload)["subject"]["version"], message_id))

    assert asyncio.run(suite_events.relay_once(connection, publish, now=200.0)) == 1
    assert sent == [("suite.openweightgym.asset.created", 1, events[0]["id"])]
    assert connection.execute("SELECT attempts, last_error FROM suite_outbox WHERE id = ?", (events[1]["id"],)).fetchone() == (
        1,
        "ConnectionError",
    )
    assert suite_events.oldest_unsent_age(connection, now=500.0) == 399.0
    fail["on"] = None
    assert asyncio.run(suite_events.relay_once(connection, publish, now=600.0)) == 2
    assert [version for _, version, _ in sent] == [1, 2, 3]
    assert suite_events.oldest_unsent_age(connection) is None


def test_readiness_follows_evt_008():
    """Degraded after five minutes waiting, down after an hour."""
    assert suite_events.readiness(None) == ("ok", None)
    assert suite_events.readiness(300) == ("ok", None)
    assert suite_events.readiness(301) == ("degraded", "events_delayed")
    assert suite_events.readiness(3601) == ("down", "events_stuck")


def test_outbox_stream_is_registered_for_backups_and_transfers():
    """Once a store migrates it, exports and verified transfers already know the stream."""
    assert STREAMS["suite.outbox"] is SUITE_OUTBOX


def test_owned_asset_shape_is_the_suites():
    """The asset schema OWG will publish against still has the fields docs/contracts.md maps."""
    schema = json.loads((SCHEMAS / "objects/asset.v1.json").read_text())
    assert set(schema["required"]) == {"type", "kind", "media_type", "sha256", "size_bytes"}
    assert set(schema["properties"]["kind"]["enum"]) >= {"image", "audio", "video"}


def test_a_stored_response_validates_against_the_suites_response_schema():
    """The record OWG will publish for a stored response (suite-schemas 0.1.2): the suite id beside resp_…."""
    record = {
        "id": str(OBJECT),
        "type": "response",
        "version": 1,
        "created_at": "2026-12-22T22:00:00Z",
        "updated_at": "2026-12-22T22:00:00Z",
        "owner_app": "openweightgym",
        "owner_sub": "u_1",
        "origin": {"kind": "user"},
        "sensitivity": suite_events.sensitivity_of("normal"),
        "owg_id": "resp_" + "0" * 32,
        "model": "qwen4-35b-a3b-q4",
        "status": "completed",
        "url": "/v1/responses/resp_" + "0" * 32,
    }
    validator("objects/response.v1.json").validate(record)
    with pytest.raises(Exception):
        validator("objects/response.v1.json").validate({**record, "owg_id": "image_" + "0" * 32})


def test_owg_levels_map_onto_the_suites_sensitivity():
    """Prompts and conversations are S2 at least under the suite's definitions (owner's decision 2026-12-22)."""
    assert [suite_events.sensitivity_of(level) for level in ("normal", "sensitive", "restricted")] == ["s2", "s2", "s3"]
    with pytest.raises(ValueError):
        suite_events.sensitivity_of("public")
