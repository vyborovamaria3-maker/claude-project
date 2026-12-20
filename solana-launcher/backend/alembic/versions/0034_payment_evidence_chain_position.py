"""Store finalized Solana transaction position for payment reconciliation."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0034_payment_evidence_chain_position"
down_revision = "0033_unique_payment_evidence_signature"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "subscription_payment_evidence",
        sa.Column("block_time", sa.BigInteger(), nullable=True),
    )
    op.add_column(
        "subscription_payment_evidence",
        sa.Column("slot", sa.BigInteger(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("subscription_payment_evidence", "slot")
    op.drop_column("subscription_payment_evidence", "block_time")
