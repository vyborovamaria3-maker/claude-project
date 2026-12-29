"""Checkout-only password sign-in for active accounts even when their subscription expired.
This cookie is not the normal access token and cannot authenticate against normal application APIs.
"""

from __future__ import annotations

import hashlib
import os
import time
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import jwt
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.api.deps import SESSION_COOKIE, get_current_user, oauth2_scheme
from app.api.v1.auth import _rate_limit
from app.core.rate_limit import make_limit_key
from app.core.security import pwd_context, verify_password
from app.core.user_access import generation_matches
from app.db.session import get_db
from app.middleware.client_ip import get_client_ip
from app.models.user import User
from app.services.users import get_user_by_id

router = APIRouter()
RENEW_COOKIE = "potapoff_renewal"
COOKIE_PATH = "/api/v1/web-subscriptions"
AUD = "potapoff.website.subscription-renewal"
ISS = "potapoff.website.checkout"
TTL = 600


class RenewalCredentials(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    login: str = Field(min_length=4, max_length=32)
    password: str = Field(min_length=32, max_length=32)


def _origin():
    if os.getenv("POTAPOFF_WEB_SUBSCRIPTION_ENABLED") != "1":
        raise HTTPException(404, "Not found")
    origin = os.getenv("POTAPOFF_WEB_SUBSCRIPTION_ORIGIN", "")
    try:
        split = urlsplit(origin)
        if (
            split.scheme != "https"
            or not split.hostname
            or split.username
            or split.password
            or split.query
            or split.fragment
            or split.path
        ):
            raise ValueError()
        if split.port is not None and not 0 < split.port <= 65535:
            raise ValueError()
    except ValueError:
        raise HTTPException(503, "Checkout origin not configured") from None
    return origin


@router.post("/renewal-login")
async def renewal_login(
    body: RenewalCredentials, request: Request, session: AsyncSession = Depends(get_db)
):
    origin = _origin()
    if (
        request.headers.get("origin") != origin
        or request.headers.get("sec-fetch-site") != "same-origin"
        or request.headers.get("content-type", "").split(";", 1)[0].lower() != "application/json"
    ):
        raise HTTPException(403, "Same-origin site required")
    # Use existing shared limiter; operators must not enable in production without Redis.
    key = hashlib.sha256(body.login.casefold().encode("utf-8")).hexdigest()
    await _rate_limit(
        request,
        key=make_limit_key("renew_login", "ip", get_client_ip(request)),
        limit=5,
        window_seconds=60,
    )
    await _rate_limit(
        request, key=make_limit_key("renew_login", "account", key), limit=8, window_seconds=300
    )
    user = await session.scalar(select(User).where(User.email == body.login).limit(1))
    if user is None or not user.hashed_password:
        await run_in_threadpool(pwd_context.dummy_verify)
        valid = False
    else:
        try:
            valid = await run_in_threadpool(verify_password, body.password, user.hashed_password)
        except (ValueError, TypeError):
            valid = False
    if not valid or user is None or not user.is_active:
        raise HTTPException(401, "Invalid credentials")
    now = int(time.time())
    settings = request.app.state.settings
    token = jwt.encode(
        {
            "aud": AUD,
            "iss": ISS,
            "scope": "renew",
            "sub": str(user.id),
            "auth_generation": user.auth_generation,
            "iat": now,
            "nbf": now,
            "exp": now + TTL,
            "jti": str(uuid4()),
        },
        settings.secret_key,
        algorithm=settings.algorithm,
    )
    result = JSONResponse(
        {"authenticated": True, "scope": "subscription-renewal", "expires_in": TTL},
        headers={"Cache-Control": "no-store", "Vary": "Cookie"},
    )
    result.set_cookie(
        RENEW_COOKIE,
        token,
        max_age=TTL,
        path=COOKIE_PATH,
        secure=True,
        httponly=True,
        samesite="strict",
    )
    return result


async def get_checkout_user(
    request: Request,
    token: str | None = Depends(oauth2_scheme),
    session: AsyncSession = Depends(get_db),
) -> User:
    _origin()
    proof = request.cookies.get(RENEW_COOKIE)
    if token or request.cookies.get(SESSION_COOKIE):
        try:
            return await get_current_user(request, token, session)
        except HTTPException as exc:
            if not proof or exc.status_code != 401:
                raise
    unauth = HTTPException(401, "Sign in to manage your subscription")
    if not proof:
        raise unauth
    settings = request.app.state.settings
    try:
        claims = jwt.decode(
            proof,
            settings.secret_key,
            algorithms=[settings.algorithm],
            audience=AUD,
            issuer=ISS,
            options={
                "require": ["aud", "iss", "sub", "exp", "nbf", "iat", "jti", "scope"],
                "strict_aud": True,
            },
        )
        if claims["scope"] != "renew" or claims["exp"] - claims["iat"] != TTL:
            raise ValueError()
        uid = str(UUID(claims["sub"]))
    except (jwt.PyJWTError, ValueError, TypeError, KeyError):
        raise unauth from None
    user = await get_user_by_id(session, uid)
    if user is None or not user.is_active or not generation_matches(claims, user.auth_generation):
        raise unauth
    return user
