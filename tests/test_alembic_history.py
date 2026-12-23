"""Phase 8: Alembic revision 0001 is today's schema exactly, and db/models.py describes it.

The SQLite checks always run. The PostgreSQL checks need SUITE_TEST_POSTGRES_DSN_FILE, a role that may
create databases (as tests/test_postgresql.py does).
"""

import importlib.util
import os
import sqlite3
from pathlib import Path

import pytest

from db.alembic_history import current, heads, upgrade
from db.connection import Connection
from db.database import Database
from db.models_source import FRONT_STORES, streams
from db.transfer import create_schema

ROOT = Path(__file__).resolve().parent.parent


def schema_of(path: Path) -> list[tuple[str, str, str]]:
    """What `sqlite3 .schema` shows, as sorted rows, leaving out Alembic's own table."""
    with sqlite3.connect(path) as connection:
        rows = connection.execute("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name != 'alembic_version'")
        return sorted(rows)


@pytest.mark.parametrize("store", sorted(FRONT_STORES))
def test_revision_0001_makes_the_schema_the_services_make(store, tmp_path):
    services = Database.sqlite(tmp_path / "services.db")
    with services.connection() as connection:
        create_schema(services, connection, streams(store))
    alembic = Database.sqlite(tmp_path / "alembic.db")
    assert upgrade(alembic, streams(store)) == "0001" == current(alembic) and heads() == ["0001"]
    assert schema_of(tmp_path / "alembic.db") == schema_of(tmp_path / "services.db")
    with sqlite3.connect(tmp_path / "alembic.db") as made, sqlite3.connect(tmp_path / "services.db") as theirs:
        ledger = "SELECT stream, version, name FROM suite_schema_migrations ORDER BY stream, version"
        assert made.execute(ledger).fetchall() == theirs.execute(ledger).fetchall()
    assert upgrade(alembic, streams(store)) == "0001"  # running it again changes nothing


@pytest.mark.parametrize("store", sorted(FRONT_STORES))
def test_the_models_name_every_table_and_column_of_each_store(store, tmp_path):
    from db.models import STORES

    database = Database.sqlite(tmp_path / "store.db")
    with database.connection() as connection:
        create_schema(database, connection, streams(store))
        tables = {name: {row[1] for row in connection.execute(f'PRAGMA table_info("{name}")')} for name in database.tables(connection)}
    assert {table.name: {column.name for column in table.columns} for table in STORES[store].tables.values()} == tables


@pytest.fixture
def postgres_dsn():
    dsn_file = os.environ.get("SUITE_TEST_POSTGRES_DSN_FILE")
    if not dsn_file:
        pytest.skip("set SUITE_TEST_POSTGRES_DSN_FILE to check the models against PostgreSQL")
    return dsn_file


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
