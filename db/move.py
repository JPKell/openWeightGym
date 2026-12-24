"""The phase 8 move: one SQLite store into an empty PostgreSQL database, with SQLAlchemy, and proven.

`move` reads the source read-only in one snapshot and refuses a target that holds any table. It makes the
target's schema with Alembic (each of the source's streams at its newest revision) and copies every table in foreign-key
order in one transaction. It then checks from fresh connections that each table has the same row count and the
same SHA-256 over a canonical encoding of its rows, that the event log's hash chain is intact and anchored
where the source's is, that every identity continues past the source's high-water mark and that the schema
ledgers are equal. Any difference raises `MoveError` before the target is used; the source is never written.
Reports hold counts and digests, never a row.

    python -m db.move --source data/accounts.db --target-dsn-file FILE [--report FILE]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
import warnings
from pathlib import Path
from typing import Any, Callable

from sqlalchemy import Connection as SAConnection
from sqlalchemy import MetaData, Table, func, inspect, select, text
from sqlalchemy.exc import SAWarning
from sqlalchemy.dialects.postgresql import JSONB

from db.alembic_history import current, engine, heads, upgrade

BATCH = 2000


class MoveError(RuntimeError):
    """The move was refused, or the target did not prove equal to the source."""


def _no_duplicates(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    """A JSON object, refusing duplicate keys, which JSONB would silently drop."""
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise MoveError("A JSON value has duplicate keys, which PostgreSQL would not keep")
        result[key] = value
    return result


def _parsed(value: Any) -> Any:
    """A JSON column's value as data, whichever engine read it."""
    return json.loads(value, object_pairs_hook=_no_duplicates) if isinstance(value, (str, bytes)) else value


def canonical(values: list[Any], json_columns: list[bool]) -> bytes:
    """One row in a form both engines give the same bytes for: numbers by value, bytes as hex, JSON as data."""
    shown: list[Any] = []
    for value, is_json in zip(values, json_columns):
        if value is None:
            shown.append(None)
        elif is_json:
            shown.append({"json": _parsed(value)})
        elif isinstance(value, (bytes, bytearray, memoryview)):
            shown.append({"bytes": bytes(value).hex()})
        elif isinstance(value, bool):
            shown.append({"number": str(int(value))})
        elif isinstance(value, (int, float)):
            # SQLite gives 1.0 from a REAL column where PostgreSQL may give 1.
            shown.append({"number": str(int(value)) if float(value).is_integer() else repr(float(value))})
        else:
            shown.append(value)
    return json.dumps(shown, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False).encode()


def evidence(connection: SAConnection, metadata: MetaData, json_columns: dict[str, set[str]]) -> dict[str, dict[str, Any]]:
    """Each table's row count and the SHA-256 of its sorted row digests (order-free, duplicates counted)."""
    result = {}
    for table in sorted(metadata.tables.values(), key=lambda one: one.name):
        names = sorted(column.name for column in table.columns)
        flags = [name in json_columns.get(table.name, set()) for name in names]
        digests = sorted(
            hashlib.sha256(canonical(list(row), flags)).digest()
            for row in connection.execution_options(yield_per=5000).execute(select(*[table.c[name] for name in names]))
        )
        result[table.name] = {"rows": len(digests), "sha256": hashlib.sha256(b"".join(digests)).hexdigest()}
    return result


def chain(connection: SAConnection, tables: set[str]) -> dict[str, Any]:
    """The event log's hash chain, checked entry by entry: how many links and where it is anchored."""
    if "events" not in tables:
        return {"checked": 0, "anchor": None}
    from loadcoach.log import COLUMNS, chain_hash

    before, checked, anchor = None, 0, None
    quote = connection.dialect.identifier_preparer.quote_identifier
    columns = ", ".join(quote(name.strip().strip('"')) for name in COLUMNS.split(","))  # `user` is a keyword in PostgreSQL
    rows = connection.execution_options(yield_per=5000).execute(text(f"SELECT {columns} FROM events WHERE hash IS NOT NULL ORDER BY id"))
    for row in rows:
        if before is not None and chain_hash(before, tuple(row[1:-1])) != row[-1]:
            raise MoveError(f"The event hash chain is broken at entry {row[0]}")
        if anchor is None:
            anchor = row[0]
        else:
            checked += 1
        before = row[-1]
    return {"checked": checked, "anchor": anchor}


