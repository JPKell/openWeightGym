"""Phase 13 (ADR 0004): Alembic runs every store's migrations, one linear branch per stream.

The SQLite checks always run. The PostgreSQL checks need SUITE_TEST_POSTGRES_DSN_FILE, a role that may
create databases (as tests/test_postgresql.py does).
"""

import importlib.util
import os
import sqlite3
import textwrap
from pathlib import Path

import pytest

from db.alembic_history import (
    HistoryError,
    base_revision,
    check,
    current,
    downgrade_stream,
    heads,
    is_current,
    migrate_stream,
    recorded,
    scripts,
    upgrade,
)
from db.database import Database
from db.migrations import Migration, apply_frozen, run
from db.models_source import FRONT_STORES, NODE_STORES, streams
from db.schemas import SPOTTER, STREAMS
from db.transfer import create_schema, creation_order

ROOT = Path(__file__).resolve().parent.parent
ALL_STORES = sorted({**FRONT_STORES, **NODE_STORES})


def schema_of(path: Path) -> list[tuple[str, str, str]]:
    """What `sqlite3 .schema` shows, as sorted rows, leaving out Alembic's own table."""
    with sqlite3.connect(path) as connection:
        rows = connection.execute("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name != 'alembic_version'")
        return sorted(rows)


def ledger_of(path: Path) -> list[tuple[str, int, str]]:
    with sqlite3.connect(path) as connection:
        return connection.execute("SELECT stream, version, name FROM suite_schema_migrations ORDER BY stream, version").fetchall()


def test_the_history_is_one_linear_branch_per_frozen_stream():
    found = check()
    assert set(found) == set(STREAMS)
    for stream in STREAMS:  # each branch runs from its frozen base to its newest revision
        assert base_revision(stream) in [one.revision for one in scripts().iterate_revisions(found[stream], "base")]
        module = scripts().get_revision(base_revision(stream)).module
        assert module.FROZEN_VERSIONS == len(STREAMS[stream]) and module.branch_labels == (stream,)


@pytest.mark.parametrize("store", ALL_STORES)
def test_alembic_makes_the_schema_the_services_made_before_it(store, tmp_path):
    before = Database.sqlite(tmp_path / "before.db")  # a store as the frozen streams made it
    with before.connection() as connection:
        create_schema(before, connection, streams(store))
    made = Database.sqlite(tmp_path / "alembic.db")
    with made.connection() as connection:  # the base revisions alone make what the frozen streams made
        for stream in creation_order({name: len(STREAMS[name]) for name in streams(store)}):
            migrate_stream(made, connection, stream, destination=base_revision(stream))
        connection.commit()
    assert schema_of(tmp_path / "alembic.db") == schema_of(tmp_path / "before.db")
    assert ledger_of(tmp_path / "alembic.db") == ledger_of(tmp_path / "before.db")
    newest = heads()  # and a store from before, stamped and upgraded, matches a new one at the newest revisions
    assert upgrade(made, streams(store)) == {stream: newest[stream] for stream in streams(store)} == current(made)
    assert upgrade(before, streams(store)) == current(made)
    assert schema_of(tmp_path / "alembic.db") == schema_of(tmp_path / "before.db")
    assert upgrade(made, streams(store)) == current(made)  # again: nothing changes


@pytest.mark.parametrize("store", sorted(NODE_STORES))
def test_a_nodes_store_from_before_alembic_is_stamped_without_changing_it(store, tmp_path):
    path = tmp_path / "node.db"
    database = Database.sqlite(path)
    with database.connection() as connection:
        create_schema(database, connection, streams(store))
        connection.execute("INSERT INTO suite_schema_migrations VALUES ('unrelated.marker', 1, 'kept', 0)")
        connection.commit()
    schema, ledger = schema_of(path), ledger_of(path)
    with database.connection() as connection:
        for stream in streams(store):
            assert not is_current(connection, stream)
            run(database, connection, stream, STREAMS[stream])
            assert is_current(connection, stream)
    assert schema_of(path) == schema and ledger_of(path) == ledger
    assert current(database) == {stream: base_revision(stream) for stream in streams(store)}


def test_an_older_store_is_brought_up_by_its_base_revision(tmp_path):
    from db.schemas import LOG

    database = Database.sqlite(tmp_path / "old.db")
    with database.connection() as connection:
        apply_frozen(database, connection, "loadcoach.log", LOG[:5])
        run(database, connection, "loadcoach.log", LOG)
        assert [row[0] for row in connection.execute("SELECT version FROM suite_schema_migrations ORDER BY version")] == list(
            range(1, len(LOG) + 1)
        )
    assert current(database) == {"loadcoach.log": base_revision("loadcoach.log")}


