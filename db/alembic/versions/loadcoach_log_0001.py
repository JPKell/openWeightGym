"""loadcoach.log: the stream's 14 migrations from before Alembic, frozen (ADR 0004).

Revision ID: loadcoach_log_0001
Revises:

A store from before Alembic is brought up to version 14 and stamped; a new store is made the same way.
Later changes to these tables are revisions on the `loadcoach.log` branch.
"""

from __future__ import annotations

from db.alembic_history import frozen_downgrade, frozen_upgrade

revision = "loadcoach_log_0001"
down_revision = None
branch_labels = ("loadcoach.log",)
depends_on = None
FROZEN_VERSIONS = 14


def upgrade() -> None:
    """Apply the frozen migrations the store lacks."""
    frozen_upgrade("loadcoach.log")


def downgrade() -> None:
    """Irreversible: restore the store's backup instead."""
    frozen_downgrade("loadcoach.log")
