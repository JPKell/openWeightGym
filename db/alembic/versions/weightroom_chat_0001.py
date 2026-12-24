"""weightroom.chat: the stream's 7 migrations from before Alembic, frozen (ADR 0004).

Revision ID: weightroom_chat_0001
Revises:

A store from before Alembic is brought up to version 7 and stamped; a new store is made the same way.
Later changes to these tables are revisions on the `weightroom.chat` branch.
"""

from __future__ import annotations

from db.alembic_history import frozen_downgrade, frozen_upgrade

revision = "weightroom_chat_0001"
down_revision = None
branch_labels = ("weightroom.chat",)
depends_on = None
FROZEN_VERSIONS = 7


def upgrade() -> None:
    """Apply the frozen migrations the store lacks."""
    frozen_upgrade("weightroom.chat")


def downgrade() -> None:
    """Irreversible: restore the store's backup instead."""
    frozen_downgrade("weightroom.chat")
