"""loadcoach.role_evidence: the stream's 1 migration from before Alembic, frozen (ADR 0004).

Revision ID: loadcoach_role_evidence_0001
Revises:

A store from before Alembic is brought up to version 1 and stamped; a new store is made the same way.
Later changes to these tables are revisions on the `loadcoach.role_evidence` branch.
"""

from __future__ import annotations

from db.alembic_history import frozen_downgrade, frozen_upgrade

revision = "loadcoach_role_evidence_0001"
down_revision = None
branch_labels = ("loadcoach.role_evidence",)
depends_on = None
FROZEN_VERSIONS = 1


def upgrade() -> None:
    """Apply the frozen migrations the store lacks."""
    frozen_upgrade("loadcoach.role_evidence")


def downgrade() -> None:
    """Irreversible: restore the store's backup instead."""
    frozen_downgrade("loadcoach.role_evidence")
