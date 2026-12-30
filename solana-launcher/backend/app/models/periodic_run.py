"""Authoritative dispatch and completion records for reconstructible periodic work."""

from datetime import datetime

from sqlalchemy import JSON, CheckConstraint, DateTime, Index, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class PeriodicRun(Base):
    __tablename__ = "periodic_runs"
    __table_args__ = (
        CheckConstraint("status IN ('pending', 'done', 'blocked')", name="ck_periodic_status"),
        CheckConstraint("dispatches >= 0", name="ck_periodic_dispatches"),
        Index("ix_periodic_task_status", "task_name", "status"),
    )

    key: Mapped[str] = mapped_column(String(200), primary_key=True)
    task_name: Mapped[str] = mapped_column(String(100), nullable=False)
    scheduled_for: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    dispatches: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_dispatched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    result: Mapped[dict | None] = mapped_column(JSON)


class PeriodicHeartbeat(Base):
    __tablename__ = "periodic_heartbeat"
    __table_args__ = (CheckConstraint("id = 1", name="ck_periodic_heartbeat_singleton"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    tick_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
