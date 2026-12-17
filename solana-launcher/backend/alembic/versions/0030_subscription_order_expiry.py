"""add expiry to subscription checkout orders"""

from __future__ import annotations

from datetime import UTC, timedelta

import sqlalchemy as sa
from alembic import op

revision = "0030_subscription_order_expiry"
down_revision = "0029_tg_dataset_ckpt"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "subscription_orders",
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
    )

    connection = op.get_bind()
    rows = connection.execute(
        sa.text("SELECT payload, created_at FROM subscription_orders WHERE expires_at IS NULL")
    ).fetchall()
    for payload, created_at in rows:
        if isinstance(created_at, str):
            from datetime import datetime

            created_at = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
        if created_at.tzinfo is None:
            created_at = created_at.replace(tzinfo=UTC)
        connection.execute(
            sa.text("UPDATE subscription_orders SET expires_at = :expires_at WHERE payload = :payload"),
            {"expires_at": created_at + timedelta(minutes=30), "payload": payload},
        )

    op.alter_column("subscription_orders", "expires_at", nullable=False)
    op.create_index(
        "ix_subscription_orders_status_expires_at",
        "subscription_orders",
        ["status", "expires_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_subscription_orders_status_expires_at", table_name="subscription_orders")
    op.drop_column("subscription_orders", "expires_at")
