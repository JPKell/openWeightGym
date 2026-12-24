"""Alembic runs openWeightGym's schema migrations (migration plan phase 13; ADR 0004).

The history is one linear Alembic branch per migration stream, labelled with the stream's name
(`loadcoach.users`, `turnstile.responses`, ...). A stream is the tables one component owns. It can
sit in different stores on different machines: `loadcoach.log` lives in the front's accounts store
and in each compute node's `loadcoach.db`. So each store's `alembic_version` table holds one row,
the newest revision, for every stream it holds.

Each branch starts at a base revision, `<stream>_0001`, which applies that stream's migrations from
before Alembic (`db.schemas.STREAMS`, frozen: they never change again). A store from before Alembic
is brought up to that point and stamped; a new store gets the frozen schema the same way. Every
later schema change is an Alembic revision on its stream's branch, with an upgrade and a downgrade.

`db.migrations.run`, which every component calls when it opens its store, checks the store's
`alembic_version` with a plain SELECT and runs Alembic only when the stream is behind. Alembic then
runs on the caller's own connection and transaction, so a migration is in the same transaction as
the stream's migration lock (`Held`), on SQLite and PostgreSQL alike.
"""

from __future__ import annotations

import functools
from collections.abc import Iterable, Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from alembic.config import Config
from alembic.runtime.environment import EnvironmentContext
from alembic.runtime.migration import MigrationContext
from alembic.script import Script, ScriptDirectory
from sqlalchemy import Connection, Engine, create_engine
from sqlalchemy.pool import NullPool, StaticPool

HERE = Path(__file__).resolve().parent / "alembic"
URLS = {"sqlite": "sqlite://", "postgresql": "postgresql+psycopg://"}
LEGACY_REVISION = "0001"  # phase 8's single "today's schema" revision, replaced by the per-stream bases


class HistoryError(RuntimeError):
    """The Alembic history does not have the shape the stores need."""


def base_revision(stream: str) -> str:
    """The id of a stream's base revision: its frozen migrations from before Alembic."""
    return stream.replace(".", "_") + "_0001"


@functools.cache
def scripts(*extra: str) -> ScriptDirectory:
    """The history's revision files, read once per process (`extra` adds version folders, for tests)."""
    return ScriptDirectory(str(HERE), version_locations=[str(HERE / "versions"), *extra])


def config(**attributes: Any) -> Config:
    """Alembic's configuration, with what the revisions are handed in `attributes`."""
    settings = Config()
    settings.set_main_option("script_location", str(HERE))
    settings.attributes.update(attributes)
    return settings


def heads(script: ScriptDirectory | None = None) -> dict[str, str]:
    """Each stream's newest revision, by stream name."""
    script = script or scripts()
    found: dict[str, str] = {}
    for head in script.get_revisions("heads"):
        assert isinstance(head, Script)
        labels = _labels(script, head)
        if len(labels) != 1:
            raise HistoryError(f"revision {head.revision} belongs to {len(labels)} streams; each must belong to one")
        (stream,) = labels
        if stream in found:
            raise HistoryError(f"{stream} has two newest revisions ({found[stream]}, {head.revision}): its history must be linear")
        found[stream] = head.revision
    return found


def _labels(script: ScriptDirectory, revision: Script) -> set[str]:
    """The branch labels a revision's branch carries, from its base."""
    labels: set[str] = set()
    for one in script.iterate_revisions(revision.revision, "base"):
        assert isinstance(one, Script)
        labels |= set(one.branch_labels or ())
    return labels


