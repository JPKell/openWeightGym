"""soundroom.front: the stream's 6 migrations from before Alembic, frozen (ADR 0004).

Revision ID: soundroom_front_0001
Revises:

A store from before Alembic is brought up to version 6 and stamped; a new store is made the same way.
Later changes to these tables are revisions on the `soundroom.front` branch.
"""

from __future__ import annotations

from db.alembic_history import frozen_downgrade, frozen_upgrade

revision = "soundroom_front_0001"
down_revision = None
branch_labels = ("soundroom.front",)
depends_on = None
FROZEN_VERSIONS = 6


def upgrade() -> None:
    """Apply the frozen migrations the store lacks."""
    frozen_upgrade("soundroom.front")


def downgrade() -> None:
    """Irreversible: restore the store's backup instead."""
    frozen_downgrade("soundroom.front")
