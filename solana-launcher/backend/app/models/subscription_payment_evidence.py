from datetime import UTC, datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class SubscriptionPaymentEvidence(Base):
    """Append-only evidence reported by the trusted checkout verifier."""

    __tablename__ = "subscription_payment_evidence"
    __table_args__ = (
        Index("uq_subscription_payment_evidence_signature", "payment_signature", unique=True),
        Index("ix_subscription_payment_evidence_observed_at", "observed_at"),
    )

    order_payload: Mapped[str] = mapped_column(
        String(128), ForeignKey("subscription_orders.payload", ondelete="RESTRICT"),
        primary_key=True,
    )
    payment_signature: Mapped[str] = mapped_column(String(128), primary_key=True)
    block_time: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    slot: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    observed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC), nullable=False,
    )
