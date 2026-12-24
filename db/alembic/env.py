"""Alembic's environment for one openWeightGym store (ADR 0004).

Migrations run in-process: `db.migrations.run` (when a component opens its store) and
`python -m db.upgrade` (the front's migrate role) hand Alembic the store's open connection through
`config.attributes`. The `alembic` command is for the history itself (`alembic heads`,
`alembic history`, `alembic revision --head STREAM@head -m ...`), never for running migrations.
"""

from __future__ import annotations

from alembic import context

connection = context.config.attributes.get("connection")
if connection is None:
    raise SystemExit("openWeightGym migrates its stores itself: run python -m db.upgrade, or start the service")
context.configure(connection=connection, target_metadata=None, version_table="alembic_version")
with context.begin_transaction():
    context.run_migrations()
