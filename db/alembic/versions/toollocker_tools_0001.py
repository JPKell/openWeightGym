"""toollocker.tools: the stream's 1 migration from before Alembic, frozen (ADR 0004).

Revision ID: toollocker_tools_0001
Revises:

A store from before Alembic is brought up to version 1 and stamped; a new store is made the same way.
Later changes to these tables are revisions on the `toollocker.tools` branch.
"""

from __future__ import annotations

from db.alembic_history import frozen_downgrade, frozen_upgrade

revision = "toollocker_tools_0001"
down_revision = None
branch_labels = ("toollocker.tools",)
depends_on = None
FROZEN_VERSIONS = 1


def upgrade() -> None:
    """Apply the frozen migrations the store lacks."""
    frozen_upgrade("toollocker.tools")


def downgrade() -> None:
    """Irreversible: restore the store's backup instead."""
    frozen_downgrade("toollocker.tools")