def high_water(connection: SAConnection) -> dict[str, int]:
    """SQLite's AUTOINCREMENT positions: an id once given out is never given again."""
    if not connection.execute(text("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'")).first():
        return {}
    return {name: int(seq) for name, seq in connection.execute(text("SELECT name, seq FROM sqlite_sequence"))}


def identities(connection: SAConnection, metadata: MetaData) -> dict[str, tuple[str, int]]:
    """Each target identity column and the next value its sequence will give."""
    found = {}
    for table in metadata.tables.values():
        for column in table.columns:
            if column.identity is not None:
                sequence = connection.execute(
                    text("SELECT pg_get_serial_sequence(:t, :c)"), {"t": f'public."{table.name}"', "c": column.name}
                ).scalar_one()
                last, called = connection.execute(text(f"SELECT last_value, is_called FROM {sequence}")).one()
                found[table.name] = (column.name, int(last) + 1 if called else int(last))
    return found


def _source(path: Path) -> Any:
    """The source store, opened read-only."""
    from db.database import Database

    if not path.is_file() or path.is_symlink():
        raise MoveError("The source must be an existing regular SQLite file")
    return Database.sqlite(path.resolve().as_uri() + "?mode=ro")


def _json_columns(metadata: MetaData) -> dict[str, set[str]]:
    """The target's JSONB columns, by table: their values are compared as data."""
    return {table.name: {column.name for column in table.columns if isinstance(column.type, JSONB)} for table in metadata.tables.values()}


