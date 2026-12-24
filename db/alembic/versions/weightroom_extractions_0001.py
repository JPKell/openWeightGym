"""weightroom.extractions: the stream's 2 migrations from before Alembic, frozen (ADR 0004).

Revision ID: weightroom_extractions_0001
Revises:

A store from before Alembic is brought up to version 2 and stamped; a new store is made the same way.
Later changes to these tables are revisions on the `weightroom.extractions` branch.
"""

from __future__ import annotations

from db.alembic_history import frozen_downgrade, frozen_upgrade

revision = "weightroom_extractions_0001"
down_revision = None
branch_labels = ("weightroom.extractions",)
depends_on = None
FROZEN_VERSIONS = 2


def upgrade() -> None:
    """Apply the frozen migrations the store lacks."""
    frozen_upgrade("weightroom.extractions")


def downgrade() -> None:
    """Irreversible: restore the store's backup instead."""
    frozen_downgrade("weightroom.extractions")
