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


# ---- The producers (phase 12 wiring) ----


@pytest.fixture
def events_on(tmp_path, monkeypatch):
    """This machine has the suite's NATS: an address and a credentials file."""
    creds = tmp_path / "nats_creds"
    creds.write_text("fixture credentials")
    monkeypatch.setenv(suite_events.URL_VARIABLE, "tls://nats.suite.internal:4222")
    monkeypatch.setenv(suite_events.CREDS_VARIABLE, str(creds))


def sent(connection) -> list[dict]:
    """The outbox's events, oldest first."""
    rows = connection.execute("SELECT payload FROM suite_outbox ORDER BY created_at, id").fetchall()
    return [json.loads(payload) for (payload,) in rows]


def valid(event: dict) -> dict:
    """Assert the event matches the suite's envelope; give it back."""
    errors = sorted(validator("event.v1.json").iter_errors(event), key=str)
    assert not errors, [error.message for error in errors]
    return event


def accounts(tmp_path):
    """An accounts store with one member and the response store on it."""
    from loadcoach.groups import read_group
    from loadcoach.users import Users
    from weightroom.response_store import Responses

    database = Database.sqlite(tmp_path / "accounts.db", "accounts")
    users = Users(database, {"members": read_group("members", {"can": ["load"]})})
    users.add("owner", "members")
    return users, Responses(database)


def save_response(responses, user, level="normal"):
    from turnstile.responses import response_body

    request = {"model": "m", "input": [{"id": "msg", "type": "message", "role": "user", "content": "Hi"}]}
    body = response_body({"choices": [{"message": {"content": "Hello"}, "finish_reason": "stop"}]}, request)
    responses.save(user, request, body, level, 7)
    return body["id"]


def test_responses_tell_the_suite_when_kept_and_deleted(tmp_path, events_on):
    users, responses = accounts(tmp_path)
    owner = users.by_name("owner")
    kept = save_response(responses, owner)
    suite_id = responses.db.execute("SELECT suite_id FROM responses WHERE id=?", (kept,)).fetchone()[0]
    assert UUID(suite_id).version == 7
    created = valid(sent(responses.db)[0])
    assert created["type"] == "response.created" and created["subject"] == {"type": "response", "id": suite_id, "version": 1}
    assert created["sensitivity"] == "s2" and created["actor_sub"] == owner.identity
    assert created["data"] == {"owg_id": kept, "model": "m", "status": "completed"}
    assert "Hello" not in json.dumps(created)  # the record, never the answer
    responses.remove(owner, kept)
    deleted = valid(sent(responses.db)[1])
    assert deleted["type"] == "response.deleted" and deleted["subject"]["id"] == suite_id and deleted["data"] == {"owg_id": kept}
    assert deleted["actor_sub"] == owner.identity
    secret = save_response(responses, owner, "restricted")
    assert sent(responses.db)[-1]["sensitivity"] == "s3"
    responses.forget(owner.identity)  # the account is deleted
    last = valid(sent(responses.db)[-1])
    assert last["data"] == {"owg_id": secret} and last["sensitivity"] == "s3" and last["actor_sub"] is None


def test_retention_deletions_have_no_actor(tmp_path, events_on):
    users, responses = accounts(tmp_path)
    kept = save_response(responses, users.by_name("owner"))
    responses.db.execute("UPDATE responses SET created = created - 400 * 86400")
    responses.db.commit()
    responses.keep_days = lambda: 30
    responses.prune()
    last = valid(sent(responses.db)[-1])
    assert last["type"] == "response.deleted" and last["actor_sub"] is None and last["data"] == {"owg_id": kept}


def test_nothing_is_written_before_the_suite_s_nats_is_set_up(tmp_path, monkeypatch):
    monkeypatch.delenv(suite_events.URL_VARIABLE, raising=False)
    users, responses = accounts(tmp_path)
    save_response(responses, users.by_name("owner"))
    assert sent(responses.db) == []
    monkeypatch.setenv(suite_events.URL_VARIABLE, "tls://nats.suite.internal:4222")
    monkeypatch.setenv(suite_events.CREDS_VARIABLE, str(tmp_path / "missing"))
    assert not suite_events.enabled()  # an address without its credentials file is not enough


def png() -> bytes:
    import io

    from PIL import Image

    output = io.BytesIO()
    Image.new("RGB", (32, 24), "blue").save(output, format="PNG")
    return output.getvalue()


