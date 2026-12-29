"""Persist an account auth generation so restoring never revives old tokens."""

import sqlalchemy as sa
from alembic import op

revision = "0037_user_auth_generation"
down_revision = "0035_subscription_order_audit"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("auth_generation", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
    )


def downgrade() -> None:
    # Preserve the revocation guarantee: dropping a used generation would make
    # previously issued tokens valid for restored accounts on an older backend.
    if op.get_bind().execute(
        sa.text("SELECT 1 FROM users WHERE auth_generation <> 0 LIMIT 1")
    ).first():
        raise RuntimeError("Account revocations exist; do not downgrade authentication schema")
    op.drop_column("users", "auth_generation")