def move(source_path: Path, target: Any, batch: int = BATCH, say: Callable[[str], None] = lambda _: None) -> dict[str, Any]:
    """Copy one SQLite store into the empty PostgreSQL `target` and prove it; gives the report."""
    from db.connection import Connection
    from db.transfer import schema_streams

    if target.engine != "postgresql":
        raise MoveError("The target must be a PostgreSQL store")
    started = time.monotonic()
    source = _source(source_path)
    reader = engine(source, uri=True)
    report: dict[str, Any] = {"source": source_path.name, "state": "checking"}
    with reader.connect() as original:
        original.exec_driver_sql("BEGIN")  # one snapshot of the whole store
        streams: dict[str, int] = schema_streams(Connection(source, original.connection.dbapi_connection))  # type: ignore[no-untyped-call]
        if original.exec_driver_sql("PRAGMA integrity_check").scalar() != "ok":
            raise MoveError("The source fails SQLite's integrity check")
        if original.exec_driver_sql("PRAGMA foreign_key_check").first():
            raise MoveError("The source has rows whose foreign keys point nowhere")
        held = MetaData()
        with warnings.catch_warnings():  # the source is only read: an expression index it cannot describe is no loss
            warnings.filterwarnings("ignore", "Skipped unsupported reflection of expression-based index", SAWarning)
            held.reflect(original)
        if "alembic_version" in held.tables:  # Alembic gives the target its own
            held.remove(held.tables["alembic_version"])
        names = set(held.tables)
        say(f"{source_path.name}: {len(names)} tables, streams {', '.join(sorted(streams))}")
        with engine(target).connect() as destination:
            # An extension's own objects do not count: the suite's template gives every database
            # pg_stat_statements, whose two views live in public.
            present = destination.execute(
                text(
                    "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
                    "WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'f', 'S', 'v', 'm') AND NOT EXISTS "
                    "(SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')"
                )
            ).scalar_one()
            if present:
                raise MoveError("The target must be empty: it already holds tables, views or sequences")
        upgrade(target, streams)
        made = MetaData()
        with engine(target).connect() as destination:
            made.reflect(destination)
        made.remove(made.tables["alembic_version"])
        if set(made.tables) != names:
            raise MoveError("Alembic made different tables from the source's: " + ", ".join(sorted(set(made.tables) ^ names)))
        for name in names:
            if {c.name for c in held.tables[name].columns} != {c.name for c in made.tables[name].columns}:
                raise MoveError(f"Alembic made {name} with different columns from the source's")
        json_columns = _json_columns(made)
        report["chain"] = chain(original, names)
        report["before"] = evidence(original, held, json_columns)
        water = high_water(original)
        say(f"{source_path.name}: source counted and hashed, chain {report['chain']['checked']} links")
        report["state"] = "copying"
        with engine(target).connect() as destination, destination.begin():
            destination.exec_driver_sql("SET CONSTRAINTS ALL DEFERRED")
            for table in reversed(made.sorted_tables):
                destination.execute(table.delete())  # a migration's seed rows (sso_console): the source's replace them
            for table in made.sorted_tables:
                copied = _copy(original, held.tables[table.name], destination, table, json_columns[table.name], batch)
                say(f"  {table.name}: {copied:,} rows")
            for name, (column, _) in identities(destination, made).items():
                highest = destination.execute(select(func.max(made.tables[name].c[column]))).scalar() or 0
                value = max(int(highest), water.get(name, 0))
                destination.execute(text("SELECT setval(pg_get_serial_sequence(:t, :c), :v, :called)"),
                                    {"t": f'public."{name}"', "c": column, "v": max(value, 1), "called": value > 0})  # fmt: skip
        report["state"] = "verifying"
        with engine(target).connect() as restored:
            restored.exec_driver_sql("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
            report["after"] = evidence(restored, made, json_columns)
            if report["after"] != report["before"]:
                wrong = sorted(name for name in names if report["after"].get(name) != report["before"].get(name))
                raise MoveError("Row counts or content differ in " + ", ".join(wrong))
            if chain(restored, names) != report["chain"]:
                raise MoveError("The target's event chain differs from the source's")
            for name, (_, following) in identities(restored, made).items():
                highest = restored.execute(select(func.max(made.tables[name].c[identities_column(made, name)]))).scalar() or 0
                if following <= max(int(highest), water.get(name, 0)):
                    raise MoveError(f"{name}'s identity would give an id already used")
            ledger = "SELECT stream, version, name FROM suite_schema_migrations ORDER BY stream, version"
            if list(restored.exec_driver_sql(ledger)) != list(original.exec_driver_sql(ledger)):
                raise MoveError("The schema ledgers differ")
    newest = heads()
    if current(target) != {stream: newest[stream] for stream in streams}:
        raise MoveError("The target's streams are not all at their newest Alembic revisions")
    report.update(state="verified", streams=streams, high_water=water, seconds=round(time.monotonic() - started, 1))
    return report


def identities_column(metadata: MetaData, name: str) -> str:
    """The identity column of one table."""
    return next(column.name for column in metadata.tables[name].columns if column.identity is not None)


def _copy(original: SAConnection, held: Table, destination: SAConnection, table: Table, json_columns: set[str], batch: int) -> int:
    """Every row of one table, in key order, in batches; gives how many."""
    order = [held.c[column.name] for column in table.primary_key.columns] or [held.c[column.name] for column in table.columns]
    names = [column.name for column in table.columns]
    rows = original.execution_options(yield_per=batch).execute(select(*[held.c[name] for name in names]).order_by(*order))
    count = 0
    for part in rows.partitions(batch):
        values = [
            {name: (_parsed(value) if name in json_columns and value is not None else bytes(value) if isinstance(value, memoryview) else value)
             for name, value in zip(names, row)}
            for row in part
        ]  # fmt: skip
        destination.execute(table.insert(), values)
        count += len(values)
    return count


def main() -> int:
    """The command line: one store, a report on success, the reason on failure."""
    from db.database import Database

    parser = argparse.ArgumentParser(description="Move one SQLite store into an empty PostgreSQL database and prove it.")
    parser.add_argument("--source", required=True, type=Path, help="the store's SQLite file (read only)")
    parser.add_argument("--target-dsn-file", required=True, help="owner-only file with the target's DSN")
    parser.add_argument("--report", type=Path, help="where to write the report (JSON)")
    asked = parser.parse_args()
    try:
        report = move(asked.source, Database.postgresql(asked.target_dsn_file, asked.source.stem, asked.source.stem), say=print)
    except MoveError as problem:
        print(f"Refused: {problem}", file=sys.stderr)
        return 1
    if asked.report:
        asked.report.write_text(json.dumps(report, indent=1, sort_keys=True))
    print(f"{asked.source.name}: verified, {sum(t['rows'] for t in report['after'].values()):,} rows in {report['seconds']} s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
