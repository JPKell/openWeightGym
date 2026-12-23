"""Bring PostgreSQL stores' schemas up to date with their owner role (suite DATA-002).

The programs connect to a PostgreSQL store with a role that may read and write rows only (suite
DATA-001), so they cannot apply a migration. `owg restart` on a control node in Docker runs this first:
for each PostgreSQL store with a `migrate_dsn_file`, every stream its ledger records is brought to the
newest migration, connected as that file's role (the database owner). A store already current is left
untouched; SQLite stores are skipped, because their programs still migrate them as they open.

    python -m db.upgrade --config settings/weightroom.toml [--config ...]

A stream a store has never had is made by its program, so a release that adds one to a PostgreSQL store
says so in its notes.
"""

from __future__ import annotations

import argparse
import sys
import tomllib
from pathlib import Path
from typing import Any, Callable

from .config import DatabaseRegistry
from .database import Database, Store
from .migrations import run
from .schemas import STREAMS
from .transfer import creation_order


def owner(database: Database) -> Database | None:
    """The store as its migrate role opens it, or None if it has none."""
    store = database.store
    if store.engine != "postgresql" or not store.migrate_dsn_file:
        return None
    return Database(
        Store(store.name, "postgresql", dsn_file=store.migrate_dsn_file, display_name=store.display_name, options=dict(store.options))
    )


def upgrade_store(database: Database) -> dict[str, list[str]]:
    """Apply every pending migration of the streams the store's ledger names; gives what was applied."""
    applied: dict[str, list[str]] = {}
    with database.connection() as connection:
        ledger = dict(connection.execute("SELECT stream, MAX(version) FROM suite_schema_migrations GROUP BY stream").fetchall())
        connection.commit()
        unknown = sorted(set(ledger) - set(STREAMS))
        if unknown:
            raise RuntimeError(f"{database.store.name}: unknown schema streams {', '.join(unknown)}")
        for stream in creation_order({name: len(STREAMS[name]) for name in ledger}):
            pending = [migration.name for migration in STREAMS[stream] if migration.version > ledger[stream]]
            if pending:
                run(database, connection, stream, STREAMS[stream])
                connection.commit()
                applied[stream] = pending
    return applied


def upgrade(configs: list[Path], say: Callable[[str], None] = print) -> dict[str, Any]:
    """Upgrade every PostgreSQL store the settings files name with a migrate role."""
    report: dict[str, Any] = {}
    seen: set[tuple[str, str]] = set()
    for path in configs:
        told = tomllib.loads(path.read_text())
        registry = DatabaseRegistry.from_config(told.get("databases"), path.parent)
        for bound in registry.bound_stores():
            store = bound.database.store
            if store.engine != "postgresql" or (store.dsn_file, store.migrate_dsn_file) in seen:
                continue
            seen.add((store.dsn_file, store.migrate_dsn_file))
            target = owner(bound.database)
            if target is None:
                say(f"{bound.name}: no migrate_dsn_file; its programs must apply migrations themselves")
                report[bound.name] = "skipped"
                continue
            applied = upgrade_store(target)
            report[bound.name] = applied
            say(
                f"{bound.name}: "
                + ("; ".join(f"{stream} {', '.join(names)}" for stream, names in applied.items()) if applied else "current")
            )
    return report


def main(argv: list[str] | None = None) -> int:
    """Command line: upgrade the stores named by each --config."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--config", action="append", required=True, type=Path, help="a program's settings file")
    asked = parser.parse_args(argv)
    try:
        upgrade(asked.config)
    except Exception as problem:  # a short reason for the operator; DSNs are read from files, never echoed
        print(f"schema upgrade failed: {type(problem).__name__}: {str(problem)[:300]}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
