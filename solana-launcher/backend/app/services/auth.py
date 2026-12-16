from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qsl
from uuid import UUID

import base58
from nacl.exceptions import BadSignatureError
from nacl.signing import VerifyKey
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.security import create_access_token
from app.models.auth_log import AuthLog
from app.models.user import User


@dataclass(slots=True)
class LoginResult:
    user: User
    access_token: str
    expires_in: int


def _utcnow() -> datetime:
    return datetime.now(UTC)


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def generate_nonce() -> int:
    return secrets.randbelow(90_000_000) + 10_000_000


def build_phantom_message(
    *, app_name: str, wallet_address: str, nonce: int, expires_at: datetime
) -> str:
    expires_text = _ensure_utc(expires_at).isoformat()
    return (
        f"{app_name} wants you to sign in with your Solana wallet.\n\n"
        f"Wallet: {wallet_address}\n"
        f"Nonce: {nonce}\n"
        f"Expires At: {expires_text}\n\n"
        "This request will not trigger a blockchain transaction or cost any gas fees."
    )


def normalize_signature(signature: str) -> bytes:
    try:
        return base58.b58decode(signature)
    except Exception:
        try:
            return base64.b64decode(signature, validate=True)
        except Exception as exc:
            raise ValueError("Invalid signature encoding") from exc


def verify_phantom_signature(*, public_key: str, message: str, signature: str) -> bool:
    public_key_bytes = base58.b58decode(public_key)
    if len(public_key_bytes) != 32:
        raise ValueError("Invalid wallet address")
    verify_key = VerifyKey(public_key_bytes)
    signature_bytes = normalize_signature(signature)
    if len(signature_bytes) != 64:
        raise ValueError("Invalid signature length")
    try:
        verify_key.verify(message.encode("utf-8"), signature_bytes)
        return True
    except BadSignatureError as exc:
        raise ValueError("Invalid signature") from exc


def build_telegram_secret(bot_token: str) -> bytes:
    return hmac.new(
        key=b"WebAppData", msg=bot_token.encode("utf-8"), digestmod=hashlib.sha256
    ).digest()


def parse_telegram_init_data(init_data: str) -> dict[str, str]:
    items = dict(parse_qsl(init_data, keep_blank_values=True))
    if not items:
        raise ValueError("init_data is empty")
    return items


def verify_telegram_init_data(
    *, init_data: str, bot_token: str, max_age_hours: int
) -> tuple[dict[str, Any], dict[str, str]]:
    if not bot_token:
        raise ValueError("Telegram bot token is not configured")
    items = parse_telegram_init_data(init_data)
    received_hash = items.pop("hash", None)
    if not received_hash:
        raise ValueError("Missing hash")

    auth_date_raw = items.get("auth_date")
    if auth_date_raw is None:
        raise ValueError("Missing auth_date")
    try:
        auth_date = datetime.fromtimestamp(int(auth_date_raw), tz=UTC)
    except (TypeError, ValueError) as exc:
        raise ValueError("Invalid auth_date") from exc

    if _utcnow() - auth_date > timedelta(hours=max_age_hours):
        raise ValueError("init_data is too old")

    data_check_string = "\n".join(f"{key}={value}" for key, value in sorted(items.items()))
    secret = build_telegram_secret(bot_token)
    calculated_hash = hmac.new(
        secret, data_check_string.encode("utf-8"), digestmod=hashlib.sha256
    ).hexdigest()
    if not hmac.compare_digest(calculated_hash, received_hash):
        raise ValueError("Invalid Telegram hash")

    user_raw = items.get("user")
    if not user_raw:
        raise ValueError("Missing user")
    user_data = json.loads(user_raw)
    return user_data, items


async def get_user_by_wallet(session: AsyncSession, wallet_address: str) -> User | None:
    result = await session.execute(select(User).where(User.wallet_address == wallet_address))
    return result.scalar_one_or_none()


async def get_user_by_telegram_id(session: AsyncSession, telegram_id: str) -> User | None:
    result = await session.execute(select(User).where(User.telegram_id == telegram_id))
    return result.scalar_one_or_none()


async def get_user_by_email(session: AsyncSession, email: str) -> User | None:
    result = await session.execute(select(User).where(User.email == email))
    return result.scalar_one_or_none()


