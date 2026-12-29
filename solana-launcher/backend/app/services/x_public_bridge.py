"""Private, separately keyed X on-demand bridge. No external request from backend."""
from __future__ import annotations

import asyncio
import datetime as dt
import itertools
import os
import re
import secrets
import time

from app.services import telegram_spool_protocol as wire

REQUEST = "x-public-mint-v1"
RESULT = "x-public-result-v1"
TTL = 45
SPOOL = "/run/potapoff-x-spool"
KEY = re.compile(r"[A-Za-z0-9_-]{32,100}")
HANDLE = re.compile(r"[A-Za-z0-9_]{1,15}")
IDENT = re.compile(r"[1-9][0-9]{0,23}")
TICKER = re.compile(r"[A-Z0-9]{2,12}")
STATES = {
    "evidence", "empty", "inconclusive", "challenge", "rate_limited", "session_not_authorized",
}
FIELDS = {
    "version", "mint", "checkedAt", "scope", "complete", "archiveSaved", "verifiedSession",
    "ticker", "tickerVerified", "fromCache", "status", "rows",
}


def valid_mint(mint: object) -> bool:
    alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
    if (
        not isinstance(mint, str)
        or not 32 <= len(mint) <= 44
        or any(c not in alphabet for c in mint)
    ):
        return False
    value = 0
    for char in mint:
        value = value * 58 + alphabet.index(char)
    zeros = len(mint) - len(mint.lstrip("1"))
    return zeros + (value.bit_length() + 7) // 8 == 32


def timestamp(v: object) -> bool:
    if not isinstance(v, str) or len(v) > 40:
        return False
    try:
        value = dt.datetime.fromisoformat(v.replace("Z", "+00:00"))
        return value.tzinfo is not None and 2000 <= value.year < 2100 and "T" in v
    except ValueError:
        return False


def verify_report(raw: object, mint: str) -> dict:
    if not isinstance(raw, dict) or set(raw) != FIELDS:
        raise ValueError("invalid_report")
    ticker, status, rows = raw["ticker"], raw["status"], raw["rows"]
    if (
        type(raw["version"]) is not int or raw["version"] != 1
        or raw["mint"] != mint or not timestamp(raw["checkedAt"])
        or raw["scope"] != "bounded_public_web_search"
        or raw["complete"] is not False or raw["archiveSaved"] is not False
        or type(raw["verifiedSession"]) is not bool or type(raw["fromCache"]) is not bool
        or (ticker is not None and (not isinstance(ticker, str) or not TICKER.fullmatch(ticker)))
        or raw["tickerVerified"] is not (ticker is not None)
        or not isinstance(status, str) or status not in STATES
        or not isinstance(rows, list) or len(rows) > 3
        or (status == "evidence") != bool(rows)
        or (status in {"evidence", "empty"} and not raw["verifiedSession"])
    ):
        raise ValueError("invalid_report")
    seen: set[str] = set()
    for row in rows:
        if not isinstance(row, dict) or set(row) != {
            "id", "url", "handle", "postedAt", "kind", "visibility",
        }:
            raise ValueError("invalid_row")
        ident, handle, kind = row["id"], row["handle"], row["kind"]
        if (
            not isinstance(ident, str) or not IDENT.fullmatch(ident) or ident in seen
            or not isinstance(handle, str) or not HANDLE.fullmatch(handle)
            or row["url"] != f"https://x.com/{handle}/status/{ident}"
            or not timestamp(row["postedAt"])
            or dt.datetime.fromisoformat(row["postedAt"].replace("Z", "+00:00"))
            > dt.datetime.fromisoformat(raw["checkedAt"].replace("Z", "+00:00"))
            or row["visibility"] != "public_guest_verified"
            or not (kind == "exact_mint" or (kind == "ticker_context" and ticker is not None))
        ):
            raise ValueError("invalid_row")
        seen.add(ident)
    return raw


def request(
    root: str, key: str, mint: str, ticker: tuple[str, int] | None = None
) -> tuple[str, int]:
    if not valid_mint(mint) or not KEY.fullmatch(key):
        raise ValueError("invalid_query")
    p = wire.root_path(root)
    if len(list(itertools.islice((p / "requests").glob("*.json"), 2))) >= 2:
        raise ValueError("queue_full")
    ident, now = secrets.token_hex(16), int(time.time())
    payload: dict = {
        "kind": REQUEST, "id": ident, "mint": mint, "created": now, "expires": now + TTL,
    }
    if ticker is not None:
        symbol, at = ticker
        if TICKER.fullmatch(symbol) and now * 1000 - 60_000 <= at <= (now + 1) * 1000:
            payload["ticker"] = {"symbol": symbol, "observedAt": at}
    wire.atomic(wire.file_path(p, "requests", ident), wire.signed(payload, key), wire.MAX_REQUEST)
    return ident, now + TTL


def await_response(
    root: str, key: str, ident: str, mint: str, end: int, ticker: str | None = None
) -> tuple[int, dict]:
    p = wire.root_path(root)
    req, res = wire.file_path(p, "requests", ident), wire.file_path(p, "responses", ident)
    deadline = min(time.monotonic() + 40, time.monotonic() + max(0, end - time.time()))
    try:
        while time.monotonic() < deadline:
            if res.exists():
                d = wire.verify(wire.read_file(res, wire.MAX_RESPONSE), key)
                if (
                    set(d) != {"kind", "id", "mint", "created", "expires", "status", "payload"}
                    or d["kind"] != RESULT or d["id"] != ident or d["mint"] != mint
                    or d["created"] != end - TTL or d["expires"] != end
                    or type(d["status"]) is not int or d["status"] not in (200, 429, 503)
                ):
                    raise ValueError("invalid_response")
                if d["status"] == 200:
                    report = verify_report(d["payload"], mint)
                    if report["ticker"] is not None and report["ticker"] != ticker:
                        raise ValueError("unbound_ticker")
                    return 200, report
                if d["status"] == 429:
                    return 429, {"error": "collector_cooldown", "retry_after_seconds": 60}
                return 503, {"error": "public_x_unavailable"}
            time.sleep(.25)
        raise TimeoutError("public_x_timeout")
    finally:
        wire.remove_exact(req)
        wire.remove_exact(res)


async def query_public_x(mint: str, ticker: tuple[str, int] | None = None) -> tuple[int, dict]:
    key = os.environ.get("X_PUBLIC_BRIDGE_BEARER", "")
    if (
        os.environ.get("X_PUBLIC_BRIDGE_TRANSPORT") != "spool"
        or os.environ.get("X_PUBLIC_BRIDGE_SPOOL_DIR") != SPOOL
        or not KEY.fullmatch(key)
    ):
        return 503, {"error": "public_x_not_configured"}

    def exchange():
        ident, end = request(SPOOL, key, mint, ticker)
        return await_response(SPOOL, key, ident, mint, end, ticker[0] if ticker else None)

    try:
        return await asyncio.wait_for(asyncio.to_thread(exchange), timeout=41)
    except (TimeoutError, OSError, ValueError, TypeError, KeyError):
        return 503, {"error": "public_x_unavailable"}
