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
from db.alembic_history import upgrade as alembic_upgrade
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
    alembic_upgrade(database, streams("accounts"))  # every stream current, as its programs leave it when they open it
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

    from db.alembic_history import current, engine, heads
    from loadcoach.log import Log

    source = tmp_path / "accounts.db"
    accounts_store(source)
    before = source.read_bytes()
    report = move(source, target)
    assert report["state"] == "verified" and report["after"] == report["before"]
    assert report["after"]["events"]["rows"] >= 250 and report["chain"]["checked"] >= 249
    assert report["after"]["sso_console"]["rows"] == 1  # the seed row came from the source, not twice
    assert source.read_bytes() == before and not Path(f"{source}-wal").stat().st_size  # read only
    assert current(target) == {stream: heads()[stream] for stream in streams("accounts")}  # each stream at its newest
    json.dumps(report)  # nothing in it but counts, digests and names
    log = Log(target)
    log.add("request", "done", "owner", "10.0.0.1", model="m")  # the chain and the identity carry on
    with engine(target).connect() as connection:
        ids = [row[0] for row in connection.execute(text("SELECT id FROM events ORDER BY id"))]
    assert len(ids) == len(set(ids)) and ids[-1] > ids[-2]
    with target.connection() as connection:
        from db.transfer import check_chain

        assert check_chain(connection)["checked"] == report["chain"]["checked"] + 1


def test_an_extensions_own_views_do_not_make_the_target_full(target, tmp_path):
    """The suite's template database carries pg_stat_statements, whose views sit in public."""
    with target.transaction() as connection:
        connection.execute("CREATE EXTENSION IF NOT EXISTS pg_stat_statements SCHEMA public")
    source = tmp_path / "schedules.db"
    accounts_store(source)
    assert move(source, target)["state"] == "verified"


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


@pytest.fixture
def suite_roles(tmp_path):
    """A database laid out as ops/postgres/new-app.sh makes one: owned by a migrate role, used by a data-only one."""
    dsn_file = os.environ.get("SUITE_TEST_POSTGRES_DSN_FILE")
    if not dsn_file:
        pytest.skip("set SUITE_TEST_POSTGRES_DSN_FILE to run the move against PostgreSQL")
    from psycopg import conninfo, sql

    admin = Database.postgresql(dsn_file, "admin", "admin")
    tag = uuid.uuid4().hex[:8]
    name, mig, app = f"owg_roles_{tag}", f"owg_mig_{tag}", f"owg_app_{tag}"
    with admin.connection() as connection:
        connection.raw.autocommit = True
        for role in (mig, app):
            connection.raw.execute(sql.SQL("CREATE ROLE {} LOGIN").format(sql.Identifier(role)))
        for each in (name, name + "_verify"):
            connection.raw.execute(sql.SQL("CREATE DATABASE {} OWNER {}").format(sql.Identifier(each), sql.Identifier(mig)))
            connection.raw.execute(sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(sql.Identifier(each)))
            connection.raw.execute(
                sql.SQL("GRANT CONNECT, TEMPORARY ON DATABASE {} TO {}").format(sql.Identifier(each), sql.Identifier(app))
            )
    base = conninfo.conninfo_to_dict(Path(dsn_file).read_text().strip())
    for each in (name, name + "_verify"):
        inside = Database.postgresql(_dsn(tmp_path / "admin.dsn", {**base, "dbname": each}), "inside", "inside")
        with inside.connection() as connection:
            connection.raw.autocommit = True
            # The suite's template carries pg_stat_statements: its views sit in public.
            connection.raw.execute("CREATE EXTENSION IF NOT EXISTS pg_stat_statements SCHEMA public")
            for statement in (
                "ALTER SCHEMA public OWNER TO {mig}",
                "REVOKE ALL ON SCHEMA public FROM PUBLIC",
                "GRANT USAGE ON SCHEMA public TO {app}",
                "ALTER DEFAULT PRIVILEGES FOR ROLE {mig} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {app}",
                "ALTER DEFAULT PRIVILEGES FOR ROLE {mig} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO {app}",
            ):
                connection.raw.execute(sql.SQL(statement).format(mig=sql.Identifier(mig), app=sql.Identifier(app)))
    # The suite's secrets name the async driver; the stores read them as they are.
    url = "postgresql+asyncpg://{user}@/{db}?host={host}&port={port}"
    files = {}
    for role, kind in ((mig, "migrate"), (app, "runtime")):
        file = tmp_path / f"database_url_{kind}"
        file.write_text(url.format(user=role, db=name, host=base.get("host", ""), port=base.get("port", "5432")))
        file.chmod(0o400)
        files[kind] = file
    files["verify_database"] = name + "_verify"
    yield files
    with admin.connection() as connection:
        connection.raw.autocommit = True
        for each in (name, name + "_verify"):
            connection.raw.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(each)))
        for role in (mig, app):
            connection.raw.execute(sql.SQL("DROP ROLE {}").format(sql.Identifier(role)))


