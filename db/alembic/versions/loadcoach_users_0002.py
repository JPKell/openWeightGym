"""loadcoach.users: passkeys and recovery codes (sign-on hardening, steps 4 and 5).

Revision ID: loadcoach_users_0002
Revises: loadcoach_users_0001

`passkeys` holds each account's public keys; `passkey_requests` the challenges given out and not yet answered;
`recovery_codes` the hashes of single-use codes. All belong to an account by its identity, which a rename keeps.
A revision on one stream's branch (ADR 0004).
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "loadcoach_users_0002"
down_revision = "loadcoach_users_0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Make the three tables."""
    op.create_table(
        "passkeys",
        sa.Column("id", sa.Text(), nullable=False),
        sa.Column("account", sa.Text(), nullable=False),
        sa.Column("domain", sa.Text(), nullable=False),
        sa.Column("public_key", sa.Text(), nullable=False),
        sa.Column("counter", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("created", sa.Double(), nullable=False),
        sa.Column("last_used", sa.Double(), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_passkeys"),
    )
    op.create_index("ix_passkeys_account", "passkeys", ["account"])
    op.create_table(
        "passkey_requests",
        sa.Column("hash", sa.Text(), nullable=False),
        sa.Column("purpose", sa.Text(), nullable=False),
        sa.Column("expires", sa.Double(), nullable=False),
        sa.PrimaryKeyConstraint("hash", name="pk_passkey_requests"),
    )
    op.create_table(
        "recovery_codes",
        sa.Column("hash", sa.Text(), nullable=False),
        sa.Column("account", sa.Text(), nullable=False),
        sa.PrimaryKeyConstraint("hash", name="pk_recovery_codes"),
    )
    op.create_index("ix_recovery_codes_account", "recovery_codes", ["account"])


def downgrade() -> None:
    """Undo: every passkey and recovery code is dropped; their owners sign in with a password and an authenticator."""
    op.drop_table("recovery_codes")
    op.drop_table("passkey_requests")
    op.drop_table("passkeys")
