"""Writes `db/models.py`: SQLAlchemy 2 tables for the front's stores, reflected from PostgreSQL (phase 8).

Each store is made empty on PostgreSQL by Alembic (each of its streams to its newest revision), reflected,
and rendered as plain `Table` definitions. `scripts/sqlalchemy-models.py` writes the module; a test makes
it again and compares, so the models are always today's schema.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import CheckConstraint, Column, ForeignKeyConstraint, Integer, MetaData, PrimaryKeyConstraint, Table, UniqueConstraint

# The front's stores and the schema streams each one holds (k-srv's ledgers, 2026-12-22). Versions are
# always the newest: a move refuses a store whose services have not upgraded it.
FRONT_STORES: dict[str, tuple[str, ...]] = {
    "accounts": (
        "components.versions", "loadcoach.batches", "loadcoach.groups", "loadcoach.log", "loadcoach.outside",
        "loadcoach.schedules", "loadcoach.settings", "loadcoach.telephone", "loadcoach.users", "mirrorwall.front",
        "soundroom.front", "toollocker.tools", "turnstile.benchmark_tasks", "turnstile.installations",
        "suite.outbox", "turnstile.responses", "turnstile.sso", "weightroom.docs_gaps", "weightroom.extractions",
    ),
    "alerts": ("weightroom.alerts",),
    "benchmarks": ("weightroom.benchmarks",),
    "chat": ("weightroom.chat",),
    "plugins": ("weightroom.plugins",),
    "roles": ("loadcoach.reliability", "loadcoach.role_evidence", "loadcoach.roles", "weightroom.model_locations"),
    "schedules": ("weightroom.schedules",),
}  # fmt: skip

# A compute node's own SQLite stores and their streams (jpk-main's ledgers, 2026-12-24). They have no
# SQLAlchemy models: only Alembic's history covers them (ADR 0002, ADR 0004).
NODE_STORES: dict[str, tuple[str, ...]] = {
    "loadcoach": (
        "components.versions", "loadcoach.batches", "loadcoach.log", "loadcoach.models", "loadcoach.schedules",
        "loadcoach.settings", "loadcoach.tasks",
    ),
    "spotter": ("spotter.history",),
}  # fmt: skip

HEADER = '''"""SQLAlchemy 2 tables of the front's stores, as PostgreSQL holds them (generated: do not edit).

