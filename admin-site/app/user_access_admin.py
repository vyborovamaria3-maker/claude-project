"""Control Center proxy for narrow reversible Core access changes."""

from __future__ import annotations

import os
import time
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from .auth import require_admin
from .security_v2 import (
    _effective_client_ip,
    local_account_session_only,
    local_account_session_only_capability,
)
from .user_access_policy import (
    CORE_ID,
    CORE_TABLE,
    MAX_GENERATION,
    canonical_account,
    canonical_source,
)


class AccessBody(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    active: bool
    expected_active: bool
    expected_generation: int = Field(ge=0, le=MAX_GENERATION)
    confirm_user_id: str | None = Field(default=None, min_length=36, max_length=36)


def _backend_config() -> tuple[str, str]:
    url = os.getenv("POTAPOFF_BACKEND_URL", "http://backend:8000").strip().rstrip("/")
    key = os.getenv("POTAPOFF_USER_ACCESS_ADMIN_KEY", "").strip()
    if not 32 <= len(key) <= 512 or key == os.getenv("POTAPOFF_SUBSCRIPTION_ADMIN_KEY", "").strip():
        raise HTTPException(503, "Account access management is not configured")
    try:
        parsed = urlsplit(url)
        if (
            parsed.scheme not in {"http", "https"} or not parsed.hostname
            or parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment
        ):
            raise ValueError()
        if parsed.port is not None and not 0 < parsed.port <= 65535:
            raise ValueError()
    except ValueError:
        raise HTTPException(503, "Account access management is not configured") from None
    return url, key


def _check_security(request: Request) -> None:
    # Do not silently downgrade this operation if a custom/test Admin instance
    # disables MFA/re-auth or mounts the router without security middleware.
    settings = request.app.state.settings
    policy = getattr(request.app.state, "security_policy", None)
    if not policy or not policy.require_mfa or not policy.require_reauth:
        raise HTTPException(503, "Account access management requires MFA and re-authentication")
    origin = request.headers.get("origin", "").rstrip("/")
    allowed = set(settings.allowed_origins)
    if not allowed:
        host = request.headers.get("host", "")
        allowed = {f"http://{host}", f"https://{host}"}
    if not origin or origin not in allowed:
        raise HTTPException(403, "Same-origin request required")
    if request.headers.get("content-type", "").split(";", 1)[0].lower() != "application/json":
        raise HTTPException(415, "JSON request required")
    row = getattr(request.state, "admin_security_row", None)
    if not isinstance(row, dict) or not row.get("mfa_verified_at"):
        raise HTTPException(403, "MFA verification required")
    if int(row.get("reauth_until") or 0) <= int(time.time()):
        raise HTTPException(403, "Recent re-authentication required")


def _read_canonical(request: Request, source_id: str, table: str, user_id: UUID) -> dict[str, Any]:
    # Refuse external/demo User rows even if they reuse a canonical UUID.
    if source_id != CORE_ID or table != CORE_TABLE:
        raise HTTPException(403, "Read-only source; account cannot be changed here")
    try:
        source = request.app.state.registry.get(source_id)
    except ValueError:
        raise HTTPException(404, "Canonical source unavailable") from None
    if not canonical_source(source):
        raise HTTPException(403, "Read-only source; account cannot be changed here")
    try:
        with source.connect() as db:
            row = db.execute(
                'SELECT id, email, is_active, is_superuser, auth_generation '
                'FROM "public"."users" WHERE id=%s',
                (user_id,),
            ).fetchone()
    except Exception:
        raise HTTPException(503, "Canonical account state unavailable") from None
    if row is None:
        raise HTTPException(404, "Account not found")
    if str(row["id"]) != str(user_id):
        raise HTTPException(409, "Account state changed; refresh")
    result = canonical_account(source, table, dict(row))
    if result is None:
        raise HTTPException(403, "Protected or unverified account")
    return result


async def _change_backend(
    user_id: UUID, body: AccessBody, operator: str,
) -> dict[str, Any]:
    url, key = _backend_config()
    payload = {**body.model_dump(exclude={"confirm_user_id"}), "operator": operator}
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(8.0, connect=3.0),
            follow_redirects=False, trust_env=False,
        ) as client:
            response = await client.put(
                f"{url}/api/v1/users/admin/{user_id}/access",
                headers={"X-User-Access-Admin-Key": key},
                json=payload,
            )
    except httpx.RequestError:
        raise HTTPException(503, "Core result not confirmed; refresh account state") from None
    if response.status_code in {403, 404, 409}:
        raise HTTPException(response.status_code, "Core rejected access change; refresh account state")
    if response.status_code != 200:
        raise HTTPException(503, "Core result not confirmed; refresh account state")
    try:
        result = response.json()
    except ValueError:
        raise HTTPException(502, "Core result not confirmed; refresh account state") from None
    changed = body.active != body.expected_active
    if (
        not isinstance(result, dict)
        or result.get("id") != str(user_id)
        or result.get("active") is not body.active
        or result.get("changed") is not changed
        or type(result.get("generation")) is not int
        or result["generation"] != body.expected_generation + int(changed)
    ):
        raise HTTPException(502, "Core result not confirmed; refresh account state")
    return {
        "id": str(user_id), "active": result["active"],
        "generation": result["generation"], "changed": result["changed"],
    }


def build_user_access_router() -> APIRouter:
    router = APIRouter(prefix="/api/users", tags=["user-access"])

    @router.get("/access-capability")
    def capability(request: Request, admin=Depends(require_admin)) -> dict[str, bool]:
        del admin
        policy = getattr(request.app.state, "security_policy", None)
        try:
            _backend_config()
            source = request.app.state.registry.get(CORE_ID)
            enabled = bool(
                policy and policy.require_mfa and policy.require_reauth
                and canonical_source(source)
            )
        except (HTTPException, ValueError):
            enabled = False
        return {"configured": enabled, "session_only": enabled and local_account_session_only_capability(request)}

    @router.put("/{source_id}/{table}/{user_id}/access")
    async def set_access(
        source_id: str, table: str, user_id: UUID,
        body: AccessBody, request: Request, admin=Depends(require_admin),
    ) -> dict[str, Any]:
        session_only = local_account_session_only(request, test_delete=False)
        if not session_only:
            _check_security(request)
        action = "user_access_enable" if body.active else "user_access_disable"
        resource = f"{CORE_ID}.{CORE_TABLE}:{user_id}"
        status_code = 200
        details: dict[str, Any] = {"expected_generation": body.expected_generation}
        try:
            if (session_only or body.confirm_user_id is not None) and body.confirm_user_id != str(user_id):
                raise HTTPException(403, "Exact selected account confirmation required")
            # Synchronous read-only pool work must not block other Admin requests.
            from starlette.concurrency import run_in_threadpool

            row = await run_in_threadpool(_read_canonical, request, source_id, table, user_id)
            if row["active"] is not body.expected_active or row["generation"] != body.expected_generation:
                raise HTTPException(409, "Account state changed; refresh")
            result = await _change_backend(user_id, body, admin["sub"])
            details.update(generation=result["generation"], changed=result["changed"])
        except HTTPException as exc:
            status_code = exc.status_code
            raise
        except Exception:
            status_code = 503
            raise HTTPException(503, "Core result not confirmed; refresh account state") from None
        finally:
            request.app.state.audit.record(
                action=action, success=status_code == 200,
                username=admin["sub"], ip_address=_effective_client_ip(request),
                resource=resource, details={**details, "status_code": status_code},
            )
        return result

    return router
