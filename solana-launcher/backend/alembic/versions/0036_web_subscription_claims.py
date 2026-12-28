"""Standalone web orders; backfill global subscription payment-signature ownership."""
import sqlalchemy as sa
from alembic import op

revision="0036_web_subscription_claims"
down_revision="0035_subscription_order_audit"
branch_labels=None
depends_on=None

LEGACY_ROWS="""SELECT payment_signature AS signature,payload AS order_id FROM subscription_orders
 WHERE payment_signature IS NOT NULL
 UNION SELECT payment_signature AS signature,order_payload AS order_id FROM subscription_payment_evidence"""

def upgrade():
    conn=op.get_bind()
    if conn.dialect.name=="postgresql":
        conn.execute(sa.text("LOCK TABLE subscription_orders, subscription_payment_evidence IN SHARE ROW EXCLUSIVE MODE"))
    conflict=conn.execute(sa.text("SELECT signature FROM ("+LEGACY_ROWS+") q GROUP BY signature HAVING COUNT(*)>1 LIMIT 1")).first()
    if conflict:
        raise RuntimeError("Conflicting legacy payment-signature ownership; reconcile before migrating")
    op.create_table("subscription_payment_claims",
        sa.Column("signature",sa.String(128),primary_key=True),
        sa.Column("channel",sa.String(16),nullable=False),
        sa.Column("order_id",sa.String(128),nullable=False),
        sa.CheckConstraint("channel IN ('telegram','web')",name="ck_payment_claim_channel"))
    op.create_index("ix_payment_claim_channel_order","subscription_payment_claims",["channel","order_id"])
    conn.execute(sa.text("INSERT INTO subscription_payment_claims(signature,channel,order_id) "
                         "SELECT signature,'telegram',order_id FROM ("+LEGACY_ROWS+") q"))
    op.create_table("web_subscription_orders",
        sa.Column("id",sa.Uuid(as_uuid=False),primary_key=True),
        sa.Column("owner_id",sa.Uuid(as_uuid=False),sa.ForeignKey("users.id",ondelete="RESTRICT"),nullable=False),
        sa.Column("idempotency_key",sa.Uuid(as_uuid=False),nullable=False),
        sa.Column("currency",sa.String(8),nullable=False),
        sa.Column("total_amount",sa.BigInteger(),nullable=False),
        sa.Column("mint",sa.String(64)),
        sa.Column("recipient_wallet",sa.String(64),nullable=False),
        sa.Column("payment_reference",sa.String(64),nullable=False,unique=True),
        sa.Column("payment_url",sa.Text(),nullable=False),
        sa.Column("access_days",sa.Integer(),nullable=False),
        sa.Column("status",sa.String(32),nullable=False),
        sa.Column("created_at",sa.DateTime(timezone=True),nullable=False),
        sa.Column("expires_at",sa.DateTime(timezone=True),nullable=False),
        sa.Column("paid_at",sa.DateTime(timezone=True)),
        sa.Column("payment_signature",sa.String(128),unique=True),
        sa.Column("block_time",sa.BigInteger()),
        sa.Column("slot",sa.BigInteger()),
        sa.Column("subscription_expires_at",sa.DateTime(timezone=True)),
        sa.UniqueConstraint("owner_id","idempotency_key",name="uq_web_order_owner_idem"),
        sa.CheckConstraint("currency IN ('SOL','USDT')",name="ck_web_order_currency"),
        sa.CheckConstraint("total_amount BETWEEN 1 AND 9007199254740991",name="ck_web_order_amount"),
        sa.CheckConstraint("access_days = 30",name="ck_web_order_access_days"),
        sa.CheckConstraint("status IN ('pending','expired','paid','reconciliation_required')",name="ck_web_order_status"))
    op.create_index("ix_web_subscription_orders_owner_id","web_subscription_orders",["owner_id"])
    op.create_index("uq_web_order_pending_owner","web_subscription_orders",["owner_id"],unique=True,
        sqlite_where=sa.text("status = 'pending'"),postgresql_where=sa.text("status = 'pending'"))

def downgrade():
    conn=op.get_bind()
    if (conn.execute(sa.text("SELECT 1 FROM web_subscription_orders LIMIT 1")).first()
        or conn.execute(sa.text("SELECT 1 FROM subscription_payment_claims WHERE channel='web' LIMIT 1")).first()):
        raise RuntimeError("Cannot discard web payment history; archive and reconcile first")
    op.drop_table("web_subscription_orders")
    op.drop_table("subscription_payment_claims")
