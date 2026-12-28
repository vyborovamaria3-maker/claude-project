from datetime import UTC, datetime, timedelta
from uuid import uuid4

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class WebSubscriptionOrder(Base):
    __tablename__ = "web_subscription_orders"
    __table_args__ = (
        UniqueConstraint("owner_id", "idempotency_key", name="uq_web_order_owner_idem"),
        Index(
            "uq_web_order_pending_owner",
            "owner_id",
            unique=True,
            postgresql_where=text("status = 'pending'"),
            sqlite_where=text("status = 'pending'"),
        ),
        CheckConstraint("currency IN ('SOL','USDT')", name="ck_web_order_currency"),
        CheckConstraint("total_amount BETWEEN 1 AND 9007199254740991", name="ck_web_order_amount"),
        CheckConstraint("access_days = 30", name="ck_web_order_access_days"),
        CheckConstraint(
            "status IN ('pending','expired','paid','reconciliation_required')",
            name="ck_web_order_status",
        ),
    )
    id: Mapped[str] = mapped_column(
        Uuid(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    owner_id: Mapped[str] = mapped_column(
        Uuid(as_uuid=False), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    idempotency_key: Mapped[str] = mapped_column(Uuid(as_uuid=False), nullable=False)
    currency: Mapped[str] = mapped_column(String(8), nullable=False)
    total_amount: Mapped[int] = mapped_column(BigInteger, nullable=False)
    mint: Mapped[str | None] = mapped_column(String(64), nullable=True)
    recipient_wallet: Mapped[str] = mapped_column(String(64), nullable=False)
    payment_reference: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    payment_url: Mapped[str] = mapped_column(Text, nullable=False)
    access_days: Mapped[int] = mapped_column(Integer, nullable=False, default=30)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="pending")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=lambda: datetime.now(UTC)
    )
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(UTC) + timedelta(minutes=30),
    )
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    payment_signature: Mapped[str | None] = mapped_column(String(128), nullable=True, unique=True)
    block_time: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    slot: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    subscription_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class SubscriptionPaymentClaim(Base):
    """One finalized signature belongs to one order globally, independent of channel."""

    __tablename__ = "subscription_payment_claims"
    __table_args__ = (
        CheckConstraint("channel IN ('telegram','web')", name="ck_payment_claim_channel"),
        Index("ix_payment_claim_channel_order", "channel", "order_id"),
    )
    signature: Mapped[str] = mapped_column(String(128), primary_key=True)
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    order_id: Mapped[str] = mapped_column(String(128), nullable=False)