def _dsn(file: Path, parameters: dict) -> Path:
    from psycopg import conninfo

    file.write_text(conninfo.make_conninfo(**parameters))
    file.chmod(0o600)
    return file


def test_a_moved_store_runs_with_the_data_only_role(suite_roles, tmp_path, monkeypatch):
    """The programs open a current store without DDL, as the suite's runtime role may do nothing else,
    and a stored response writes its suite event beside it."""
    from loadcoach import suite_events
    from loadcoach.log import Log
    from loadcoach.users import Users
    from turnstile.responses import response_body
    from weightroom.response_store import Responses

    source = tmp_path / "accounts.db"
    accounts_store(source)
    owner = Database.postgresql(suite_roles["migrate"], "accounts", "accounts")
    assert move(source, owner)["state"] == "verified"
    runtime = Database.postgresql(suite_roles["runtime"], "accounts", "accounts")
    log = Log(runtime)
    log.add("request", "done", "owner", "10.0.0.1", model="m")
    users = Users(runtime, {})
    assert users.by_name("owner")
    creds = tmp_path / "nats_creds"
    creds.write_text("fixture")
    monkeypatch.setenv(suite_events.URL_VARIABLE, "tls://nats.suite.internal:4222")
    monkeypatch.setenv(suite_events.CREDS_VARIABLE, str(creds))
    responses = Responses(runtime)
    request = {"model": "m", "input": [{"id": "msg", "type": "message", "role": "user", "content": "Hi"}]}
    body = response_body({"choices": [{"message": {"content": "Hello"}, "finish_reason": "stop"}]}, request)
    responses.save(users.by_name("owner"), request, body, "normal", 8)
    waiting = responses.db.execute("SELECT subject FROM suite_outbox WHERE published_at IS NULL").fetchall()
    assert [row[0] for row in waiting] == ["suite.openweightgym.response.created"]
    responses.db.close()
    with runtime.connection() as connection, pytest.raises(Exception, match="permission denied"):
        connection.execute("CREATE TABLE stray (id INTEGER)")
    for held in (log.db, users.db):
        held.close()


def test_pending_migrations_wait_for_the_migrate_role(suite_roles, tmp_path):
    """A data-only role refuses a pending migration plainly; db.upgrade applies it as the owner."""
    from db.schemas import STREAMS
    from db.upgrade import upgrade
    from loadcoach.users import Users

    owner = Database.postgresql(suite_roles["migrate"], "accounts", "accounts")
    # One stream a release behind, and the outbox not there at all (as k-srv's accounts store before phase 12).
    behind = {**streams("accounts"), "loadcoach.users": len(STREAMS["loadcoach.users"]) - 1}
    del behind["suite.outbox"]
    with owner.connection() as connection:
        create_schema(owner, connection, behind)
        connection.commit()
    runtime = Database.postgresql(suite_roles["runtime"], "accounts", "accounts")
    with pytest.raises(PermissionError, match="db.upgrade"):
        Users(runtime, {})
    settings = tmp_path / "weightroom.toml"
    settings.write_text(
        "[databases.stores.accounts]\n"
        'engine = "postgresql"\n'
        f'dsn_file = "{suite_roles["runtime"].name}"\n'
        f'migrate_dsn_file = "{suite_roles["migrate"].name}"\n'
        "[databases.bindings]\n"
        '"weightroom.accounts" = "accounts"\n'
    )
    report = upgrade([settings], say=lambda _: None)["accounts"]
    assert sorted(report) == sorted(streams("accounts"))  # every stream gets its Alembic base (ADR 0004)
    assert report["loadcoach.users"] == [STREAMS["loadcoach.users"][-1].name, "Alembic none → loadcoach_users_0001"]
    assert report["suite.outbox"][:-1] == [migration.name for migration in STREAMS["suite.outbox"]]
    assert {name: steps for name, steps in report.items() if len(steps) > 1} == {
        name: report[name] for name in ("loadcoach.users", "suite.outbox")
    }
    assert upgrade([settings], say=lambda _: None) == {"accounts": {}}  # a current store is left alone
    Users(runtime, {}).db.close()


