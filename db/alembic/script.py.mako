"""${message}

Revision ID: ${up_revision}
Revises: ${down_revision | comma,n}

A revision on one stream's branch (ADR 0004). `op.get_bind().dialect.name` is `sqlite` on compute
nodes and `postgresql` on the front: write the change for both (SQLite alters tables through
`op.batch_alter_table`). The store's `Database` is `context.config.attributes["database"]`.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = ${repr(up_revision)}
down_revision = ${repr(down_revision)}
branch_labels = ${repr(branch_labels)}
depends_on = ${repr(depends_on)}


def upgrade() -> None:
    """${message}"""
    ${upgrades if upgrades else "pass"}


def downgrade() -> None:
    """Undo: ${message} (or raise, with a note on restoring the store's backup, if it cannot be undone)."""
    ${downgrades if downgrades else "pass"}