def test_a_phase_8_store_trades_its_one_revision_for_a_revision_per_stream(tmp_path):
    database = Database.sqlite(tmp_path / "front.db")
    with database.connection() as connection:
        create_schema(database, connection, streams("chat"))
        connection.execute("CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL PRIMARY KEY)")
        connection.execute("INSERT INTO alembic_version VALUES ('0001')")
        connection.commit()
        run(database, connection, "weightroom.chat", STREAMS["weightroom.chat"])
        assert recorded(connection) == {base_revision("weightroom.chat")}


def test_the_frozen_history_cannot_grow_or_change(tmp_path, monkeypatch):
    database = Database.sqlite(tmp_path / "store.db")
    with database.connection() as connection:
        with pytest.raises(ValueError, match="frozen; write an Alembic revision"):
            run(database, connection, "spotter.history", (*SPOTTER, Migration(len(SPOTTER) + 1, "more", "SELECT 1;")))
        with pytest.raises(ValueError, match="starts an Alembic branch"):
            run(database, connection, "brand.new", (Migration(1, "create", "CREATE TABLE brand (id INTEGER)"),))
    monkeypatch.setitem(STREAMS, "spotter.history", (*SPOTTER, Migration(len(SPOTTER) + 1, "more", "SELECT 1;")))
    with pytest.raises(HistoryError, match="write a schema change as an Alembic revision"):
        check()


def revision_file(folder: Path, name: str, body: str) -> None:
    folder.mkdir(exist_ok=True)
    (folder / f"{name}.py").write_text(textwrap.dedent(body))


LATER = '''
    """spotter.history: readings say which sensor took them."""

    import sqlalchemy as sa
    from alembic import op

    revision = "spotter_history_0002"
    down_revision = "spotter_history_0001"
    branch_labels = None
    depends_on = None


    def upgrade() -> None:
        """Add readings.sensor."""
        with op.batch_alter_table("readings") as table:
            table.add_column(sa.Column("sensor", sa.Text(), nullable=False, server_default=""))


    def downgrade() -> None:
        """Drop readings.sensor."""
        with op.batch_alter_table("readings") as table:
            table.drop_column("sensor")
'''


def columns(connection, table: str) -> list[str]:
    if connection.engine == "postgresql":
        return [
            row[0]
            for row in connection.execute(
                "SELECT column_name FROM information_schema.columns WHERE table_name = ? ORDER BY ordinal_position", (table,)
            )
        ]
    return [row[1] for row in connection.execute(f'PRAGMA table_info("{table}")')]


def later_revision_goes_up_and_down(database, tmp_path):
    revision_file(tmp_path / "later", "spotter_history_0002", LATER)
    script = scripts(str(tmp_path / "later"))
    assert check(script)["spotter.history"] == "spotter_history_0002"
    with database.connection() as connection:
        with database.migration_lock(connection, "spotter.history"):
            migrate_stream(database, connection, "spotter.history", SPOTTER, script=script)
        assert "sensor" in columns(connection, "readings") and is_current(connection, "spotter.history", script)
        downgrade_stream(database, connection, "spotter.history", "spotter_history_0001", script=script)
        assert "sensor" not in columns(connection, "readings") and recorded(connection) == {"spotter_history_0001"}
        with pytest.raises(HistoryError, match="irreversible"):
            downgrade_stream(database, connection, "spotter.history", "base", script=script)
        assert recorded(connection) == {"spotter_history_0001"}  # the refused downgrade changed nothing


def test_a_later_revision_goes_up_and_down_on_sqlite(tmp_path):
    later_revision_goes_up_and_down(Database.sqlite(tmp_path / "spotter.db"), tmp_path)


def test_a_failed_revision_leaves_the_store_as_it_was(tmp_path):
    revision_file(
        tmp_path / "later",
        "spotter_history_0002",
        LATER.replace(
            'table.add_column(sa.Column("sensor", sa.Text(), nullable=False, server_default=""))',
            'table.add_column(sa.Column("sensor", sa.Text(), nullable=False, server_default=""))\n'
            '        op.execute("SELECT * FROM no_such_table")',
        ),
    )
    script = scripts(str(tmp_path / "later"))
    database = Database.sqlite(tmp_path / "spotter.db")
    with database.connection() as connection:
        run(database, connection, "spotter.history", SPOTTER)  # deployed, at its base
        before = schema_of(tmp_path / "spotter.db")
        with pytest.raises(Exception, match="no_such_table"):
            with database.migration_lock(connection, "spotter.history"):
                migrate_stream(database, connection, "spotter.history", SPOTTER, script=script)
        assert recorded(connection) == {"spotter_history_0001"} and "sensor" not in columns(connection, "readings")
    assert schema_of(tmp_path / "spotter.db") == before