def test_a_phase_8_store_is_converted_by_db_upgrade_before_the_programs_open_it(suite_roles, tmp_path):
    """k-srv's path on the phase 13 deploy: one '0001' row, refused by the data-only role, converted by the owner."""
    from db.alembic_history import current, heads
    from db.upgrade import upgrade
    from loadcoach.users import Users

    owner = Database.postgresql(suite_roles["migrate"], "accounts", "accounts")
    with owner.connection() as connection:
        create_schema(owner, connection, streams("accounts"))
        connection.execute("CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL PRIMARY KEY)")
        connection.execute("INSERT INTO alembic_version VALUES ('0001')")
        connection.commit()
    runtime = Database.postgresql(suite_roles["runtime"], "accounts", "accounts")
    with pytest.raises(PermissionError, match="db.upgrade"):
        Users(runtime, {})
    settings = tmp_path / "weightroom.toml"
    settings.write_text(
        "[databases.stores.accounts]\n"
        'engine = "postgresql"\n'
        f'dsn_file = "{suite_roles["runtime"].name}"\n'
        f'migrate_dsn_file = "{suite_roles["migrate"].name}"\n'
        "[databases.bindings]\n"
        '"weightroom.accounts" = "accounts"\n'
    )
    report = upgrade([settings], say=lambda _: None)["accounts"]
    assert sorted(report) == sorted(streams("accounts")) and all(len(steps) == 1 for steps in report.values())
    assert current(owner) == {stream: heads()[stream] for stream in streams("accounts")}
    Users(runtime, {}).db.close()


def test_a_backup_of_a_suite_store_is_trial_restored_by_its_owner(suite_roles, tmp_path):
    """The data-only role dumps; the migrate role restores into its verification database and empties it."""
    from db.database import Store
    from db.postgresql_tools import snapshot_dump, verify_custom_restore

    source = tmp_path / "accounts.db"
    accounts_store(source)
    assert move(source, Database.postgresql(suite_roles["migrate"], "accounts", "accounts"))["state"] == "verified"
    store = Store("accounts", "postgresql", dsn_file=str(suite_roles["runtime"]), migrate_dsn_file=str(suite_roles["migrate"]),
                  verify_database=suite_roles["verify_database"])  # fmt: skip
    runtime = Database(store)
    archive = tmp_path / "accounts.dump"
    expected, _ = snapshot_dump(runtime, archive)
    for _ in range(2):  # the second finds the database emptied by the first
        verified = verify_custom_restore(runtime, archive, expected)
        assert verified["counts"] == expected["counts"] and verified["counts"]["public.events"] >= 250
    assert not list(tmp_path.glob("*.restore-list"))
    owner = Database(
        Store(
            "v",
            "postgresql",
            dsn_file=str(_dsn(tmp_path / "v.dsn", {**_owner_parameters(suite_roles["migrate"]), "dbname": suite_roles["verify_database"]})),
        )
    )
    with owner.connection() as connection:
        left = connection.execute("SELECT count(*) FROM pg_tables WHERE schemaname = 'public'").fetchone()[0]
    assert left == 0
    expected["counts"]["public.events"] += 1
    with pytest.raises(Exception, match="counts do not match"):
        verify_custom_restore(runtime, archive, expected)


def _owner_parameters(url_file: Path) -> dict:
    from psycopg import conninfo

    from db.drivers.postgresql import read_dsn

    return conninfo.conninfo_to_dict(read_dsn(url_file))