async def get_user_by_id(session: AsyncSession, user_id: UUID | str) -> User | None:
    return await session.get(User, str(user_id))


async def create_auth_log(
    session: AsyncSession,
    *,
    event_type: str,
    provider: str,
    success: bool,
    user_id: str | None = None,
    wallet_address: str | None = None,
    telegram_id: str | None = None,
    ip_address: str | None = None,
    user_agent: str | None = None,
    metadata: dict[str, Any] | None = None,
    error_message: str | None = None,
    commit: bool = True,
) -> AuthLog:
    log = AuthLog(
        user_id=user_id,
        event_type=event_type,
        provider=provider,
        success=success,
        wallet_address=wallet_address,
        telegram_id=telegram_id,
        ip_address=ip_address,
        user_agent=user_agent,
        meta=metadata,
        error_message=error_message,
    )
    session.add(log)
    if commit:
        await session.commit()
    return log


async def create_or_update_email_user(
    session: AsyncSession, *, email: str, full_name: str | None, password: str
) -> User:
    existing_user = await get_user_by_email(session, email)
    if existing_user is not None:
        raise ValueError("User with this email already exists")

    from app.core.security import get_password_hash

    user = User(
        email=email,
        full_name=full_name,
        hashed_password=get_password_hash(password),
        is_active=True,
    )
    session.add(user)
    await session.commit()
    await session.refresh(user)
    return user


async def authenticate_user(session: AsyncSession, email: str, password: str) -> User | None:
    from app.core.security import verify_password

    user = await get_user_by_email(session, email)
    if (
        user is None
        or not user.hashed_password
        or not verify_password(password, user.hashed_password)
    ):
        return None
    return user


async def ensure_admin_user(sessionmaker, settings) -> User:
    from app.core.security import get_password_hash

    async with sessionmaker() as session:
        existing_user = await get_user_by_email(session, settings.admin_username)
        if existing_user is not None:
            return existing_user

        user = User(
            email=settings.admin_username,
            full_name=settings.admin_display_name,
            hashed_password=get_password_hash(settings.admin_password),
            is_active=True,
            is_superuser=True,
        )
        session.add(user)
        await session.commit()
        await session.refresh(user)
        return user


async def sync_login_metadata(
    session: AsyncSession,
    user: User,
    *,
    ip_address: str | None,
    source: str,
) -> User:
    now = _utcnow()
    ips = list(user.ip_addresses or [])
    if ip_address and ip_address not in ips:
        ips.append(ip_address)
    user.last_ip = ip_address
    user.last_login_at = now
    user.ip_addresses = ips
    session.add(user)
    await create_auth_log(
        session,
        event_type=f"{source}_login",
        provider=source,
        success=True,
        user_id=user.id,
        wallet_address=user.wallet_address,
        telegram_id=user.telegram_id,
        ip_address=ip_address,
        metadata={"action": "login"},
        commit=False,
    )
    await session.commit()
    return user


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def can_merge_accounts(source: User, target: User) -> bool:
    """Only absorb an unclaimed single-identity record into an authenticated account."""
    source_identity_count = sum(
        1
        for value in (
            source.email,
            source.wallet_address,
            source.telegram_id,
            source.hashed_password,
        )
        if value
    )
    target_identity_count = sum(
        1
        for value in (
            target.email,
            target.wallet_address,
            target.telegram_id,
            target.hashed_password,
        )
        if value
    )
    return source_identity_count <= 1 and target_identity_count >= 1


