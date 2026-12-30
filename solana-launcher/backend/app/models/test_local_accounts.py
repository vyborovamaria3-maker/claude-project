"""Local TEST credential ledger and durable hard-deletion operations."""

from datetime import datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class TestCredentialSync(Base):
    __tablename__ = "test_credential_syncs"

    request_id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        Uuid(as_uuid=False),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
        unique=True,
    )
    telegram_id: Mapped[str] = mapped_column(String(32), nullable=False, unique=True)
    login_key: Mapped[str] = mapped_column(String(32), nullable=False, unique=True)
    demo_grant_id: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    credential_digest: Mapped[str] = mapped_column(String(64), nullable=False)
    entitlement_expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class TestAccountDeletion(Base):
    __tablename__ = "test_account_deletion_ops"
    __table_args__ = (
        CheckConstraint(
            "state IN ('authorized','prepared','core_deleted','completed')",
            name="ck_test_deletion_state",
        ),
        CheckConstraint(
            "(revoked_generation = 0 AND legacy_grant_digest IS NOT NULL) OR "
            "(revoked_generation > 0 AND legacy_grant_digest IS NULL)",
            name="ck_test_deletion_legacy_mode",
        ),
        Index(
            "ux_test_deletion_pending_user",
            "user_id",
            unique=True,
            postgresql_where=text("state <> 'completed'"),
            sqlite_where=text("state <> 'completed'"),
        ),
        Index(
            "ux_test_deletion_pending_login",
            "login_key",
            unique=True,
            postgresql_where=text("state <> 'completed'"),
            sqlite_where=text("state <> 'completed'"),
        ),
        Index(
            "ux_test_deletion_pending_tgid",
            "telegram_id",
            unique=True,
            postgresql_where=text("state <> 'completed'"),
            sqlite_where=text("state <> 'completed'"),
        ),
    )

    operation_id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True)
    legacy_grant_digest: Mapped[str | None] = mapped_column(String(64))
    # No FK: the durable gate must survive deletion until both stores finish.
    user_id: Mapped[str | None] = mapped_column(Uuid(as_uuid=False))
    telegram_id: Mapped[str | None] = mapped_column(String(32))
    login_key: Mapped[str | None] = mapped_column(String(32))
    binding_digest: Mapped[str] = mapped_column(String(64), nullable=False)
    revoked_generation: Mapped[int] = mapped_column(BigInteger, nullable=False)
    state: Mapped[str] = mapped_column(String(24), nullable=False)
    operator: Mapped[str] = mapped_column(String(255), nullable=False)
    authorized_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    prepare_receipt_id: Mapped[str | None] = mapped_column(Uuid(as_uuid=False), unique=True)
    prepared_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    core_deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_auth_count: Mapped[int | None] = mapped_column(Integer)
    test_deleted_receipt_id: Mapped[str | None] = mapped_column(Uuid(as_uuid=False), unique=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class TestDeletedIdentity(Base):
    """Minimal revocation tombstone: no raw UUID, login, Telegram ID or password."""

    __tablename__ = "test_deleted_identities"

    uuid_digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    request_digest: Mapped[str | None] = mapped_column(String(64), unique=True)
    grant_digest: Mapped[str | None] = mapped_column(String(64), unique=True)
    credential_digest: Mapped[str | None] = mapped_column(String(64))
    deleted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
