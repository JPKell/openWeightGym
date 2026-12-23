"""Phase 8: the SQLAlchemy move copies a store into empty PostgreSQL and proves it, or refuses.

Needs SUITE_TEST_POSTGRES_DSN_FILE (a role that may create databases): each test makes and drops its own.
"""

import json
import os
import sqlite3
import time
import uuid
from pathlib import Path

import pytest

from db.connection import Connection
from db.database import Database
from db.models_source import streams
from db.move import MoveError, canonical, move
from db.transfer import create_schema


def test_rows_compare_by_value_whichever_engine_read_them():
    sqlite_row = canonical([1.0, b"\x00\x01", '{"b": 1, "a": [2]}', "text", None], [False, False, True, False, False])
    postgres_row = canonical([1, memoryview(b"\x00\x01"), {"a": [2], "b": 1}, "text", None], [False, False, True, False, False])
    assert sqlite_row == postgres_row
    assert canonical([0.1], [False]) != canonical([0.2], [False])
    with pytest.raises(MoveError):
        canonical(['{"a": 1, "a": 2}'], [True])  # JSONB would keep only one


@pytest.fixture
def target(tmp_path):
    """A new empty PostgreSQL database, dropped afterwards."""
    dsn_file = os.environ.get("SUITE_TEST_POSTGRES_DSN_FILE")
    if not dsn_file:
        pytest.skip("set SUITE_TEST_POSTGRES_DSN_FILE to run the move against PostgreSQL")
    from psycopg import conninfo, sql

    admin = Database.postgresql(dsn_file, "admin", "admin")
    name = f"owg_move_{uuid.uuid4().hex[:10]}"
    with admin.connection() as connection:
        connection.raw.autocommit = True
        connection.raw.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
    file = tmp_path / "target.dsn"
    file.write_text(conninfo.make_conninfo(**{**conninfo.conninfo_to_dict(Path(dsn_file).read_text().strip()), "dbname": name}))
    file.chmod(0o600)
    yield Database.postgresql(file, "target", "target")
    with admin.connection() as connection:
        connection.raw.autocommit = True
        connection.raw.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(name)))


def accounts_store(path: Path) -> Database:
    """An accounts store as the services make it, with accounts, chained events, responses and a batch."""
    from loadcoach.groups import read_group
    from loadcoach.log import Log
    from loadcoach.users import Users
    from turnstile.responses import response_body
    from weightroom.response_store import Responses

    database = Database.sqlite(path)
    with database.connection() as connection:
        create_schema(database, connection, streams("accounts"))
    users = Users(database, {"members": read_group("members", {"can": ["load"]})})
    for name in ("owner", "other", "third.one"):
        users.add(name, "members")
    log = Log(database)
    for number in range(250):
        log.add("request", "done", "owner", "10.0.0.1", model="m", tokens=number, note="é" * (number % 3))
    request = {"model": "m", "input": [{"id": "msg", "type": "message", "role": "user", "content": "Hi"}]}
    responses = Responses(database)
    responses.save(
        users.by_name("owner"),
        request,
        response_body({"choices": [{"message": {"content": "Hello"}, "finish_reason": "stop"}]}, request),
        "normal",
        7,
    )
    for held in (responses.db, log.db, users.db):
        held.close()
    with sqlite3.connect(path) as raw:
        raw.execute(
            "INSERT INTO batches (id, user, endpoint, input_file, status, created, metadata) VALUES ('b1', 'owner', '/v1/chat/completions', 'f1', 'done', ?, '{}')",
            (time.time(),),
        )
        raw.execute("INSERT INTO batch_lines (batch, line, custom_id, body, tries, result) VALUES ('b1', 1, 'c1', ?, 1, ?)",
                    (json.dumps({"z": 1, "a": {"nested": [1, 2.5, None]}}), json.dumps({"ok": True})))  # fmt: skip
    with sqlite3.connect(path) as raw:
        raw.execute("PRAGMA wal_checkpoint(TRUNCATE)")  # everything in the main file, so a read-only check can compare it
    return database


def test_a_filled_store_moves_and_proves_equal(target, tmp_path):
    from sqlalchemy import text

    from db.alembic_history import current, engine
    from loadcoach.log import Log

    source = tmp_path / "accounts.db"
    accounts_store(source)
    before = source.read_bytes()
    report = move(source, target)
    assert report["state"] == "verified" and report["after"] == report["before"]
    assert report["after"]["events"]["rows"] >= 250 and report["chain"]["checked"] >= 249
    assert report["after"]["sso_console"]["rows"] == 1  # the seed row came from the source, not twice
    assert source.read_bytes() == before and not Path(f"{source}-wal").stat().st_size  # read only
    assert current(target) == "0001"
    json.dumps(report)  # nothing in it but counts, digests and names
    log = Log(target)
    log.add("request", "done", "owner", "10.0.0.1", model="m")  # the chain and the identity carry on
    with engine(target).connect() as connection:
        ids = [row[0] for row in connection.execute(text("SELECT id FROM events ORDER BY id"))]
    assert len(ids) == len(set(ids)) and ids[-1] > ids[-2]
    with target.connection() as connection:
        from db.transfer import check_chain

        assert check_chain(connection)["checked"] == report["chain"]["checked"] + 1


def test_a_target_that_holds_anything_is_refused(target, tmp_path):
    source = tmp_path / "accounts.db"
    accounts_store(source)
    with target.transaction() as connection:
        connection.execute("CREATE TABLE stray (id INTEGER)")
    with pytest.raises(MoveError, match="must be empty"):
        move(source, target)


def test_a_broken_event_chain_is_refused_before_anything_is_copied(target, tmp_path):
    from sqlalchemy import inspect

    from db.alembic_history import engine

    source = tmp_path / "accounts.db"
    accounts_store(source)
    with sqlite3.connect(source) as raw:
        raw.execute("UPDATE events SET what = 'changed' WHERE id = (SELECT MAX(id) - 5 FROM events)")
    with pytest.raises(MoveError, match="chain is broken"):
        move(source, target)
    with engine(target).connect() as connection:
        assert set(inspect(connection).get_table_names()) <= {"alembic_version", *streams_tables()}


def streams_tables():
    """The accounts store's table names."""
    from db.models import ACCOUNTS

    return set(ACCOUNTS.tables)
