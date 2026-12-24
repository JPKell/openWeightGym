"""turnstile.sso: the console's own OAuth client keeps its secret (phase 10).

Revision ID: turnstile_sso_0002
Revises: turnstile_sso_0001

The console's row in `sso_console` gains `secret`: the hash of its client secret, empty until Weight Room asks for one
(`POST /owg/sso/console/client`). A revision on one stream's branch (ADR 0004).
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "turnstile_sso_0002"
down_revision = "turnstile_sso_0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """The console's row keeps its client secret's hash."""
    with op.batch_alter_table("sso_console") as table:
        table.add_column(sa.Column("secret", sa.Text(), nullable=True))


def downgrade() -> None:
    """Undo: the console's client secret is dropped, and the console signs in at its own form again."""
    with op.batch_alter_table("sso_console") as table:
        table.drop_column("secret")
