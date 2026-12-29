"""Authenticate exact-pair ticker metadata from the canonical Next server."""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import time

TICKER_PROOF = re.compile(r"([A-Z0-9][A-Z0-9_]{1,14})\.([0-9]{13})\.([a-f0-9]{64})")


def verify_ticker(mint: str, proof: str | None, now_ms: int | None = None, *, purpose: str = "tg"):
    if purpose not in {"tg", "x"}:
        return None
    key = os.environ.get("BACKEND_API_KEY" if purpose == "tg" else "X_PUBLIC_TICKER_PROOF_KEY", "")
    match = TICKER_PROOF.fullmatch(proof or "")
    if not match or len(key) < 16:
        return None
    symbol, stamp, mac = match.groups()
    now = time.time_ns() // 1_000_000 if now_ms is None else now_ms
    at = int(stamp)
    if not now - 60_000 <= at <= now:
        return None
    body = f"{purpose}-ticker-v1|{mint}|{symbol}|{at}".encode()
    expected = hmac.new(key.encode(), body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(mac, expected):
        return None
    return symbol, at
