"""TEST-only website tariff settings in the existing authenticated admin tab."""
from __future__ import annotations

import time

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from .auth import require_admin
from .telegram_test_demo import ORIGINS, _require_test_mfa
from .telegram_test_demo_store import PolicyUnavailable, StaleRevision, configured_directory
from .test_website_prices_store import MAX_UNITS, output, read_prices, set_prices


class PriceEdit(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    monthly_price_sol: str = Field(min_length=1, max_length=28)
    monthly_price_usdt: str = Field(min_length=1, max_length=28)
    expected_revision: int = Field(ge=0, le=MAX_UNITS)


def response(p):
    return JSONResponse(output(p), headers={"Cache-Control": "no-store"})


def router() -> APIRouter:
    r = APIRouter(prefix="/telegram-test/prices")

    @r.get("")
    def state(request: Request, admin=Depends(require_admin)):
        _require_test_mfa(request)
        try:
            return response(read_prices(configured_directory()))
        except PolicyUnavailable:
            raise HTTPException(503, "Тестовое хранилище тарифов недоступно") from None

    @r.put("")
    def update(body: PriceEdit, request: Request, admin=Depends(require_admin)):
        _require_test_mfa(request)
        if (request.headers.get("origin") not in ORIGINS or
                request.headers.get("sec-fetch-site", "same-origin") != "same-origin" or
                request.headers.get("content-type", "").split(";", 1)[0].lower() != "application/json"):
            raise HTTPException(403, "Same-origin local admin required")
        # A DEMO-only middleware exemption must never be inherited by tariff changes.
        if int(request.state.admin_security_row.get("reauth_until") or 0) <= int(time.time()):
            return JSONResponse({"code": "reauth_required", "detail": "Recent re-authentication required"}, status_code=428)
        try:
            p = set_prices(configured_directory(), body.monthly_price_sol, body.monthly_price_usdt, body.expected_revision)
        except StaleRevision:
            raise HTTPException(409, "Тариф уже изменён. Обновите вкладку и проверьте новые цены.") from None
        except ValueError:
            raise HTTPException(422, "Проверьте цены: неотрицательные суммы, SOL до 9 знаков, USDT до 6.") from None
        except PolicyUnavailable:
            raise HTTPException(503, "Тестовое хранилище тарифов недоступно") from None
        request.app.state.audit.record(action="test_website_prices_update", success=True, username=admin["sub"],
                                       resource="test-website.monthly-prices", details={
                                           "revision": p.revision, "sol_units": str(p.sol_units),
                                           "usdt_units": str(p.usdt_units)})
        return response(p)

    return r
