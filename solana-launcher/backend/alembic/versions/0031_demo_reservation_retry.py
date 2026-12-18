"""Allow abandoned demo checkouts to be replaced without losing history."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0031_demo_reservation_retry"
down_revision = "0030_subscription_order_expiry"
branch_labels = None
depends_on = None

INDEX = "uq_subscription_orders_demo_user"


def upgrade() -> None:
    op.drop_index(INDEX, table_name="subscription_orders")
    predicate = sa.text("currency = 'DEMO' AND status IN ('pending', 'paid')")
    op.create_index(
        INDEX, "subscription_orders", ["telegram_user_id"], unique=True,
        postgresql_where=predicate, sqlite_where=predicate,
    )


def downgrade() -> None:
    # The old constraint cannot represent multiple historical reservations.
    # Fail without deleting audit history; operators must reconcile explicitly.
    duplicates = op.get_bind().execute(sa.text(
        "SELECT telegram_user_id FROM subscription_orders WHERE currency = 'DEMO' "
        "GROUP BY telegram_user_id HAVING COUNT(*) > 1 LIMIT 1"
    )).first()
    if duplicates is not None:
        raise RuntimeError("Cannot restore original demo uniqueness: historical retries exist")
    op.drop_index(INDEX, table_name="subscription_orders")
    predicate = sa.text("currency = 'DEMO'")
    op.create_index(
        INDEX, "subscription_orders", ["telegram_user_id"], unique=True,
        postgresql_where=predicate, sqlite_where=predicate,
    )
