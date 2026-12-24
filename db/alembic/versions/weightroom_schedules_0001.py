"""weightroom.schedules: the stream's 3 migrations from before Alembic, frozen (ADR 0004).

Revision ID: weightroom_schedules_0001
Revises:

A store from before Alembic is brought up to version 3 and stamped; a new store is made the same way.
Later changes to these tables are revisions on the `weightroom.schedules` branch.
"""

from __future__ import annotations

from db.alembic_history import frozen_downgrade, frozen_upgrade

revision = "weightroom_schedules_0001"
down_revision = None
branch_labels = ("weightroom.schedules",)
depends_on = None
FROZEN_VERSIONS = 3


def upgrade() -> None:
    """Apply the frozen migrations the store lacks."""
    frozen_upgrade("weightroom.schedules")


def downgrade() -> None:
    """Irreversible: restore the store's backup instead."""
    frozen_downgrade("weightroom.schedules")
