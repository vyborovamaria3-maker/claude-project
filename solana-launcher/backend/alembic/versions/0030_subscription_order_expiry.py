"""add expiry to subscription checkout orders"""

from __future__ import annotations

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
    # Backfill from the original creation time, not the migration time.
    # Retain a database default so older writers that omit the new column
    # can still insert during a controlled schema-first deployment.
    if connection.dialect.name == "postgresql":
        connection.execute(sa.text(
            "UPDATE subscription_orders SET expires_at = created_at + INTERVAL '30 minutes' "
            "WHERE expires_at IS NULL"
        ))
        op.alter_column(
            "subscription_orders", "expires_at",
            existing_type=sa.DateTime(timezone=True),
            nullable=False, server_default=sa.text("CURRENT_TIMESTAMP + INTERVAL '30 minutes'"),
        )
    elif connection.dialect.name == "sqlite":
        connection.execute(sa.text(
            "UPDATE subscription_orders SET expires_at = datetime(created_at, '+30 minutes') "
            "WHERE expires_at IS NULL"
        ))
        with op.batch_alter_table("subscription_orders") as batch:
            batch.alter_column(
                "expires_at", existing_type=sa.DateTime(timezone=True),
                nullable=False, server_default=sa.text("(datetime('now', '+30 minutes'))"),
            )
    else:
        raise RuntimeError("Unsupported subscription migration database dialect")
    op.create_index(
        "ix_subscription_orders_status_expires_at",
        "subscription_orders",
        ["status", "expires_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_subscription_orders_status_expires_at", table_name="subscription_orders")
    with op.batch_alter_table("subscription_orders") as batch:
        batch.drop_column("expires_at")
