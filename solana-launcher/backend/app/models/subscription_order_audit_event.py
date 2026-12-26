from datetime import UTC, datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class SubscriptionOrderAuditEvent(Base):
    """Append-only audit facts for privileged subscription-order operations."""

    __tablename__ = "subscription_order_audit_events"
    __table_args__ = (
        Index(
            "ix_subscription_order_audit_payload_created",
            "order_payload",
            "created_at",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    order_payload: Mapped[str] = mapped_column(
        String(128),
        ForeignKey("subscription_orders.payload", ondelete="RESTRICT"),
        nullable=False,
    )
    event_type: Mapped[str] = mapped_column(String(48), nullable=False)
    actor: Mapped[str] = mapped_column(String(64), nullable=False)
    payment_signature: Mapped[str | None] = mapped_column(String(128), nullable=True)
    block_time: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    slot: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        nullable=False,
    )
