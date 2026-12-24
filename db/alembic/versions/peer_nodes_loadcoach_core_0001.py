"""peer_nodes.loadcoach.core: the stream's 1 migration from before Alembic, frozen (ADR 0004).

Revision ID: peer_nodes_loadcoach_core_0001
Revises:

A store from before Alembic is brought up to version 1 and stamped; a new store is made the same way.
Later changes to these tables are revisions on the `peer_nodes.loadcoach.core` branch.
"""

from __future__ import annotations

from db.alembic_history import frozen_downgrade, frozen_upgrade

revision = "peer_nodes_loadcoach_core_0001"
down_revision = None
branch_labels = ("peer_nodes.loadcoach.core",)
depends_on = None
FROZEN_VERSIONS = 1


def upgrade() -> None:
    """Apply the frozen migrations the store lacks."""
    frozen_upgrade("peer_nodes.loadcoach.core")


def downgrade() -> None:
    """Irreversible: restore the store's backup instead."""
    frozen_downgrade("peer_nodes.loadcoach.core")
