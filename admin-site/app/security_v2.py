from __future__ import annotations

import base64
import contextlib
import hashlib
import hmac
import ipaddress
import os
import re
import sqlite3
import struct
import threading
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, FastAPI, HTTPException, Request, Response, status
from pydantic import BaseModel, Field

from .auth import (
    LOCAL_ADMIN_HOST,
    LOCAL_ADMIN_ORIGIN,
    REMEMBER_TTL_SECONDS,
    check_admin_password,
    issue_session,
    verify_session,
)


class MfaBody(BaseModel):
    code: str = Field(min_length=6, max_length=8)


class ReauthBody(BaseModel):
    password: str = Field(min_length=1, max_length=1024)
    code: str = Field(default="", max_length=8)


def _as_bool(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _effective_client_ip(request: Request) -> str:
    settings = request.app.state.settings
    direct = request.client.host if request.client else "unknown"
    if not settings.trust_proxy:
        return direct
    values = [item.strip() for item in request.headers.get("x-forwarded-for", "").split(",") if item.strip()]
    if not values:
        return direct
    index = len(values) - settings.trusted_proxy_hops - 1
    if index < 0:
        return direct
    candidate = values[index]
    try:
        ipaddress.ip_address(candidate)
        return candidate
    except ValueError:
        return direct


def _ip_binding(request: Request) -> str:
    return hashlib.sha256(_effective_client_ip(request).encode("utf-8", errors="ignore")).hexdigest()


def _ua_binding(request: Request) -> str:
    value = request.headers.get("user-agent", "")[:512]
    return hashlib.sha256(value.encode("utf-8", errors="ignore")).hexdigest()


def _decode_totp_secret(secret: str) -> bytes:
    compact = "".join(secret.strip().upper().split()).replace("-", "")
    if len(compact) < 16:
        raise ValueError("TOTP secret is too short")
    padding = "=" * (-len(compact) % 8)
    try:
        raw = base64.b32decode(compact + padding, casefold=True)
    except Exception as exc:
        raise ValueError("Invalid TOTP secret") from exc
    if len(raw) < 10:
        raise ValueError("TOTP secret is too short")
    return raw


def totp_code(secret: str, *, at: int | None = None, step: int = 30, digits: int = 6) -> str:
    raw = _decode_totp_secret(secret)
    counter = int((int(time.time()) if at is None else int(at)) // step)
    digest = hmac.new(raw, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return f"{value % (10 ** digits):0{digits}d}"


def verify_totp_step(
    secret: str, code: str, *, at: int | None = None, window: int = 1
) -> int | None:
    """Return the matching RFC 6238 time-step, or None for an invalid code."""
    candidate = "".join(ch for ch in str(code) if ch.isdigit())
    if len(candidate) != 6:
        return None
    now = int(time.time()) if at is None else int(at)
    current_step = now // 30
    try:
        for offset in range(-window, window + 1):
            matched_step = current_step + offset
            expected = totp_code(secret, at=matched_step * 30)
            if hmac.compare_digest(expected, candidate):
                return matched_step
    except ValueError:
        return None
    return None


def verify_totp(secret: str, code: str, *, at: int | None = None, window: int = 1) -> bool:
    return verify_totp_step(secret, code, at=at, window=window) is not None


@dataclass(frozen=True)
class SecurityPolicy:
    require_mfa: bool
    require_reauth: bool
    require_network_allowlist: bool
    idle_timeout_seconds: int
    reauth_ttl_seconds: int
    bind_ip: bool
    bind_user_agent: bool
    totp_secret: str

    @classmethod
    def load(cls, app: FastAPI) -> SecurityPolicy:
        production = app.state.settings.environment.lower() == "production"
        policy = cls(
            require_mfa=_as_bool("ADMIN_REQUIRE_MFA", False),
            require_reauth=_as_bool("ADMIN_REQUIRE_REAUTH", False),
            require_network_allowlist=_as_bool("ADMIN_REQUIRE_NETWORK_ALLOWLIST", False),
            idle_timeout_seconds=max(300, min(int(os.getenv("ADMIN_IDLE_TIMEOUT_SECONDS", "1800")), 8 * 60 * 60)),
            reauth_ttl_seconds=max(60, min(int(os.getenv("ADMIN_REAUTH_TTL_SECONDS", "300")), 30 * 60)),
            bind_ip=_as_bool("ADMIN_SESSION_BIND_IP", production),
            bind_user_agent=_as_bool("ADMIN_SESSION_BIND_USER_AGENT", True),
            totp_secret=os.getenv("ADMIN_TOTP_SECRET", "").strip(),
        )
        if policy.require_mfa and not policy.totp_secret:
            raise RuntimeError("ADMIN_TOTP_SECRET is required when ADMIN_REQUIRE_MFA=true")
        if policy.totp_secret:
            _decode_totp_secret(policy.totp_secret)
        if production and policy.require_network_allowlist and not app.state.settings.allowed_networks:
            raise RuntimeError("ADMIN_ALLOWED_NETWORKS is required when ADMIN_REQUIRE_NETWORK_ALLOWLIST=true")
        return policy


class AdminSessionStore:
    CLEANUP_INTERVAL_SECONDS = 300
    MAX_TOUCH_INTERVAL_SECONDS = 60

    def __init__(self, path: str) -> None:
        self.path = path
        self._state_lock = threading.Lock()
        self._last_cleanup_monotonic = 0.0
        self._recent_activity: dict[str, int] = {}
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        with contextlib.closing(self.connect()) as db:
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS admin_security_sessions(
                  nonce TEXT PRIMARY KEY,
                  username TEXT NOT NULL,
                  issued_at INTEGER NOT NULL,
                  expires_at INTEGER NOT NULL,
                  last_seen_at INTEGER NOT NULL,
                  mfa_verified_at INTEGER,
                  reauth_until INTEGER,
                  ip_hash TEXT,
                  user_agent_hash TEXT
                );
                CREATE INDEX IF NOT EXISTS ix_admin_security_sessions_expires ON admin_security_sessions(expires_at);
                CREATE TABLE IF NOT EXISTS admin_totp_steps(
                  username TEXT PRIMARY KEY,
                  last_step INTEGER NOT NULL,
                  accepted_at INTEGER NOT NULL
                );
                """
            )
            db.commit()

    def connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        return db

    def _cleanup_if_due(self, db: sqlite3.Connection, now: int) -> None:
        monotonic_now = time.monotonic()
        with self._state_lock:
            if monotonic_now - self._last_cleanup_monotonic < self.CLEANUP_INTERVAL_SECONDS:
                return
            self._last_cleanup_monotonic = monotonic_now
        db.execute("DELETE FROM admin_security_sessions WHERE expires_at<=?", (now,))
        db.commit()

    def _touch_interval(self, policy: SecurityPolicy) -> int:
        return max(5, min(self.MAX_TOUCH_INTERVAL_SECONDS, policy.idle_timeout_seconds // 4))

    def _remember_activity(self, nonce: str, now: int) -> None:
        with self._state_lock:
            self._recent_activity[nonce] = now

    def _last_activity(self, nonce: str, persisted: int) -> int:
        with self._state_lock:
            return max(persisted, self._recent_activity.get(nonce, persisted))

    def _forget_activity(self, nonce: str) -> None:
        with self._state_lock:
            self._recent_activity.pop(nonce, None)

    def _insert_session(
        self,
        db: sqlite3.Connection,
        payload: dict[str, Any],
        request: Request,
        policy: SecurityPolicy,
        now: int,
    ) -> dict[str, Any]:
        nonce = str(payload["nonce"])
        db.execute(
            """INSERT INTO admin_security_sessions(nonce,username,issued_at,expires_at,last_seen_at,mfa_verified_at,reauth_until,ip_hash,user_agent_hash)
               VALUES(?,?,?,?,?,?,?,?,?)""",
            (
                nonce,
                str(payload["sub"]),
                int(payload["iat"]),
                int(payload["exp"]),
                now,
                None,
                None,
                _ip_binding(request) if policy.bind_ip else None,
                _ua_binding(request) if policy.bind_user_agent else None,
            ),
        )
        db.commit()
        self._remember_activity(nonce, now)
        row = db.execute("SELECT * FROM admin_security_sessions WHERE nonce=?", (nonce,)).fetchone()
        return dict(row)

    def get_or_create(self, payload: dict[str, Any], request: Request, policy: SecurityPolicy) -> dict[str, Any]:
        now = int(time.time())
        nonce = str(payload["nonce"])
        with contextlib.closing(self.connect()) as db:
            self._cleanup_if_due(db, now)
            row = db.execute("SELECT * FROM admin_security_sessions WHERE nonce=?", (nonce,)).fetchone()
            if row is None:
                if payload.get("remember_mode") == "verified":
                    raise HTTPException(status_code=401, detail="Authentication required")
                return self._insert_session(db, payload, request, policy, now)
            item = dict(row)
            self._remember_activity(nonce, now)
            return item

    def rotate_remembered_session(self, old: dict[str, Any], new: dict[str, Any], request: Request, policy: SecurityPolicy) -> None:
        """Atomically revoke the pre-MFA nonce and create a verified replacement."""
        now = int(time.time())
        with contextlib.closing(self.connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM admin_security_sessions WHERE nonce=?", (old["nonce"],)).fetchone()
            revoked = db.execute("SELECT 1 FROM revoked_admin_sessions WHERE nonce=? AND expires_at>?", (old["nonce"], now)).fetchone()
            if revoked or row is None or row["username"] != old["sub"] or row["expires_at"] <= now or row["mfa_verified_at"] is not None:
                db.rollback()
                raise HTTPException(status_code=401, detail="Authentication required")
            db.execute("INSERT INTO revoked_admin_sessions(nonce,expires_at,revoked_at) VALUES(?,?,?) ON CONFLICT(nonce) DO UPDATE SET expires_at=excluded.expires_at,revoked_at=excluded.revoked_at", (old["nonce"], old["exp"], datetime.now(UTC).isoformat()))
            db.execute("DELETE FROM admin_security_sessions WHERE nonce=?", (old["nonce"],))
            db.execute("""INSERT INTO admin_security_sessions(nonce,username,issued_at,expires_at,last_seen_at,mfa_verified_at,reauth_until,ip_hash,user_agent_hash)
                          VALUES(?,?,?,?,?,?,NULL,?,?)""",
                       (new["nonce"],new["sub"],new["iat"],new["exp"],now,now,_ip_binding(request) if policy.bind_ip else None,_ua_binding(request) if policy.bind_user_agent else None))
            db.commit()
        self._forget_activity(old["nonce"])
        self._remember_activity(new["nonce"], now)

    def validate_and_touch(self, payload: dict[str, Any], request: Request, policy: SecurityPolicy) -> dict[str, Any]:
        now = int(time.time())
        nonce = str(payload["nonce"])
        with contextlib.closing(self.connect()) as db:
            self._cleanup_if_due(db, now)
            row = db.execute("SELECT * FROM admin_security_sessions WHERE nonce=?", (nonce,)).fetchone()
            remembered = payload.get("remember_mode") == "verified"
            if row is None:
                if remembered:
                    raise HTTPException(status_code=401, detail="Authentication required")
                return self._insert_session(db, payload, request, policy, now)
            item = dict(row)
            if remembered and (not item.get("mfa_verified_at") or item["username"] != payload["sub"] or int(item["expires_at"]) != payload["exp"] or int(item["issued_at"]) != payload["iat"] or not item.get("user_agent_hash") or (policy.bind_ip and not item.get("ip_hash"))):
                raise HTTPException(status_code=401, detail="Authentication required")
            persisted_last_seen = int(item["last_seen_at"])
            effective_last_seen = self._last_activity(nonce, persisted_last_seen)
            if not remembered and now - effective_last_seen > policy.idle_timeout_seconds:
                self._forget_activity(nonce)
                raise HTTPException(status_code=401, detail="Admin session expired due to inactivity")
            if policy.bind_ip and item.get("ip_hash") and not hmac.compare_digest(item["ip_hash"], _ip_binding(request)):
                self._forget_activity(nonce)
                raise HTTPException(status_code=401, detail="Admin session client binding changed")
            if policy.bind_user_agent and item.get("user_agent_hash") and not hmac.compare_digest(item["user_agent_hash"], _ua_binding(request)):
                self._forget_activity(nonce)
                raise HTTPException(status_code=401, detail="Admin session client binding changed")

            self._remember_activity(nonce, now)
            if now - persisted_last_seen >= self._touch_interval(policy):
                db.execute("UPDATE admin_security_sessions SET last_seen_at=? WHERE nonce=?", (now, nonce))
                db.commit()
                item["last_seen_at"] = now
            else:
                item["last_seen_at"] = effective_last_seen
            return item

    def mark_mfa(self, nonce: str) -> None:
        now = int(time.time())
        with contextlib.closing(self.connect()) as db:
            cur = db.execute("UPDATE admin_security_sessions SET mfa_verified_at=?,last_seen_at=? WHERE nonce=?", (now, now, nonce))
            db.commit()
            if cur.rowcount != 1:
                raise KeyError("Unknown admin session")
        self._remember_activity(nonce, now)

    def mark_reauth(self, nonce: str, until: int) -> None:
        now = int(time.time())
        with contextlib.closing(self.connect()) as db:
            cur = db.execute("UPDATE admin_security_sessions SET reauth_until=?,last_seen_at=? WHERE nonce=?", (int(until), now, nonce))
            db.commit()
            if cur.rowcount != 1:
                raise KeyError("Unknown admin session")
        self._remember_activity(nonce, now)

    def consume_totp_step(self, username: str, step: int) -> bool:
        """Atomically accept a TOTP time-step once per admin authenticator.

        The primary-key upsert serializes concurrent requests in SQLite. A
        previously accepted or older step cannot be replayed, even from a
        different browser session belonging to the same admin account.
        """
        now = int(time.time())
        with contextlib.closing(self.connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            cursor = db.execute(
                """
                INSERT INTO admin_totp_steps(username, last_step, accepted_at)
                VALUES(?, ?, ?)
                ON CONFLICT(username) DO UPDATE SET
                  last_step=excluded.last_step,
                  accepted_at=excluded.accepted_at
                WHERE admin_totp_steps.last_step < excluded.last_step
                """,
                (username, int(step), now),
            )
            accepted = cursor.rowcount == 1
            db.commit()
            return accepted

    def delete(self, nonce: str) -> None:
        self._forget_activity(nonce)
        with contextlib.closing(self.connect()) as db:
            db.execute("DELETE FROM admin_security_sessions WHERE nonce=?", (nonce,))
            db.commit()


# Exact local account routes only. No generic user DELETE, payments, settings,
# keys, or arbitrary suffix may use this optional default-off exception.
_CANONICAL_UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
_ACCESS_PATH = re.compile(rf"/api/users/potapoff/users/{_CANONICAL_UUID}/access\Z", re.ASCII)
_TEST_DELETE_PATH = re.compile(
    rf"/api/users/(?:potapoff|telegram-test)/users/{_CANONICAL_UUID}/test-hard-delete\Z", re.ASCII
)
_TEST_RECONCILE_PATH = re.compile(
    rf"/api/users/test-hard-delete-operations/{_CANONICAL_UUID}/reconcile\Z", re.ASCII
)


def _local_verified_admin(request: Request) -> bool:
    """Verified existing Admin session in this exact local HTTPS scope."""
    settings = request.app.state.settings
    policy = getattr(request.app.state, "security_policy", None)
    if (
        not settings.secure_cookie
        or set(settings.allowed_origins) != {LOCAL_ADMIN_ORIGIN}
        or not policy or not policy.require_mfa or not policy.require_reauth or not policy.bind_user_agent
        or request.headers.get("host") != LOCAL_ADMIN_HOST
    ):
        return False

    payload = getattr(request.state, "admin_payload", None)
    row = getattr(request.state, "admin_security_row", None)
    if not isinstance(payload, dict) or not isinstance(row, dict):
        return False
    try:
        now = int(time.time())
        return bool(
            payload.get("sub") == settings.admin_username
            and payload.get("remember_mode") != "pending"
            and isinstance(payload.get("nonce"), str)
            and row.get("nonce") == payload["nonce"]
            and row.get("username") == payload["sub"]
            and int(row["expires_at"]) == int(payload["exp"]) > now
            and int(row["issued_at"]) == int(payload["iat"])
            and 0 < int(row.get("mfa_verified_at") or 0) <= now + 60
            and row.get("user_agent_hash")
            and hmac.compare_digest(str(row["user_agent_hash"]), _ua_binding(request))
            and (not policy.bind_ip or row.get("ip_hash") and hmac.compare_digest(str(row["ip_hash"]), _ip_binding(request)))
        )
    except (KeyError, TypeError, ValueError):
        return False


def local_account_session_only_capability(request: Request, *, test_delete: bool = False) -> bool:
    if os.getenv("POTAPOFF_LOCAL_ACCOUNT_SESSION_ONLY") != "1":
        return False
    if test_delete and (
        os.getenv("POTAPOFF_LOCAL_TELEGRAM_TEST_MODE") != "1"
        or os.getenv("POTAPOFF_TEST_HARD_DELETE_SCOPE") != "local-telegram-test"
    ):
        return False
    return _local_verified_admin(request)


def local_test_price_session_only_capability(request: Request) -> bool:
    return (
        os.getenv("POTAPOFF_LOCAL_PRICE_SESSION_ONLY") == "1"
        and os.getenv("POTAPOFF_LOCAL_TELEGRAM_TEST_MODE") == "1"
        and _local_verified_admin(request)
    )


def local_test_price_session_only(request: Request) -> bool:
    """Only independent local TEST SOL/USDT pricing, never combined settings."""
    return (
        request.method == "PUT"
        and request.url.path == "/api/subscription-settings/telegram-test/prices"
        and request.headers.get("origin") == LOCAL_ADMIN_ORIGIN
        and request.headers.get("sec-fetch-site", "same-origin") == "same-origin"
        and request.headers.get("content-type", "").split(";", 1)[0].strip().lower() == "application/json"
        and local_test_price_session_only_capability(request)
    )


def local_account_session_only(request: Request, *, test_delete: bool | None = None) -> bool:
    """Both middleware and the exact handler require this strict mutation guard.

    Existing typed identity fields, canonical ownership, generation, signed free
    TEST proof, durable operation, independent Core/bridge and audit checks are
    still separately mandatory. This only removes duplicate password/TOTP.
    """
    access = request.method == "PUT" and bool(_ACCESS_PATH.fullmatch(request.url.path))
    deletion = request.method == "POST" and bool(
        _TEST_DELETE_PATH.fullmatch(request.url.path) or _TEST_RECONCILE_PATH.fullmatch(request.url.path)
    )
    if not (access or deletion) or (test_delete is not None and deletion != test_delete):
        return False
    return (
        request.headers.get("origin") == LOCAL_ADMIN_ORIGIN
        and request.headers.get("sec-fetch-site", "same-origin") == "same-origin"
        and request.headers.get("content-type", "").split(";", 1)[0].strip().lower() == "application/json"
        and local_account_session_only_capability(request, test_delete=deletion)
    )


def _dangerous_mutation(request: Request) -> bool:
    if request.method not in {"POST", "PUT", "PATCH", "DELETE"}:
        return False
    path = request.url.path
    if path in {"/api/login", "/api/logout", "/api/security/mfa/verify", "/api/security/reauth"} or path.endswith("/backtest"):
        return False
    if local_account_session_only(request) or local_test_price_session_only(request):
        return False
    # This route controls only the isolated Telegram TEST demo; the handler still
    # checks local origin, JSON schema, admin identity, current revision and audit.
    # Never make payment settings or other subscription mutations session-only.
    if (
        path == "/api/subscription-settings/telegram-test"
        and request.method == "PUT"
        and os.environ.get("POTAPOFF_LOCAL_TELEGRAM_TEST_MODE") == "1"
        and request.app.state.security_policy.require_mfa
        and (getattr(request.state, "admin_payload", None) or {}).get("remember_mode") != "verified"
        and (getattr(request.state, "admin_security_row", None) or {}).get("mfa_verified_at")
    ):
        return False
    return path.startswith("/api/")


def install_security(app: FastAPI) -> None:
    policy = SecurityPolicy.load(app)
    store = AdminSessionStore(app.state.settings.audit_db_path)
    app.state.security_policy = policy
    app.state.security_sessions = store
    router = APIRouter()

    def signed_payload(request: Request) -> dict[str, Any]:
        cached = getattr(request.state, "admin_payload", None)
        if isinstance(cached, dict):
            return cached
        token = request.cookies.get(app.state.settings.session_cookie, "")
        if not token:
            raise HTTPException(status_code=401, detail="Authentication required")
        payload = verify_session(app.state.settings, token)
        if app.state.audit.is_session_revoked(str(payload.get("nonce", ""))):
            raise HTTPException(status_code=401, detail="Authentication required")
        request.state.admin_payload = payload
        return payload

    def validated_session_row(request: Request, payload: dict[str, Any]) -> dict[str, Any]:
        cached = getattr(request.state, "admin_security_row", None)
        if isinstance(cached, dict) and str(cached.get("nonce", "")) == str(payload.get("nonce", "")):
            return cached
        row = store.validate_and_touch(payload, request, policy)
        request.state.admin_security_row = row
        return row

    def limiter_key(kind: str, request: Request, payload: dict[str, Any]) -> str:
        return f"{kind}:{_effective_client_ip(request)}:{payload.get('sub', 'unknown')}"

    @router.get("/api/security/session")
    def security_session(request: Request) -> dict[str, Any]:
        payload = signed_payload(request)
        row = validated_session_row(request, payload)
        now = int(time.time())
        return {
            "authenticated": True,
            "mfa_required": policy.require_mfa,
            "mfa_verified": bool(row.get("mfa_verified_at")),
            "reauth_required": policy.require_reauth,
            "reauth_valid": int(row.get("reauth_until") or 0) > now,
            "idle_timeout_seconds": REMEMBER_TTL_SECONDS if payload.get("remember_mode") == "verified" else policy.idle_timeout_seconds,
            "remembered": payload.get("remember_mode") == "verified",
            "expires_at": int(payload["exp"]),
        }

    @router.post("/api/security/mfa/verify")
    def verify_mfa(body: MfaBody, request: Request, response: Response) -> dict[str, Any]:
        payload = signed_payload(request)
        validated_session_row(request, payload)
        limiter = app.state.login_limiter
        key = limiter_key("mfa", request, payload)
        if not limiter.allow(key):
            app.state.audit.record(
                action="mfa",
                success=False,
                username=payload["sub"],
                ip_address=_effective_client_ip(request),
                details={"reason": "rate_limited"},
            )
            raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Too many attempts")
        matched_step = (
            verify_totp_step(policy.totp_secret, body.code)
            if policy.require_mfa
            else None
        )
        if policy.require_mfa and (
            matched_step is None or not store.consume_totp_step(payload["sub"], matched_step)
        ):
            limiter.record_failure(key)
            app.state.audit.record(
                action="mfa",
                success=False,
                username=payload["sub"],
                ip_address=_effective_client_ip(request),
                details={"reason": "invalid_or_replayed_totp"},
            )
            raise HTTPException(status_code=401, detail="Invalid MFA code")
        limiter.clear(key)
        remembered = payload.get("remember_mode") == "pending"
        if remembered:
            # Successful genuine MFA, not the password-only step, grants 7 days.
            if not (policy.require_mfa and policy.require_reauth and policy.bind_user_agent and request.headers.get("host") == LOCAL_ADMIN_HOST and request.headers.get("origin") == LOCAL_ADMIN_ORIGIN):
                raise HTTPException(status_code=403, detail="Remembered login is unavailable")
            settings = app.state.settings
            token = issue_session(settings, payload["sub"], remember_mode="verified")
            renewed = verify_session(settings, token)
            store.rotate_remembered_session(payload, renewed, request, policy)
            response.set_cookie(settings.session_cookie, token, max_age=REMEMBER_TTL_SECONDS, httponly=True, secure=True, samesite="strict", path="/")
        else:
            store.mark_mfa(str(payload["nonce"]))
        app.state.audit.record(action="mfa", success=True, username=payload["sub"], ip_address=_effective_client_ip(request), details={"remembered": remembered})
        return {"ok": True, "mfa_required": policy.require_mfa, "remembered": remembered}

    @router.post("/api/security/reauth")
    def reauth(body: ReauthBody, request: Request) -> dict[str, Any]:
        payload = signed_payload(request)
        row = validated_session_row(request, payload)
        if policy.require_mfa and not row.get("mfa_verified_at"):
            raise HTTPException(status_code=428, detail="MFA verification required first")

        limiter = app.state.login_limiter
        key = limiter_key("reauth", request, payload)
        if not limiter.allow(key):
            app.state.audit.record(
                action="reauth",
                success=False,
                username=payload["sub"],
                ip_address=_effective_client_ip(request),
                details={"reason": "rate_limited"},
            )
            raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Too many attempts")

        if not check_admin_password(app.state.settings, payload["sub"], body.password):
            limiter.record_failure(key)
            app.state.audit.record(action="reauth", success=False, username=payload["sub"], ip_address=_effective_client_ip(request))
            raise HTTPException(status_code=401, detail="Invalid credentials")
        matched_step = (
            verify_totp_step(policy.totp_secret, body.code)
            if policy.require_mfa
            else None
        )
        if policy.require_mfa and (
            matched_step is None or not store.consume_totp_step(payload["sub"], matched_step)
        ):
            limiter.record_failure(key)
            app.state.audit.record(
                action="reauth",
                success=False,
                username=payload["sub"],
                ip_address=_effective_client_ip(request),
                details={"reason": "invalid_or_replayed_totp"},
            )
            raise HTTPException(status_code=401, detail="Invalid MFA code")
        limiter.clear(key)
        until = int(time.time()) + policy.reauth_ttl_seconds
        store.mark_reauth(str(payload["nonce"]), until)
        app.state.audit.record(
            action="reauth",
            success=True,
            username=payload["sub"],
            ip_address=_effective_client_ip(request),
            details={"valid_until": until},
        )
        return {"ok": True, "valid_until": until}

    app.include_router(router)

    @app.middleware("http")
    async def admin_security_session_middleware(request: Request, call_next):
        path = request.url.path
        if not path.startswith("/api/") or path in {"/api/health", "/api/login", "/api/login/options"}:
            return await call_next(request)
        token = request.cookies.get(app.state.settings.session_cookie, "")
        if not token:
            return await call_next(request)
        payload: dict[str, Any] | None = None
        try:
            payload = verify_session(app.state.settings, token)
            if app.state.audit.is_session_revoked(str(payload.get("nonce", ""))):
                raise HTTPException(status_code=401, detail="Authentication required")
            if payload.get("remember_mode") and (
                request.headers.get("host") != LOCAL_ADMIN_HOST
                or (request.method not in {"GET", "HEAD", "OPTIONS"} and request.headers.get("origin") != LOCAL_ADMIN_ORIGIN)
            ):
                raise HTTPException(status_code=403, detail="Cross-site request rejected")
            row = store.validate_and_touch(payload, request, policy)
            request.state.admin_payload = payload
            request.state.admin_security_row = row
            if path == "/api/logout":
                response = await call_next(request)
                store.delete(str(payload["nonce"]))
                return response
            if policy.require_mfa and path not in {"/api/security/mfa/verify", "/api/security/session"} and not row.get("mfa_verified_at"):
                from fastapi.responses import JSONResponse

                return JSONResponse(status_code=428, content={"detail": "MFA verification required", "code": "mfa_required"})
            if policy.require_reauth and _dangerous_mutation(request) and int(row.get("reauth_until") or 0) <= int(time.time()):
                from fastapi.responses import JSONResponse

                return JSONResponse(status_code=428, content={"detail": "Recent re-authentication required", "code": "reauth_required"})
            return await call_next(request)
        except HTTPException as exc:
            if exc.status_code == 401 and payload is not None:
                nonce = str(payload.get("nonce", ""))
                try:
                    app.state.audit.revoke_session(nonce, int(payload.get("exp", 0)))
                finally:
                    store.delete(nonce)
            from fastapi.responses import JSONResponse

            return JSONResponse(status_code=exc.status_code, content={"detail": str(exc.detail)})
