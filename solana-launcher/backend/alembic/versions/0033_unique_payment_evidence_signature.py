"""Prevent one Solana signature from being recorded against multiple orders."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0033_unique_payment_evidence_signature"
down_revision = "0032_payment_evidence"
branch_labels = None
depends_on = None


def upgrade() -> None:
    duplicates = op.get_bind().execute(sa.text(
        "SELECT payment_signature FROM subscription_payment_evidence "
        "GROUP BY payment_signature HAVING COUNT(DISTINCT order_payload) > 1 LIMIT 1"
    )).first()
    if duplicates is not None:
        raise RuntimeError(
            "Conflicting payment evidence exists for one signature; reconcile records "
            "before applying the unique signature constraint"
        )
    op.create_index(
        "uq_subscription_payment_evidence_signature",
        "subscription_payment_evidence",
        ["payment_signature"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index(
        "uq_subscription_payment_evidence_signature",
        table_name="subscription_payment_evidence",
    )
