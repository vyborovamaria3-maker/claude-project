"""No connection to the production subscription backend, even when TEST configuration fails."""
from __future__ import annotations

import os
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from .auth import require_admin
from .telegram_test_demo_store import (
    Policy, PolicyUnavailable, StaleRevision, configured_directory, read, set_enabled,
)

ORIGINS = {"https://localhost:28444", "https://127.0.0.1:28444", "https://[::1]:28444"}


class TestDemoUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    enabled: bool
    expected_revision: int = Field(ge=0)


def _require_test_mfa(request: Request) -> None:
    if os.environ.get("POTAPOFF_LOCAL_TELEGRAM_TEST_MODE") != "1":
        raise HTTPException(404, "Test profile not configured")
    row = getattr(request.state, "admin_security_row", None)
    if not row or not row.get("mfa_verified_at"):
        raise HTTPException(403, "Verified admin MFA session required")


def _output(p: Policy) -> dict[str, Any]:
    return {"scope": "telegram-test-only", "bot": "testpotapoffbot", "enabled": p.enabled,
            "revision": p.revision, "demo_days": 7, "payments_enabled": False}


def router() -> APIRouter:
    r = APIRouter(prefix="/telegram-test")

    @r.get("")
    def state(request: Request, admin=Depends(require_admin)):
        _require_test_mfa(request)
        try:
            return _output(read(configured_directory()))
        except PolicyUnavailable:
            raise HTTPException(503, "Test policy unavailable") from None

    @r.put("")
    def change(body: TestDemoUpdate, request: Request, admin=Depends(require_admin)):
        _require_test_mfa(request)
        if (request.headers.get("origin") not in ORIGINS or
                request.headers.get("sec-fetch-site", "same-origin") != "same-origin" or
                request.headers.get("content-type", "").split(";", 1)[0].lower() != "application/json"):
            raise HTTPException(403, "Same-origin local admin required")
        try:
            p = set_enabled(configured_directory(), body.enabled, body.expected_revision)
        except StaleRevision:
            raise HTTPException(409, "Test settings changed; reload them") from None
        except PolicyUnavailable:
            raise HTTPException(503, "Test policy unavailable") from None
        request.app.state.audit.record(action="telegram_test_demo_update", success=True,
                                       username=admin["sub"], resource="test-miniapp.demo-policy",
                                       details={"enabled": p.enabled, "revision": p.revision})
        return _output(p)

    return r
