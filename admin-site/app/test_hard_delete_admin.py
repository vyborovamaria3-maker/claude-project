"""Separate irreversible local TEST deletion authorization; never a generic user DELETE."""
from __future__ import annotations

import os
import re
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from .auth import require_admin
from .security_v2 import (
    _effective_client_ip,
    local_account_session_only,
    local_account_session_only_capability,
)
from .user_access_admin import _backend_config, _check_security, _read_canonical
from .user_access_policy import CORE_ID, CORE_TABLE, MAX_GENERATION

TEST_ID = "telegram-test"
TEST_ROLE = "test-miniapp"
SCOPE = "telegram-test-demo-hard-delete"
TG_ID = re.compile(r"[1-9][0-9]{0,18}\Z", re.ASCII)
LOGIN = re.compile(r"[A-Za-z0-9_]{4,32}\Z", re.ASCII)
GRANT = re.compile(r"[a-f0-9]{64}\Z", re.ASCII)


class ReconcileBody(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    confirm_operation_id: str = Field(min_length=36, max_length=36)


class HardDeleteBody(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    operation_id: str = Field(min_length=36, max_length=36)
    confirm_user_id: str = Field(min_length=36, max_length=36)
    expected_generation: int = Field(ge=0, le=MAX_GENERATION)


def _config() -> tuple[str, str, str, str]:
    url, access_key = _backend_config()
    core_key = os.getenv("POTAPOFF_TEST_DELETE_CORE_ADMIN_KEY", "").strip()
    test_key = os.getenv("POTAPOFF_TEST_DELETE_BRIDGE_KEY", "").strip()
    test_url = os.getenv("POTAPOFF_TEST_DELETE_BRIDGE_URL", "").strip().rstrip("/")
    other = {access_key, *(os.getenv(k, "").strip() for k in (
        "POTAPOFF_SUBSCRIPTION_ADMIN_KEY", "ADMIN_SESSION_SECRET", "ADMIN_PASSWORD",
        "ADMIN_PASSWORD_HASH", "ADMIN_TOTP_SECRET", "POTAPOFF_TEST_CREDENTIAL_SYNC_KEY",
        "POTAPOFF_TEST_DELETE_ISSUER_KEY",
    ))}
    if (
        os.getenv("POTAPOFF_LOCAL_TELEGRAM_TEST_MODE") != "1"
        or os.getenv("POTAPOFF_TEST_HARD_DELETE_SCOPE") != "local-telegram-test"
        or os.getenv("POTAPOFF_TEST_DELETE_ISSUER_KEY", "").strip()
        or not all(32 <= len(k) <= 512 and k not in other for k in (core_key, test_key))
        or core_key == test_key
    ):
        raise HTTPException(503, "Local TEST hard delete is not configured")
    try:
        p = urlsplit(test_url)
        if (
            p.scheme not in {"http", "https"} or p.hostname not in {"localhost", "127.0.0.1", "::1", "host.docker.internal"}
            or p.username or p.password or p.path or p.query or p.fragment
            or p.port is None or not 0 < p.port <= 65535
        ):
            raise ValueError()
    except ValueError:
        raise HTTPException(503, "Local TEST bridge is not configured") from None
    return url, core_key, test_url, test_key


def _check_test_delete_security(request: Request) -> None:
    # Independent route gate: only the exact, explicitly enabled local TEST
    # operation can use an already MFA-verified Admin session. All proof and
    # typed confirmation checks still run below, and the normal security guard
    # remains unchanged for every other account access or payment route.
    if not local_account_session_only(request, test_delete=True):
        _check_security(request)


def _source(request: Request):
    try:
        src = request.app.state.registry.get(TEST_ID)
    except ValueError:
        raise HTTPException(503, "Verified TEST projection unavailable") from None
    if src.config.id != TEST_ID or src.config.kind != "sqlite" or src.config.role != TEST_ROLE:
        raise HTTPException(403, "Untrusted TEST projection")
    return src


def _utc(value: object) -> datetime:
    if isinstance(value, datetime):
        d = value
    elif isinstance(value, str):
        d = datetime.fromisoformat(value.replace("Z", "+00:00"))
    else:
        raise ValueError()
    return d.replace(tzinfo=UTC) if d.tzinfo is None else d.astimezone(UTC)


def _read_test(request: Request, uid: UUID) -> dict[str, str]:
    src = _source(request)
    try:
        with src.connect() as db:
            scope = db.execute("SELECT scope FROM test_projection_meta LIMIT 2").fetchall()
            if len(scope) != 1 or scope[0]["scope"] != "telegram-test-only":
                raise ValueError()
            rows = db.execute(
                "SELECT id,email,telegram_id,is_superuser,subscription_expires_at "
                "FROM users WHERE replace(lower(id),'-','')=? LIMIT 2", (uid.hex,),
            ).fetchall()
            if len(rows) != 1:
                raise ValueError()
            row = dict(rows[0])
            tg = str(row.get("telegram_id") or "")
            login = row.get("email")
            expiry = _utc(row.get("subscription_expires_at"))
            if (
                UUID(str(row["id"])) != uid or not TG_ID.fullmatch(tg)
                or not isinstance(login, str) or not LOGIN.fullmatch(login) or row.get("is_superuser") != 0
            ):
                raise ValueError()
            logs = db.execute(
                "SELECT telegram_identity_source,created_at FROM auth_logs "
                "WHERE replace(lower(user_id),'-','')=? AND CAST(telegram_id AS TEXT)=? "
                "AND event_type='telegram_login' AND provider='telegram' AND success=1 "
                "ORDER BY created_at DESC LIMIT 2", (uid.hex, tg),
            ).fetchall()
            if not logs or logs[0]["telegram_identity_source"] != "signed_init_data":
                raise ValueError()
            if len(logs) == 2 and _utc(logs[0]["created_at"]) == _utc(logs[1]["created_at"]):
                raise ValueError()
            orders = db.execute(
                "SELECT order_id,total_amount,access_days,paid_at FROM subscription_orders "
                "WHERE CAST(telegram_user_id AS TEXT)=? AND login=? "
                "AND currency='DEMO' AND status='paid' LIMIT 2", (tg, login),
            ).fetchall()
            if (
                len(orders) != 1 or not GRANT.fullmatch(str(orders[0]["order_id"]))
                or Decimal(str(orders[0]["total_amount"])) != 0 or int(orders[0]["access_days"]) <= 0
                or orders[0]["paid_at"] is None
            ):
                raise ValueError()
            return {"telegram_id": tg, "login": login, "expires_at": expiry.isoformat(),
                    "demo_grant_id": str(orders[0]["order_id"])}
    except (ValueError, KeyError, TypeError, InvalidOperation):
        raise HTTPException(409, "Exact verified zero-cost TEST grant unavailable") from None
    except Exception:
        raise HTTPException(503, "Verified TEST projection unavailable") from None


def _validate_receipt(data: object, oid: str, uid: UUID, gen: int, allowed: set[str],
                      legacy_grant: str | None = None) -> str:
    if (
        not isinstance(data, dict) or data.get("operation_id") != oid or data.get("user_id") != str(uid)
        or type(data.get("revoked_generation")) is not int or data["revoked_generation"] != gen
        or data.get("status") not in allowed
        or (gen == 0 and (legacy_grant is None or data.get("legacy_grant_digest") != legacy_grant))
    ):
        raise HTTPException(502, "Deletion receipt not confirmed; reconcile without repeating")
    return data["status"]


async def _start(uid: UUID, oid: str, gen: int, binding: dict[str, str], operator: str) -> dict[str, Any]:
    url, core_key, test_url, test_key = _config()
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(8.0, connect=3.0), follow_redirects=False, trust_env=False,
        ) as client:
            legacy = gen == 0
            endpoint = (f"{url}/api/v1/users/admin/test-only/{uid}/hard-delete" if legacy
                        else f"{url}/api/v1/users/admin/{uid}/test-hard-delete")
            grant = binding["demo_grant_id"] if legacy else None
            response = await client.post(
                endpoint,
                headers={"X-Test-Account-Delete-Admin-Key": core_key},
                json={"operation_id": oid, **binding, "revoked_generation": gen, "operator": operator},
            )
            if response.status_code in {403, 404, 409}:
                raise HTTPException(response.status_code, "Core denied TEST deletion; refresh")
            if response.status_code != 200:
                return {"operation_id": oid, "status": "pending", "message": "Core result unconfirmed; reconcile"}
            status = _validate_receipt(response.json(), oid, uid, gen, {"authorized", "prepared", "core_deleted", "completed"}, grant)
            if status != "authorized":
                # Never automatically replay destructive operations. TEST
                # orchestrator has its durable pending state for reconciliation.
                return {"operation_id": oid, "status": "pending", "message": "Operation already exists; reconcile"}
            # TEST orchestrator owns the issuer key and verifies the Core grant.
            # Admin has neither issuer key nor raw bot credential.
            response = await client.post(
                f"{test_url}/api/v1/test-admin/hard-delete/prepare",
                headers={"X-Test-Hard-Delete-Admin-Key": test_key},
                json={"operation_id": oid, "user_id": str(uid), "telegram_id": binding["telegram_id"],
                      "revoked_generation": gen, "scope": SCOPE,
                      **({"legacy_grant_digest": grant} if legacy else {})},
            )
            if response.status_code != 200:
                return {"operation_id": oid, "status": "pending", "message": "TEST gate awaits reconciliation"}
            status = _validate_receipt(response.json(), oid, uid, gen, {"prepared", "pending", "completed"}, grant)
            return {"operation_id": oid, "status": "completed" if status == "completed" else "pending"}
    except (httpx.RequestError, ValueError):
        return {"operation_id": oid, "status": "pending", "message": "Deletion response unknown; reconcile, do not repeat"}


def build_test_hard_delete_router() -> APIRouter:
    router = APIRouter(prefix="/api/users", tags=["local-test-hard-delete"])

    @router.get("/test-hard-delete-capability")
    def capability(request: Request, response: Response, admin=Depends(require_admin)) -> dict[str, bool]:
        del admin
        response.headers["Cache-Control"] = "private, no-store, max-age=0"
        policy = getattr(request.app.state, "security_policy", None)
        try:
            _config()
            _source(request)
            configured = bool(policy and policy.require_mfa and policy.require_reauth)
            return {"configured": configured, "session_only": configured and local_account_session_only_capability(request, test_delete=True)}
        except HTTPException:
            return {"configured": False}

    @router.get("/test-hard-delete-operations/{operation_id}")
    async def operation_status(operation_id: UUID, request: Request, response: Response,
                               admin=Depends(require_admin)) -> dict[str, Any]:
        del request, admin
        response.headers["Cache-Control"] = "private, no-store, max-age=0"
        url, key, _, _ = _config()
        oid = str(operation_id)
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(5.0, connect=3.0), follow_redirects=False, trust_env=False,
            ) as client:
                result = await client.get(f"{url}/api/v1/users/admin/test-hard-delete/{oid}/status",
                                          headers={"X-Test-Account-Delete-Admin-Key": key})
            if result.status_code == 404:
                raise HTTPException(404, "TEST deletion operation unavailable")
            if result.status_code != 200:
                raise HTTPException(503, "TEST deletion status unavailable")
            data = result.json()
            if (
                data.get("operation_id") != oid or data.get("status") not in
                {"authorized", "prepared", "core_deleted", "completed"}
                or type(data.get("revoked_generation")) is not int
            ):
                raise ValueError()
            return {"operation_id": oid, "status": data["status"],
                    "revoked_generation": data["revoked_generation"]}
        except (httpx.RequestError, ValueError, TypeError):
            raise HTTPException(503, "TEST deletion status unavailable") from None

    @router.post("/test-hard-delete-operations/{operation_id}/reconcile")
    async def reconcile(operation_id: UUID, body: ReconcileBody, request: Request,
                        response: Response, admin=Depends(require_admin)) -> dict[str, Any]:
        response.headers["Cache-Control"] = "private, no-store, max-age=0"
        _check_test_delete_security(request)
        oid = str(operation_id)
        code = 200
        details: dict[str, Any] = {}
        try:
            if body.confirm_operation_id != oid:
                raise HTTPException(403, "Typed exact operation confirmation required")
            _, _, test_url, test_key = _config()
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(8.0, connect=3.0), follow_redirects=False, trust_env=False,
            ) as client:
                result = await client.post(f"{test_url}/api/v1/test-admin/hard-delete/reconcile",
                    headers={"X-Test-Hard-Delete-Admin-Key": test_key}, json={"operation_id": oid})
            if result.status_code == 404:
                raise HTTPException(404, "TEST deletion operation unavailable")
            if result.status_code != 200:
                code = 202
                response.status_code = 202
                return {"operation_id": oid, "status": "pending", "action": "manual_reconcile_required"}
            data = result.json()
            if (
                data.get("operation_id") != oid or data.get("status") not in {"pending", "completed"}
                or data.get("action") not in {None, "manual_core_commit_required", "manual_reconcile_required"}
            ):
                raise ValueError()
            details["result"] = data["status"]
            if data["status"] == "pending":
                code = 202
                response.status_code = 202
            return {"operation_id": oid, "status": data["status"], "action": data.get("action")}
        except HTTPException as exc:
            code = exc.status_code
            raise
        except (httpx.RequestError, ValueError, TypeError):
            code = 202
            response.status_code = 202
            return {"operation_id": oid, "status": "pending", "action": "manual_reconcile_required"}
        finally:
            request.app.state.audit.record(
                action="test_hard_delete_reconcile", success=code == 200,
                username=admin["sub"], ip_address=_effective_client_ip(request),
                resource=f"local-test-delete:{oid}", details={**details, "status_code": code},
            )

    @router.get("/{source_id}/{table}/{user_id}/test-hard-delete-eligibility")
    async def eligibility(source_id: str, table: str, user_id: UUID, request: Request,
                          response: Response, admin=Depends(require_admin)) -> dict[str, bool]:
        del admin
        response.headers["Cache-Control"] = "private, no-store, max-age=0"
        try:
            _config()
            if source_id == TEST_ID and table == CORE_TABLE:
                try:
                    await run_in_threadpool(_read_canonical, request, CORE_ID, CORE_TABLE, user_id)
                    return {"eligible": False}
                except HTTPException as exc:
                    if exc.status_code != 404 or exc.detail != "Account not found":
                        return {"eligible": False}
            else:
                row = await run_in_threadpool(_read_canonical, request, source_id, table, user_id)
                if row["active"] is not False or row["generation"] < 1:
                    return {"eligible": False}
            await run_in_threadpool(_read_test, request, user_id)
            return {"eligible": True}
        except HTTPException:
            return {"eligible": False}

    @router.post("/{source_id}/{table}/{user_id}/test-hard-delete")
    async def hard_delete(source_id: str, table: str, user_id: UUID, body: HardDeleteBody,
                          request: Request, response: Response, admin=Depends(require_admin)) -> dict[str, Any]:
        response.headers["Cache-Control"] = "private, no-store, max-age=0"
        _check_test_delete_security(request)
        try:
            oid = str(UUID(body.operation_id))
            if oid != body.operation_id:
                raise ValueError()
        except ValueError:
            raise HTTPException(422, "Invalid deletion operation") from None
        status_code = 200
        details: dict[str, Any] = {"expected_generation": body.expected_generation}
        try:
            if table != CORE_TABLE or body.confirm_user_id != str(user_id):
                raise HTTPException(403, "Typed exact UUID confirmation required")
            if source_id == TEST_ID and body.expected_generation == 0:
                # This exact TEST-only row must not have any canonical association.
                # The authoritative Core endpoint independently checks all identity/history.
                try:
                    await run_in_threadpool(_read_canonical, request, CORE_ID, CORE_TABLE, user_id)
                except HTTPException as exc:
                    if exc.status_code != 404 or exc.detail != "Account not found":
                        raise
                else:
                    raise HTTPException(409, "Canonical account exists; use its access controls")
                details["scope"] = "legacy-test-only"
            elif source_id == CORE_ID and body.expected_generation >= 1:
                row = await run_in_threadpool(_read_canonical, request, source_id, table, user_id)
                if row["active"] is not False or row["generation"] != body.expected_generation:
                    raise HTTPException(409, "Disable account first; state changed, refresh")
            else:
                raise HTTPException(403, "Untrusted TEST deletion source")
            binding = await run_in_threadpool(_read_test, request, user_id)
            result = await _start(user_id, oid, body.expected_generation, binding, admin["sub"])
            details["result"] = result["status"]
            if result["status"] != "completed":
                status_code = 202
                response.status_code = 202
        except HTTPException as exc:
            status_code = exc.status_code
            raise
        except Exception:
            status_code = 503
            raise HTTPException(503, "Deletion outcome unknown; reconcile, do not repeat") from None
        finally:
            # Operation ID only; omit target UUID/login/TGID from immutable audit.
            request.app.state.audit.record(
                action="test_hard_delete", success=status_code == 200,
                username=admin["sub"], ip_address=_effective_client_ip(request),
                resource=f"local-test-delete:{oid}", details={**details, "status_code": status_code},
            )
        return result

    return router