def check(script: ScriptDirectory | None = None) -> dict[str, str]:
    """The history's rules (suite DATA-002/003), as CI checks them; gives each stream's head.

    One base per frozen stream, freezing exactly the migrations `db.schemas` holds, and no base without
    its stream's label; within a stream, every revision follows exactly one other (no splits, no merges);
    every revision after a base has a downgrade.
    """
    from db.schemas import STREAMS

    script = script or scripts()
    found = heads(script)
    for one in script.walk_revisions():
        if isinstance(one.down_revision, (tuple, list)):
            raise HistoryError(f"revision {one.revision} merges histories; each stream's history is linear")
        if one.down_revision is None:
            labels = set(one.branch_labels or ())
            if len(labels) != 1:
                raise HistoryError(f"base revision {one.revision} must carry its stream's name as its one branch label")
            (stream,) = labels
            if stream in STREAMS and one.revision != base_revision(stream):
                raise HistoryError(f"{stream}'s base revision must be {base_revision(stream)}, not {one.revision}")
            if stream in STREAMS and getattr(one.module, "FROZEN_VERSIONS", None) != len(STREAMS[stream]):
                raise HistoryError(
                    f"{stream} has {len(STREAMS[stream])} migrations in db.schemas, its base revision froze "
                    f"{getattr(one.module, 'FROZEN_VERSIONS', None)}: write a schema change as an Alembic revision"
                )
        elif one.module.downgrade.__doc__ is None:
            raise HistoryError(f"revision {one.revision} needs a downgrade with a docstring (or a restore note)")
    missing = sorted(set(STREAMS) - set(found))
    if missing:
        raise HistoryError("streams without a base revision: " + ", ".join(missing))
    return found


class Held:
    """The caller's DB-API connection, lent to SQLAlchemy: its transaction stays the caller's.

    SQLAlchemy commits and rolls back when its connection ends; the caller's migration lock
    commits or rolls back the whole migration instead.
    """

    def __init__(self, raw: Any) -> None:
        """Lend `raw`."""
        object.__setattr__(self, "_raw", raw)

    def commit(self) -> None:
        """The caller commits."""

    def rollback(self) -> None:
        """The caller rolls back."""

    def close(self) -> None:
        """The caller closes."""

    def __getattr__(self, name: str) -> Any:
        """Everything else is the connection's own."""
        return getattr(self._raw, name)

    def __setattr__(self, name: str, value: Any) -> None:
        """Settings go to the connection itself."""
        setattr(self._raw, name, value)


@contextmanager
def lent(database: Any, connection: Any) -> Iterator[Connection]:
    """A SQLAlchemy connection over an open store connection, in the caller's transaction."""
    options = {"use_native_hstore": False} if database.engine == "postgresql" else {}
    held = create_engine(URLS[database.engine], creator=lambda: Held(connection.raw), poolclass=StaticPool,
                         pool_reset_on_return=None, **options)  # fmt: skip
    try:
        with held.connect() as borrowed:
            borrowed.begin()  # Alembic sees a transaction it does not own and leaves it alone
            yield borrowed
            borrowed.commit()  # ends SQLAlchemy's transaction; Held leaves the caller's open
    finally:
        held.dispose()


def recorded(connection: Any) -> set[str]:
    """The revisions a store's `alembic_version` holds (none when Alembic has never run on it)."""
    if connection.engine == "postgresql":
        found = connection.execute("SELECT to_regclass('alembic_version') IS NOT NULL").fetchone()[0]
    else:
        found = connection.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'alembic_version'").fetchone()
    return {row[0] for row in connection.execute("SELECT version_num FROM alembic_version")} if found else set()


def revisions(stream: str, script: ScriptDirectory | None = None) -> list[str]:
    """Every revision on a stream's branch, newest first."""
    script = script or scripts()
    head = heads(script).get(stream)
    return [one.revision for one in script.iterate_revisions(head, "base") if isinstance(one, Script)] if head else []


def is_current(connection: Any, stream: str, script: ScriptDirectory | None = None) -> bool:
    """Whether the store records the stream's newest revision (plain SELECTs: a data-only role may ask)."""
    head = heads(script).get(stream)
    if head is None:
        raise HistoryError(f"{stream} has no Alembic history: add its base revision")
    return head in recorded(connection)


