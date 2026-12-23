"""Alembic for openWeightGym's stores (migration plan phase 8).

Revision 0001 is today's schema exactly: it runs the store's own migration streams, so a store made by
Alembic is the store the services make and check. `engine` gives SQLAlchemy a connection built by the
store's own driver, from its owner-only DSN file, so no URL with a password exists anywhere.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from sqlalchemy import Engine, create_engine
from sqlalchemy.pool import NullPool

HERE = Path(__file__).resolve().parent / "alembic"
URLS = {"sqlite": "sqlite://", "postgresql": "postgresql+psycopg://"}


def engine(database: Any, **options: Any) -> Engine:
    """A SQLAlchemy engine whose every connection is opened by the store's own driver.

    The driver has psycopg hand JSON back as text, the contract the repositories share across engines.
    SQLAlchemy reads its own catalogue queries as parsed JSON, so its connections get psycopg's loader back.
    """

    def connect() -> Any:
        """One connection from the store's driver, with JSON parsed as SQLAlchemy expects."""
        raw = database.driver.connect(database.store, **options)
        if database.engine == "postgresql":
            import json

            from psycopg.types.json import set_json_loads

            set_json_loads(json.loads, raw)
        return raw

    return create_engine(URLS[database.engine], creator=connect, poolclass=NullPool)


def config(**attributes: Any) -> Config:
    """Alembic's configuration with no file: the scripts here, and what env.py is handed."""
    settings = Config()
    settings.set_main_option("script_location", str(HERE))
    settings.attributes.update(attributes)
    return settings


def upgrade(database: Any, streams: dict[str, int], revision: str = "head") -> str:
    """Bring the store to `revision`, making today's schema from `streams` at 0001; gives its revision."""
    with engine(database).connect() as connection:
        command.upgrade(config(connection=connection, database=database, streams=streams), revision)
        connection.commit()
    return current(database) or ""


def current(database: Any) -> str | None:
    """The store's Alembic revision, or None when Alembic has not run on it."""
    with engine(database).connect() as connection:
        return MigrationContext.configure(connection).get_current_revision()


def heads() -> list[str]:
    """The newest revision in the history."""
    from alembic.script import ScriptDirectory

    return list(ScriptDirectory.from_config(config()).get_heads())