def test_images_kept_for_a_person_are_assets_and_uploads_are_not(tmp_path, events_on):
    from loadcoach.batches import Batches
    from mirrorwall.store import Store

    batches = Batches(str(tmp_path / "accounts.db"))
    store = Store(batches.db, tmp_path / "data")
    store.save("owner-id", png(), kind="reference")
    assert sent(store.db) == []
    made = store.save("owner-id", png(), kind="output", filename="lighthouse.png")
    created = valid(sent(store.db)[0])
    assert created["type"] == "asset.created" and created["sensitivity"] == "s2" and created["actor_sub"] == "owner-id"
    assert created["data"] == {"owg_id": made["id"], "kind": "image", "media_type": "image/png"}
    assert store.delete("owner-id", made["id"])
    deleted = valid(sent(store.db)[1])
    assert deleted["type"] == "asset.deleted" and deleted["subject"]["id"] == created["subject"]["id"]
    assert deleted["data"] == {"owg_id": made["id"]}


@pytest.mark.skipif(not __import__("shutil").which("ffprobe"), reason="ffprobe checks stored audio")
def test_audio_takes_are_assets(tmp_path, events_on):
    import io
    import wave

    from loadcoach.batches import Batches
    from soundroom.store import Store

    stream = io.BytesIO()
    with wave.open(stream, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(16000)
        out.writeframes(b"\x10\x00" * 16000)
    batches = Batches(str(tmp_path / "accounts.db"))
    store = Store(batches.db, tmp_path / "data")
    take = store.save("owner-id", stream.getvalue(), kind="take", filename="take.wav")
    created = valid(sent(store.db)[0])
    assert created["data"]["owg_id"] == take["id"] and created["data"]["kind"] == "audio"
    assert created["data"]["media_type"] in ("audio/wav", "audio/x-wav")  # as the platform's types name WAV
    assert store.delete("owner-id", take["id"])
    assert valid(sent(store.db)[1])["type"] == "asset.deleted"


def test_existing_rows_get_suite_ids_dated_from_their_creation(tmp_path):
    from db.migrations import suite_ids

    database = Database.sqlite(tmp_path / "old.db", "old")
    connection = database.connect()
    connection.execute("CREATE TABLE things (id TEXT PRIMARY KEY, created DOUBLE PRECISION)")
    connection.execute("INSERT INTO things VALUES ('a', 1797975550.25), ('b', 1797975551.0)")
    suite_ids("things")(database, connection)
    rows = dict(connection.execute("SELECT id, suite_id FROM things").fetchall())
    for identifier, moment in (("a", 1797975550.25), ("b", 1797975551.0)):
        value = UUID(rows[identifier])
        assert value.version == 7 and value.int >> 80 == int(moment * 1000)
    suite_ids("things")(database, connection)  # again: nothing changes
    assert dict(connection.execute("SELECT id, suite_id FROM things").fetchall()) == rows


def test_the_relay_publishes_in_order_and_readiness_follows_it(tmp_path, events_on):
    from turnstile import health

    users, responses = accounts(tmp_path)
    for _ in range(3):
        save_response(responses, users.by_name("owner"))
    published: list[tuple[str, str]] = []

    async def publish(subject_name, payload, message_id):
        published.append((subject_name, message_id))

    async def one_pass():
        task = asyncio.create_task(suite_events.relay_forever(responses.db, publish, interval=0.01, say=lambda _: None))
        await asyncio.sleep(0.1)
        task.cancel()

    asyncio.run(one_pass())
    assert [name for name, _ in published] == ["suite.openweightgym.response.created"] * 3
    assert [identifier for _, identifier in published] == [event["id"] for event in sent(responses.db)]
    assert suite_events.oldest_unsent_age(responses.db) is None
    from starlette.applications import Starlette
    from starlette.testclient import TestClient

    for age, status, detail in ((None, "ok", None), (400.0, "degraded", "events_delayed"), (4000.0, "down", "events_stuck")):
        client = TestClient(Starlette(routes=health.routes(lambda: None, lambda: [], lambda age=age: age)))
        events = client.get("/health/ready").json()["checks"]["events"]
        assert events["status"] == status and events.get("detail") == detail
    plain = TestClient(Starlette(routes=health.routes(lambda: None, lambda: [])))
    assert "events" not in plain.get("/health/ready").json()["checks"]  # no NATS here: no check