def migrate_stream(database: Any, connection: Any, stream: str, migrations: Sequence[Any] | None = None,
                   destination: str = "head", down: bool = False, script: ScriptDirectory | None = None) -> None:  # fmt: skip
    """Run the stream's Alembic revisions on the caller's connection, up (or `down`) to `destination`.

    `destination` is `head` or a revision id on the stream's branch. `migrations` is the stream's frozen
    list as its component holds it (a data migration may bring its own body); the base revision applies
    it. The caller holds the stream's migration lock.
    """
    script = script or scripts()
    if LEGACY_REVISION in recorded(connection):  # a phase 8 store: the per-stream bases replace its one revision
        connection.execute("DELETE FROM alembic_version WHERE version_num = ?", (LEGACY_REVISION,))
    target = f"{stream}@head" if destination == "head" else destination
    frozen = {stream: list(migrations)} if migrations is not None else {}

    def steps(revision: Any, context: Any) -> Any:
        """Alembic's path from where this stream is to the destination; other streams are left alone."""
        mine: Any = tuple(one for one in _as_tuple(revision) if stream in _labels(script, _script(script, one))) or None
        return script._downgrade_revs(target, mine) if down else script._upgrade_revs(target, mine)

    with lent(database, connection) as borrowed:
        settings = config(database=database, connection=connection, frozen=frozen)
        with EnvironmentContext(settings, script, fn=steps, destination_rev=target) as environment:
            environment.configure(connection=borrowed, target_metadata=None, version_table="alembic_version")
            with environment.begin_transaction():
                environment.run_migrations()


def _script(script: ScriptDirectory, revision: str) -> Script:
    """One revision's script."""
    found = script.get_revision(revision)
    if not isinstance(found, Script):
        raise HistoryError(f"the store records revision {revision}, which this history does not have")
    return found


def _as_tuple(revision: Any) -> tuple[str, ...]:
    """Alembic hands the current heads as None, a string or a tuple."""
    if revision is None:
        return ()
    return (revision,) if isinstance(revision, str) else tuple(revision)


def downgrade_stream(database: Any, connection: Any, stream: str, revision: str,
                     script: ScriptDirectory | None = None) -> None:  # fmt: skip
    """Take a stream back to `revision` (an id on its branch), under the stream's migration lock."""
    with database.migration_lock(connection, stream):
        migrate_stream(database, connection, stream, destination=revision, down=True, script=script)


def frozen_upgrade(stream: str) -> None:
    """A base revision's upgrade: the stream's migrations from before Alembic, bringing an older store up."""
    from alembic import context

    from db.migrations import apply_ledger
    from db.schemas import STREAMS

    attributes = context.config.attributes
    migrations = attributes.get("frozen", {}).get(stream) or STREAMS[stream]
    apply_ledger(attributes["database"], attributes["connection"], stream, list(migrations))


def frozen_downgrade(stream: str) -> None:
    """Irreversible: the frozen history has no downgrade (restore the store's backup instead)."""
    raise HistoryError(
        f"{stream}'s base revision is irreversible: its tables predate Alembic. Restore the store from the backup "
        "taken before the upgrade instead (docs/guide/data/backups.md)"
    )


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


def upgrade(database: Any, streams: Iterable[str]) -> dict[str, str]:
    """Bring each of a store's streams to its newest revision, in foreign-key order; gives the store's revisions."""
    from db.migrations import run
    from db.schemas import STREAMS
    from db.transfer import creation_order

    with database.connection() as connection:
        for stream in creation_order({name: len(STREAMS[name]) for name in streams}):
            run(database, connection, stream, STREAMS[stream])
    return current(database)


def current(database: Any) -> dict[str, str]:
    """The store's revisions, by stream."""
    script = scripts()
    with database.connection() as connection:
        found = recorded(connection)
    by_stream: dict[str, str] = {}
    for revision in found:
        for label in _labels(script, _script(script, revision)):
            by_stream[label] = revision
    return by_stream


def main(argv: list[str] | None = None) -> int:
    """`python -m db.alembic_history --check`: CI's check of the history's shape."""
    import argparse

    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="check the history's rules and list each stream's head")
    arguments = parser.parse_args(argv)
    if not arguments.check:
        parser.print_help()
        return 2
    try:
        found = check()
    except HistoryError as problem:
        print(f"alembic history: {problem}")
        return 1
    for stream, head in sorted(found.items()):
        print(f"{stream}: {head}")
    print(f"alembic history: {len(found)} streams, each linear")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
