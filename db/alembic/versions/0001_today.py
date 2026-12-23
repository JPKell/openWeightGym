"""Today's schema exactly: the store's own schema streams, through openWeightGym's migrations.

Revision ID: 0001
Revises:

The store's streams and versions come from its source ledger (`config.attributes["streams"]`), so
the tables, indexes, seeds and `suite_schema_migrations` ledger are the ones the services make and
check at startup. Later revisions change the schema with Alembic operations.
"""

from __future__ import annotations

from alembic import context, op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Create the store's tables by running its migration streams in foreign-key order."""
    from db.connection import Connection
    from db.transfer import create_schema

    attributes = context.config.attributes
    raw = op.get_bind().connection.dbapi_connection
    create_schema(attributes["database"], Connection(attributes["database"], raw), attributes["streams"])  # type: ignore[no-untyped-call]
