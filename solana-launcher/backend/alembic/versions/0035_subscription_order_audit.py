"""Persist append-only audit facts for privileged subscription recovery."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0035_subscription_order_audit"
down_revision = "0034_payment_chain_pos"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "subscription_order_audit_events",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("order_payload", sa.String(128), nullable=False),
        sa.Column("event_type", sa.String(48), nullable=False),
        sa.Column("actor", sa.String(64), nullable=False),
        sa.Column("payment_signature", sa.String(128), nullable=True),
        sa.Column("block_time", sa.BigInteger(), nullable=True),
        sa.Column("slot", sa.BigInteger(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.ForeignKeyConstraint(
            ["order_payload"],
            ["subscription_orders.payload"],
            ondelete="RESTRICT",
        ),
    )
    op.create_index(
        "ix_subscription_order_audit_payload_created",
        "subscription_order_audit_events",
        ["order_payload", "created_at"],
    )


def downgrade() -> None:
    rows = op.get_bind().execute(
        sa.text("SELECT 1 FROM subscription_order_audit_events LIMIT 1")
    ).first()
    if rows is not None:
        raise RuntimeError(
            "Subscription audit history exists; archive it before downgrade"
        )
    op.drop_index(
        "ix_subscription_order_audit_payload_created",
        table_name="subscription_order_audit_events",
    )
    op.drop_table("subscription_order_audit_events")
