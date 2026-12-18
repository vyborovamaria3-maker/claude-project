"""Persist checkout payment evidence without granting access."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0032_payment_evidence"
down_revision = "0031_demo_reservation_retry"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "subscription_payment_evidence",
        sa.Column("order_payload", sa.String(128), nullable=False),
        sa.Column("payment_signature", sa.String(128), nullable=False),
        sa.Column("observed_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["order_payload"], ["subscription_orders.payload"], ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("order_payload", "payment_signature"),
    )
    op.create_index(
        "ix_subscription_payment_evidence_signature",
        "subscription_payment_evidence", ["payment_signature"],
    )
    op.create_index(
        "ix_subscription_payment_evidence_observed_at",
        "subscription_payment_evidence", ["observed_at"],
    )


def downgrade() -> None:
    rows = op.get_bind().execute(sa.text(
        "SELECT 1 FROM subscription_payment_evidence LIMIT 1"
    )).first()
    if rows is not None:
        raise RuntimeError("Payment evidence exists; archive and reconcile before downgrade")
    op.drop_table("subscription_payment_evidence")
