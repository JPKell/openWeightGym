"""Alembic's environment for one openWeightGym store (migration plan phase 8).

There is no alembic.ini and no URL: `db.alembic_history.upgrade` hands Alembic an open SQLAlchemy
connection to the store, the store's `Database` and the schema streams it holds, through
`config.attributes`. Each store keeps its own `alembic_version` table.
"""

from __future__ import annotations

from alembic import context

connection = context.config.attributes["connection"]
context.configure(connection=connection, target_metadata=None, version_table="alembic_version")
with context.begin_transaction():
    context.run_migrations()