Made by scripts/sqlalchemy-models.py from Alembic: each store's streams (db/models_source.py lists them)
at their newest revisions. tests/test_alembic_history.py fails when this file is not current.
"""

from sqlalchemy import (
    BIGINT,
    INTEGER,
    TEXT,
    TIMESTAMP,
    VARCHAR,
    CheckConstraint,
    Column,
    ForeignKeyConstraint,
    Identity,
    Index,
    MetaData,
    PrimaryKeyConstraint,
    Table,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import BYTEA, DOUBLE_PRECISION, JSONB
'''


def streams(store: str) -> dict[str, int]:
    """The store's streams at their newest versions (a front store, or a node's `loadcoach` or `spotter`)."""
    from db.schemas import STREAMS

    return {name: len(STREAMS[name]) for name in {**FRONT_STORES, **NODE_STORES}[store]}


def reflected(database: Any) -> MetaData:
    """Every table of one store, as SQLAlchemy reads it from the database."""
    from db.alembic_history import engine

    metadata = MetaData()
    with engine(database).connect() as connection:
        metadata.reflect(connection)
    return metadata


def _type(kind: Any) -> str:
    """A column type as the generated module spells it."""
    shown = repr(kind)
    return {"DOUBLE_PRECISION(precision=53)": "DOUBLE_PRECISION(precision=53)", "JSONB(astext_type=Text())": "JSONB()"}.get(shown, shown)


def _column(column: Column[Any]) -> str:
    """One `Column(...)`."""
    parts = [repr(column.name), _type(column.type)]
    if column.identity is not None:
        identity = column.identity
        fields = {"always": identity.always, "start": identity.start, "increment": identity.increment,
                  "minvalue": identity.minvalue, "maxvalue": identity.maxvalue, "cycle": identity.cycle, "cache": identity.cache}  # fmt: skip
        parts.append("Identity(" + ", ".join(f"{key}={value!r}" for key, value in fields.items() if value is not None) + ")")
    elif column.server_default is not None:
        parts.append(f"server_default=text({str(getattr(column.server_default, 'arg', column.server_default))!r})")
    elif column.primary_key and column.type._type_affinity is not None and issubclass(column.type._type_affinity, Integer):
        parts.append("autoincrement=False")  # no sequence behind it: create_all would make it SERIAL
    parts.append(f"nullable={column.nullable!r}")
    return "Column(" + ", ".join(parts) + ")"


def _constraints(table: Table) -> list[str]:
    """The table's keys and checks, sorted by name."""
    shown = []
    for constraint in table.constraints:
        name = f", name={constraint.name!r}" if constraint.name else ""
        if isinstance(constraint, PrimaryKeyConstraint):
            if constraint.columns:
                shown.append((0, f"PrimaryKeyConstraint({', '.join(repr(c.name) for c in constraint.columns)}{name})"))
        elif isinstance(constraint, ForeignKeyConstraint):
            local = [element.parent.name for element in constraint.elements]
            remote = [element.target_fullname for element in constraint.elements]
            extra = "".join(
                f", {key}={value!r}" for key, value in (("ondelete", constraint.ondelete), ("onupdate", constraint.onupdate)) if value
            )
            if constraint.deferrable:
                extra += f", deferrable=True, initially={constraint.initially!r}"
            shown.append((1, f"ForeignKeyConstraint({local!r}, {remote!r}{name}{extra})"))
        elif isinstance(constraint, UniqueConstraint):
            shown.append((2, f"UniqueConstraint({', '.join(repr(c.name) for c in constraint.columns)}{name})"))
        elif isinstance(constraint, CheckConstraint):
            shown.append((3, f"CheckConstraint({str(constraint.sqltext)!r}{name})"))
    return [text for _, text in sorted(shown)]


def _indexes(table: Table) -> list[str]:
    """The table's indexes, sorted by name."""
    shown = []
    for index in sorted(table.indexes, key=lambda one: one.name or ""):
        parts = [repr(index.name)]
        for expression in index.expressions:
            parts.append(repr(expression.name) if isinstance(expression, Column) else f"text({str(expression)!r})")
        if index.unique:
            parts.append("unique=True")
        options = index.dialect_options["postgresql"]
        if options.get("where") is not None:
            parts.append(f"postgresql_where=text({str(options['where'])!r})")
        if options.get("using") not in (None, False, "btree"):
            parts.append(f"postgresql_using={options['using']!r}")
        shown.append("Index(" + ", ".join(parts) + ")")
    return shown


def render(stores: dict[str, MetaData]) -> str:
    """The whole generated module."""
    lines = [HEADER]
    for store, metadata in stores.items():
        name = store.upper()
        lines.append(f"\n{name} = MetaData()\n")
        for table in sorted(metadata.tables.values(), key=lambda one: one.name):
            inner = [_column(column) for column in table.columns] + _constraints(table) + _indexes(table)
            lines.append(f"Table(\n    {table.name!r},\n    {name},\n" + "".join(f"    {item},\n" for item in inner) + ")\n")
    lines.append("\nSTORES = {" + ", ".join(f"{store!r}: {store.upper()}" for store in stores) + "}\n")
    return "".join(lines)


def generate(database_for: Any) -> str:
    """The module, from an empty PostgreSQL database per store that `database_for(store)` gives."""
    from db.alembic_history import upgrade

    made = {}
    for store in FRONT_STORES:
        database = database_for(store)
        upgrade(database, streams(store))
        made[store] = reflected(database)
        made[store].remove(made[store].tables["alembic_version"])
    return render(made)
