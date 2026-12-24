"""turnstile.sso: the console's suite-auth sessions (phase 10).

Revision ID: turnstile_sso_0003
Revises: turnstile_sso_0002

`suite_sessions` is suite-auth's server-side session table (AUTH-005), exactly as its `SessionRow` declares it in
suite-auth 0.2.0: the console's `__Host-session` cookie holds a random id whose hash is `id_hash`; the person's
tokens are sealed with keys derived from the console's session secret. It is in the accounts store, beside the
shared sign-ins it stands on (owner's decision 2026-12-24). A revision on one stream's branch (ADR 0004).
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "turnstile_sso_0003"
down_revision = "turnstile_sso_0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """The console's suite-auth sessions, as suite-auth 0.2.0 declares them."""
    op.create_table(
        "suite_sessions",
        sa.Column("id_hash", sa.String(64), nullable=False),
        sa.Column("sub", sa.String(255), nullable=False),
        sa.Column("claims", sa.JSON().with_variant(JSONB(), "postgresql"), nullable=False),
        sa.Column("tokens", sa.Text(), nullable=False),
        sa.Column("csrf", sa.String(64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_seen", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id_hash", name="pk_suite_sessions"),
    )
    op.create_index("ix_suite_sessions_sub", "suite_sessions", ["sub"])


def downgrade() -> None:
    """Undo: the console's sessions are dropped; everyone signed in to the console signs in again."""
    op.drop_index("ix_suite_sessions_sub", table_name="suite_sessions")
    op.drop_table("suite_sessions")
