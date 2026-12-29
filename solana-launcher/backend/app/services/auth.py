from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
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
from sqlalchemy.exc import IntegrityError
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
    if not init_data or len(init_data) > 4096:
        raise ValueError("init_data has an invalid length")
    pairs = parse_qsl(
        init_data,
        keep_blank_values=True,
        strict_parsing=True,
        max_num_fields=32,
        separator="&",
    )
    if not pairs:
        raise ValueError("init_data is empty")

    items: dict[str, str] = {}
    for key, value in pairs:
        if not key or key in items:
            raise ValueError("init_data contains duplicate or empty fields")
        items[key] = value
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
    if not isinstance(max_age_hours, int) or isinstance(max_age_hours, bool) or max_age_hours <= 0:
        raise ValueError("max_age_hours must be a positive integer")
    try:
        auth_timestamp = int(auth_date_raw)
        if auth_timestamp <= 0:
            raise ValueError
        auth_date = datetime.fromtimestamp(auth_timestamp, tz=UTC)
    except (TypeError, ValueError, OverflowError, OSError) as exc:
        raise ValueError("Invalid auth_date") from exc

    now = _utcnow()
    # Telegram auth_date is issued by Telegram. Reject future timestamps as well
    # as stale payloads; a small skew allowance avoids clock-boundary failures.
    if auth_date > now + timedelta(seconds=30):
        raise ValueError("init_data auth_date is in the future")
    if now - auth_date > timedelta(hours=max_age_hours):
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
    try:
        user_data = json.loads(user_raw)
    except (TypeError, json.JSONDecodeError) as exc:
        raise ValueError("Invalid Telegram user payload") from exc
    if not isinstance(user_data, dict):
        raise ValueError("Invalid Telegram user payload")
    user_id = user_data.get("id")
    if isinstance(user_id, bool) or not isinstance(user_id, int) or user_id <= 0:
        raise ValueError("Invalid Telegram user id")
    return user_data, items


async def consume_phantom_nonce(
    session: AsyncSession,
    *,
    user_id: str,
    nonce: int,
    now: datetime,
) -> bool:
    """Atomically consume a valid, unexpired wallet nonce exactly once.

    The conditional UPDATE is the replay boundary: concurrent verifications
    race on the same row, and only the request that changes it can succeed.
    The caller owns the surrounding transaction and must commit it together
    with the authenticated operation.
    """
    result = await session.execute(
        update(User)
        .where(
            User.id == user_id,
            User.is_active.is_(True),
            User.nonce == nonce,
            User.nonce_expires_at.is_not(None),
            User.nonce_expires_at >= now,
        )
        .values(nonce=None, nonce_expires_at=None)
        .returning(User.id)
        .execution_options(synchronize_session=False)
    )
    return result.scalar_one_or_none() is not None


async def get_user_by_wallet(session: AsyncSession, wallet_address: str) -> User | None:
    result = await session.execute(select(User).where(User.wallet_address == wallet_address))
    return result.scalar_one_or_none()


async def get_or_create_telegram_user(
    session: AsyncSession,
    *,
    telegram_id: str,
    username: str | None = None,
    first_name: str | None = None,
    last_name: str | None = None,
    photo_url: str | None = None,
) -> User:
    """Get or create a Telegram identity without leaking unique-key races.

    The unique constraint on users.telegram_id is the cross-worker arbiter.
    A savepoint lets a losing concurrent insert recover and load the winner
    without rolling back unrelated work in the request transaction.
    """
    user = await get_user_by_telegram_id(session, telegram_id)
    if user is None:
        candidate = User(
            telegram_id=telegram_id,
            telegram_username=username,
            first_name=first_name,
            last_name=last_name,
            photo_url=photo_url,
            is_active=True,
        )
        try:
            async with session.begin_nested():
                session.add(candidate)
                await session.flush()
            user = candidate
        except IntegrityError:
            user = await get_user_by_telegram_id(session, telegram_id)
            if user is None:
                raise

    if not user.is_active:
        return user

    user.telegram_username = username
    user.first_name = first_name
    user.last_name = last_name
    user.photo_url = photo_url
    return user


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
        or not user.is_active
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


_NO_TELEGRAM_HANDLE_PROOF = object()


def signed_telegram_handle_metadata(username: object) -> dict[str, Any]:
    """Record only the public handle from already verified Telegram initData."""
    handle = username if isinstance(username, str) else None
    if handle is not None:
        handle = handle.removeprefix("@")
        if not re.fullmatch(r"[A-Za-z0-9_]{1,32}", handle):
            handle = None
    return {
        "telegram_identity_source": "signed_init_data",
        "telegram_username": handle,
    }


async def sync_login_metadata(
    session: AsyncSession,
    user: User,
    *,
    ip_address: str | None,
    source: str,
    telegram_username_from_verified_init_data: object = _NO_TELEGRAM_HANDLE_PROOF,
) -> User:
    now = _utcnow()
    ips = list(user.ip_addresses or [])
    if ip_address and ip_address not in ips:
        ips.append(ip_address)
    user.last_ip = ip_address
    user.last_login_at = now
    user.ip_addresses = ips
    session.add(user)
    metadata: dict[str, Any] = {"action": "login"}
    if (
        source == "telegram"
        and telegram_username_from_verified_init_data is not _NO_TELEGRAM_HANDLE_PROOF
    ):
        metadata.update(signed_telegram_handle_metadata(telegram_username_from_verified_init_data))
    await create_auth_log(
        session,
        event_type=f"{source}_login",
        provider=source,
        success=True,
        user_id=user.id,
        wallet_address=user.wallet_address,
        telegram_id=user.telegram_id,
        ip_address=ip_address,
        metadata=metadata,
        commit=False,
    )
    await session.commit()
    return user


def can_merge_accounts(source: User, target: User) -> bool:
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


async def lock_link_accounts(
    session: AsyncSession, target: User, source: User | None,
) -> tuple[User, User | None]:
    """Serialize identity merges with account access changes."""
    target_id = target.id
    generation = target.auth_generation
    source_id = source.id if source is not None else None
    ids = {target_id}
    if source_id is not None:
        ids.add(source_id)
    rows = (await session.scalars(
        select(User).where(User.id.in_(ids)).order_by(User.id)
        .with_for_update().execution_options(populate_existing=True)
    )).all()
    locked = {user.id: user for user in rows}
    current = locked.get(target_id)
    candidate = locked.get(source_id) if source_id is not None else None
    if (
        current is None or not current.is_active or current.auth_generation != generation
        or (source_id is not None and (candidate is None or not candidate.is_active))
    ):
        raise ValueError("Account state changed")
    return current, candidate


def merge_user_records(target: User, source: User) -> User:
    if (
        not target.is_active or not source.is_active or source.is_superuser
        or (source.auth_generation or 0) > 0
    ):
        raise ValueError("Protected or inactive account cannot be merged")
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

    if source.ip_addresses:
        merged_ips = list(target.ip_addresses or [])
        for ip in source.ip_addresses:
            if ip not in merged_ips:
                merged_ips.append(ip)
        target.ip_addresses = merged_ips
    if target.last_login_at is None:
        target.last_login_at = source.last_login_at
    if target.last_ip is None:
        target.last_ip = source.last_ip
    return target


async def issue_token_for_user(
    session: AsyncSession, user: User, settings: Settings
) -> LoginResult:
    expires = timedelta(minutes=settings.access_token_expire_minutes)
    token = create_access_token(
        subject=str(user.id), settings=settings, expires_delta=expires,
        auth_generation=user.auth_generation,
    )
    return LoginResult(user=user, access_token=token, expires_in=int(expires.total_seconds()))