def merge_user_records(target: User, source: User) -> User:
    """Merge identity/profile fields without dropping entitlement or audit metadata."""
    if target.id == source.id:
        return target
    if not target.is_active or not source.is_active:
        raise ValueError("Inactive accounts cannot be merged")
    if target.is_superuser or source.is_superuser:
        raise ValueError("Privileged accounts cannot be merged")
    if not can_merge_accounts(source, target):
        raise ValueError("Source account has additional credentials and cannot be merged safely")

    for field in (
        "email",
        "full_name",
        "hashed_password",
        "wallet_address",
        "telegram_id",
        "telegram_username",
        "first_name",
        "last_name",
        "photo_url",
    ):
        target_value = getattr(target, field)
        source_value = getattr(source, field)
        if target_value is None and source_value is not None:
            setattr(target, field, source_value)
        elif target_value is not None and source_value is not None and target_value != source_value:
            raise ValueError(f"Conflicting {field}")

    target_expiry = _as_utc(target.subscription_expires_at)
    source_expiry = _as_utc(source.subscription_expires_at)
    if source_expiry is not None and (
        target_expiry is None or source_expiry > target_expiry
    ):
        target.subscription_expires_at = source.subscription_expires_at

    if source.ip_addresses:
        merged_ips = list(target.ip_addresses or [])
        for ip in source.ip_addresses:
            if ip not in merged_ips:
                merged_ips.append(ip)
        target.ip_addresses = merged_ips

    target_login = _as_utc(target.last_login_at)
    source_login = _as_utc(source.last_login_at)
    if source_login is not None and (target_login is None or source_login > target_login):
        target.last_login_at = source.last_login_at
        target.last_ip = source.last_ip or target.last_ip
    elif target.last_ip is None:
        target.last_ip = source.last_ip
    return target


