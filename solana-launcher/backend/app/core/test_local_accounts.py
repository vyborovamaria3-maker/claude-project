"""Pure TEST-only account scope, identity and credential validation."""

import re
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from urllib.parse import urlsplit
from uuid import UUID

SCOPE = "local-telegram-test"
MAX_DEMO_DAYS = 30
PROOF_AGE_SECONDS = 120
LOGIN = re.compile(r"[A-Za-z0-9_]{4,32}\Z", re.ASCII)
TELEGRAM_ID = re.compile(r"[1-9][0-9]{0,18}\Z", re.ASCII)
HEX64 = re.compile(r"[a-f0-9]{64}\Z", re.ASCII)
BCRYPT = re.compile(r"\$2[aby]\$(?:10|11|12|13|14)\$[./A-Za-z0-9]{53}\Z", re.ASCII)
BCRYPT_SHA256 = re.compile(
    r"\$bcrypt-sha256\$v=2,t=2[aby],r=(?:10|11|12|13|14)\$[./A-Za-z0-9]{22}\$[./A-Za-z0-9]{31}\Z",
    re.ASCII,
)


def local_scope(scope: str, frontend_url: str) -> bool:
    if scope != SCOPE:
        return False
    try:
        url = urlsplit(frontend_url)
        return (
            url.scheme in {"http", "https"}
            and url.hostname in {"localhost", "127.0.0.1", "::1"}
            and url.username is None
            and url.password is None
            and url.port is not None
            and 0 < url.port <= 65535
            and url.path in {"", "/"}
            and not url.query
            and not url.fragment
        )
    except ValueError:
        return False


def utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def expiration(value: str) -> datetime:
    d = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if d.tzinfo is None:
        raise ValueError("Timezone required")
    return utc(d)


def valid_entitlement(expires: datetime, now: datetime) -> bool:
    return utc(now) < utc(expires) <= utc(now) + timedelta(days=MAX_DEMO_DAYS, minutes=5)


def fresh_proof(epoch: int, now: datetime) -> bool:
    return type(epoch) is int and -5 <= utc(now).timestamp() - epoch <= PROOF_AGE_SECONDS


def canonical_uuid(value: str) -> str:
    result = str(UUID(value))
    if result != value:
        raise ValueError("Canonical UUID required")
    return result


def valid_login(value: str) -> bool:
    return bool(LOGIN.fullmatch(value))


def valid_telegram_id(value: str) -> bool:
    return bool(TELEGRAM_ID.fullmatch(value)) and int(value) <= (1 << 63) - 1


def valid_grant(value: str) -> bool:
    return bool(HEX64.fullmatch(value))


def valid_hash(value: str) -> bool:
    return bool(BCRYPT.fullmatch(value) or BCRYPT_SHA256.fullmatch(value))


def digest(value: str) -> str:
    return sha256(value.encode("utf-8")).hexdigest()


def lock_keys(uid: str, login: str, tg: str) -> list[str]:
    return sorted({f"uid:{uid}", f"login:{login.lower()}", f"tg:{tg}"})
