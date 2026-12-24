"""turnstile.responses: the stream's 5 migrations from before Alembic, frozen (ADR 0004).

Revision ID: turnstile_responses_0001
Revises:

A store from before Alembic is brought up to version 5 and stamped; a new store is made the same way.
Later changes to these tables are revisions on the `turnstile.responses` branch.
"""

from __future__ import annotations

from db.alembic_history import frozen_downgrade, frozen_upgrade

revision = "turnstile_responses_0001"
down_revision = None
branch_labels = ("turnstile.responses",)
depends_on = None
FROZEN_VERSIONS = 5


def upgrade() -> None:
    """Apply the frozen migrations the store lacks."""
    frozen_upgrade("turnstile.responses")


def downgrade() -> None:
    """Irreversible: restore the store's backup instead."""
    frozen_downgrade("turnstile.responses")
