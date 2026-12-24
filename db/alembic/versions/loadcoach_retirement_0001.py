"""loadcoach.retirement: the stream's 1 migration from before Alembic, frozen (ADR 0004).

Revision ID: loadcoach_retirement_0001
Revises:

A store from before Alembic is brought up to version 1 and stamped; a new store is made the same way.
Later changes to these tables are revisions on the `loadcoach.retirement` branch.
"""

from __future__ import annotations

from db.alembic_history import frozen_downgrade, frozen_upgrade

revision = "loadcoach_retirement_0001"
down_revision = None
branch_labels = ("loadcoach.retirement",)
depends_on = None
FROZEN_VERSIONS = 1


def upgrade() -> None:
    """Apply the frozen migrations the store lacks."""
    frozen_upgrade("loadcoach.retirement")


def downgrade() -> None:
    """Irreversible: restore the store's backup instead."""
    frozen_downgrade("loadcoach.retirement")