async def merge_account_owned_data(
    session: AsyncSession,
    *,
    target: User,
    source: User,
    settings: Settings,
    source_telegram_id: str | None = None,
) -> None:
    """Move every user-owned record before deleting the source account.

    Telegram vault ciphertext is authenticated with owner_id as associated data,
    so a session must be decrypted and re-encrypted when its owner changes.
    Conflicting owner-scoped invitation histories fail closed instead of being
    silently discarded or weakening their uniqueness guarantees.
    """
    from app.models.subscription_order import SubscriptionOrder
    from app.models.telegram_invite_consent import TelegramInviteConsent, TelegramInviteJob
    from app.models.telegram_invite_session import TelegramInviteSession

    owner_ids = (str(target.id), str(source.id))

    # A pending Telegram checkout can later set email/password on the Telegram
    # owner. If that identity is merged into an account that already has login
    # credentials, completing the old order would overwrite those credentials.
    telegram_id_for_orders = source_telegram_id or source.telegram_id
    if telegram_id_for_orders and (target.email or target.hashed_password):
        try:
            telegram_user_id_for_orders = int(telegram_id_for_orders)
        except (TypeError, ValueError):
            telegram_user_id_for_orders = None
        if telegram_user_id_for_orders is not None:
            pending_order_query = (
                select(SubscriptionOrder.payload)
                .where(SubscriptionOrder.telegram_user_id == telegram_user_id_for_orders)
                .where(SubscriptionOrder.status == "pending")
            )
            # PRs that add checkout expiry expose this column; respect it even
            # before a background/read path has materialized status="expired".
            expires_at_column = getattr(SubscriptionOrder, "expires_at", None)
            if expires_at_column is not None:
                pending_order_query = pending_order_query.where(
                    expires_at_column > _utcnow()
                )
            pending_order = await session.scalar(pending_order_query.limit(1))
            if pending_order is not None:
                raise ValueError(
                    "Complete or cancel the pending Telegram subscription order before linking"
                )

    # Even without existing consent rows, an active operator binding would
    # keep routing future webhook events to the source UUID after it is deleted.
    raw_bindings = getattr(settings, "tginvite_consent_chat_bindings", "") or "{}"
    try:
        configured_bindings = json.loads(raw_bindings)
    except (TypeError, ValueError) as exc:
        raise ValueError("Telegram chat bindings cannot be verified for account migration") from exc
    if not isinstance(configured_bindings, dict):
        raise ValueError("Telegram chat bindings cannot be verified for account migration")
    source_id = str(source.id)
    for bound_owner_id in configured_bindings.values():
        if not isinstance(bound_owner_id, str):
            raise ValueError("Telegram chat bindings contain an invalid owner")
        try:
            canonical_owner_id = str(UUID(bound_owner_id))
        except ValueError as exc:
            raise ValueError("Telegram chat bindings contain an invalid owner") from exc
        if canonical_owner_id == source_id:
            raise ValueError(
                "Reassign all Telegram chat bindings to the target account before linking"
            )

    session_rows = list(
        (
            await session.execute(
                select(TelegramInviteSession)
                .where(TelegramInviteSession.owner_id.in_(owner_ids))
                .order_by(TelegramInviteSession.owner_id)
                .with_for_update()
            )
        ).scalars().all()
    )
    target_session = next((row for row in session_rows if row.owner_id == str(target.id)), None)
    source_session = next((row for row in session_rows if row.owner_id == str(source.id)), None)
    if target_session is not None and source_session is not None:
        raise ValueError("Both accounts have Telegram sessions; resolve the session conflict first")

    source_consents = list(
        (
            await session.execute(
                select(TelegramInviteConsent)
                .where(TelegramInviteConsent.owner_id == str(source.id))
                .order_by(TelegramInviteConsent.id)
                .with_for_update()
            )
        ).scalars().all()
    )
    active_consent_chats = {
        consent.destination_chat_id
        for consent in source_consents
        if consent.revoked_at is None
        and (_as_utc(consent.verified_at) or datetime.min.replace(tzinfo=UTC))
        >= _utcnow() - timedelta(days=90)
    }
    if active_consent_chats:
        from app.services.tginvite_webhook_verify import (
            TelegramWebhookInvalid,
            verify_operator_bindings,
        )

        try:
            bindings = verify_operator_bindings(
                settings.tginvite_consent_bot_id,
                settings.tginvite_consent_chat_bindings,
            )
        except TelegramWebhookInvalid as exc:
            raise ValueError(
                "Telegram chat bindings must be configured for account migration"
            ) from exc
        if any(
            bindings.bindings.get(chat_id) != str(target.id)
            for chat_id in active_consent_chats
        ):
            raise ValueError(
                "Update active Telegram chat bindings to the target account before linking"
            )

    invite_jobs = list(
        (
            await session.execute(
                select(TelegramInviteJob)
                .where(TelegramInviteJob.owner_id.in_(owner_ids))
                .order_by(TelegramInviteJob.id)
                .with_for_update()
            )
        ).scalars().all()
    )
    target_jobs = [job for job in invite_jobs if job.owner_id == str(target.id)]
    source_jobs = [job for job in invite_jobs if job.owner_id == str(source.id)]
    target_idempotency = {job.idempotency_key for job in target_jobs}
    if any(job.idempotency_key in target_idempotency for job in source_jobs):
        raise ValueError("Telegram invitation histories have conflicting idempotency keys")
    target_direct_invites = {
        (job.destination_chat_id, job.direct_recipient_digest)
        for job in target_jobs
        if job.direct_recipient_digest is not None
    }
    if any(
        (job.destination_chat_id, job.direct_recipient_digest) in target_direct_invites
        for job in source_jobs
        if job.direct_recipient_digest is not None
    ):
        raise ValueError("Telegram invitation histories contain duplicate recipient attempts")

    reencrypted_payload: str | None = None
    if source_session is not None and source_session.encrypted_payload is not None:
        encryption_key = settings.tginvite_session_encryption_key.strip()
        previous_keys = tuple(
            value.strip()
            for value in settings.tginvite_session_previous_keys.split(",")
            if value.strip()
        )
        if not encryption_key:
            raise ValueError("Telegram session encryption is not configured for account migration")
        from app.services.telegram_invite_vault import decrypt_session, encrypt_session

        try:
            payload = decrypt_session(
                str(source.id),
                source_session.encrypted_payload,
                encryption_key,
                previous_keys,
            )
            reencrypted_payload = encrypt_session(str(target.id), payload, encryption_key)
        except ValueError as exc:
            raise ValueError("Telegram session could not be safely migrated") from exc

    for consent in source_consents:
        consent.owner_id = str(target.id)

    for job in source_jobs:
        job.owner_id = str(target.id)

    if source_session is not None:
        source_session.owner_id = str(target.id)
        if source_session.encrypted_payload is not None:
            source_session.encrypted_payload = reencrypted_payload

    # Auth logs use SET NULL on user deletion; explicitly retain their owner link.
    await session.execute(
        update(AuthLog)
        .where(AuthLog.user_id == str(source.id))
        .values(user_id=str(target.id))
    )
    # Persist owner changes before the source user is deleted; otherwise
    # ON DELETE CASCADE could erase data that is still pending in the unit of work.
    await session.flush()


async def issue_token_for_user(
    session: AsyncSession, user: User, settings: Settings
) -> LoginResult:
    expires = timedelta(minutes=settings.access_token_expire_minutes)
    token = create_access_token(subject=str(user.id), settings=settings, expires_delta=expires)
    return LoginResult(user=user, access_token=token, expires_in=int(expires.total_seconds()))
