"""turnstile.benchmark_tasks: the stream's 4 migrations from before Alembic, frozen (ADR 0004).

Revision ID: turnstile_benchmark_tasks_0001
Revises:

A store from before Alembic is brought up to version 4 and stamped; a new store is made the same way.
Later changes to these tables are revisions on the `turnstile.benchmark_tasks` branch.
"""

from __future__ import annotations

from db.alembic_history import frozen_downgrade, frozen_upgrade

revision = "turnstile_benchmark_tasks_0001"
down_revision = None
branch_labels = ("turnstile.benchmark_tasks",)
depends_on = None
FROZEN_VERSIONS = 4


def upgrade() -> None:
    """Apply the frozen migrations the store lacks."""
    frozen_upgrade("turnstile.benchmark_tasks")


def downgrade() -> None:
    """Irreversible: restore the store's backup instead."""
    frozen_downgrade("turnstile.benchmark_tasks")