def test_a_stream_may_not_split_or_merge_and_needs_downgrades(tmp_path):
    split = tmp_path / "split"
    revision_file(split, "spotter_history_0002", LATER)
    revision_file(split, "spotter_history_0002b", LATER.replace('"spotter_history_0002"', '"spotter_history_0002b"'))
    with pytest.raises(HistoryError, match="linear"):
        check(scripts(str(split)))
    merged = tmp_path / "merged"
    revision_file(
        merged,
        "merge",
        LATER.replace('"spotter_history_0002"', '"merge"').replace(
            'down_revision = "spotter_history_0001"', 'down_revision = ("spotter_history_0001", "loadcoach_log_0001")'
        ),
    )
    with pytest.raises(HistoryError):
        check(scripts(str(merged)))
    undocumented = tmp_path / "undocumented"
    revision_file(undocumented, "spotter_history_0002", LATER.replace('        """Drop readings.sensor."""\n', ""))
    with pytest.raises(HistoryError, match="needs a downgrade"):
        check(scripts(str(undocumented)))


def test_the_command_line_check_passes():
    from db.alembic_history import main

    assert main(["--check"]) == 0


@pytest.mark.parametrize("store", sorted(FRONT_STORES))
def test_the_models_name_every_table_and_column_of_each_store(store, tmp_path):
    from db.models import STORES

    database = Database.sqlite(tmp_path / "store.db")
    with database.connection() as connection:
        create_schema(database, connection, streams(store))
    upgrade(database, streams(store))  # the models describe each stream at its newest revision
    with database.connection() as connection:
        tables = {
            name: {row[1] for row in connection.execute(f'PRAGMA table_info("{name}")')}
            for name in database.tables(connection)
            if name != "alembic_version"
        }
    assert {table.name: {column.name for column in table.columns} for table in STORES[store].tables.values()} == tables


@pytest.fixture
def postgres_dsn():
    dsn_file = os.environ.get("SUITE_TEST_POSTGRES_DSN_FILE")
    if not dsn_file:
        pytest.skip("set SUITE_TEST_POSTGRES_DSN_FILE to check the models against PostgreSQL")
    return dsn_file


@pytest.fixture
def empty_postgres(postgres_dsn):
    import psycopg

    with psycopg.connect(Path(postgres_dsn).read_text().strip(), autocommit=True) as connection:
        connection.execute("DROP SCHEMA public CASCADE")
        connection.execute("CREATE SCHEMA public")
    return Database.postgresql(postgres_dsn, "history", "history")


def test_a_later_revision_goes_up_and_down_on_postgresql(empty_postgres, tmp_path):
    later_revision_goes_up_and_down(empty_postgres, tmp_path)


def test_postgresql_keeps_json_as_text_after_alembic_ran_on_the_connection(empty_postgres):
    with empty_postgres.connection() as connection:
        run(empty_postgres, connection, "weightroom.alerts", STREAMS["weightroom.alerts"])
        assert type(connection.execute("SELECT '{\"a\": 1}'::jsonb").fetchone()[0]) is str


def generator():
    """scripts/sqlalchemy-models.py as a module."""
    spec = importlib.util.spec_from_file_location("sqlalchemy_models", ROOT / "scripts/sqlalchemy-models.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_models_are_current_and_make_the_same_tables_again(postgres_dsn):
    from sqlalchemy import text

    from db import models
    from db.alembic_history import engine
    from db.models_source import reflected, render

    script = generator()
    assert script.build(postgres_dsn) == (ROOT / "db/models.py").read_text(), "run scripts/sqlalchemy-models.py"
    database = Database.postgresql(postgres_dsn, "models", "models")
    again = {}
    for store, metadata in models.STORES.items():
        with engine(database).begin() as connection:
            connection.execute(text("DROP SCHEMA public CASCADE; CREATE SCHEMA public"))
            metadata.create_all(connection)
        again[store] = reflected(database)
    assert script.format_source(render(again)) == (ROOT / "db/models.py").read_text()
