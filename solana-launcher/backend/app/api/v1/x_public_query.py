"""Exact subscriber-only on-demand X route. Must be included by social_router."""
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse

from app.api.deps import get_current_subscriber
from app.services.telegram_ticker_proof import verify_ticker
from app.services.x_public_bridge import query_public_x, valid_mint

router = APIRouter()


@router.post("/x/public-query/{mint}")
async def public_x_query(
    mint: str, request: Request, current_user=Depends(get_current_subscriber)
) -> JSONResponse:
    origin = request.headers.get("origin")
    try:
        cross_origin = bool(origin and urlsplit(origin).netloc != request.headers.get("host"))
    except ValueError:
        cross_origin = True
    if cross_origin or request.headers.get("sec-fetch-site") == "cross-site":
        raise HTTPException(status_code=403, detail="Same-origin request required")
    if request.query_params or not valid_mint(mint):
        raise HTTPException(status_code=400, detail="Invalid public X request")
    async for chunk in request.stream():
        if chunk:
            raise HTTPException(status_code=400, detail="Request body not allowed")
    ticker = verify_ticker(mint, request.headers.get("x-potapoff-x-ticker-proof"), purpose="x")
    code, report = await query_public_x(mint, ticker)
    return JSONResponse(report, status_code=code, headers={"Cache-Control": "private, no-store"})
