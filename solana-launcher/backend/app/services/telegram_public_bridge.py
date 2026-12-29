"""Read-only boundary for an explicit, local public-only MTProto query. Off by default."""

from __future__ import annotations

import asyncio
import datetime as dt
import os
import re
from typing import Any

from app.services import telegram_spool_protocol as spool
from app.services.telegram_ticker_proof import verify_ticker

HANDLE = re.compile(r"@[A-Za-z][A-Za-z0-9_]{3,31}")
POST = re.compile(r"https://t\.me/([A-Za-z][A-Za-z0-9_]{3,31})/([1-9][0-9]{0,15})")
STATES = {
    "checked_configured_subset",
    "partial",
    "session_not_authorized",
    "rate_limited",
    "connection_unavailable",
}
SOURCES = {
    "checked_bounded",
    "not_public_broadcast",
    "transport_unavailable",
    "telegram_rejected",
    "rate_limited",
    "unavailable",
}


def count(v: Any, high: int) -> int:
    if type(v) is not int or v < 0 or v > high:
        raise ValueError("bad_count")
    return v


def time_value(v: Any) -> str:
    if not isinstance(v, str) or len(v) > 45:
        raise ValueError("bad_timestamp")
    t = dt.datetime.fromisoformat(v.replace("Z", "+00:00"))
    if t.tzinfo is None:
        raise ValueError("bad_timestamp")
    return t.astimezone(dt.UTC).isoformat()


def verify_report(raw: Any, mint: str, ticker_info=None, ticker_sent=False) -> dict:
    if (
        not isinstance(raw, dict)
        or raw.get("mint") != mint
        or raw.get("scope") != "configured_public_broadcasts_only"
        or raw.get("full_telegram_coverage") is not False
        or raw.get("status") not in STATES
    ):
        raise ValueError("bad_report")
    if type(raw.get("verified_session")) is not bool or type(raw.get("from_cache")) is not bool:
        raise ValueError("bad_flags")
    rows = raw.get("rows")
    sources = raw.get("sources")
    if (
        not isinstance(rows, list)
        or not isinstance(sources, list)
        or len(rows) > 20
        or len(sources) > 4
    ):
        raise ValueError("bad_bounds")
    allowed = {}
    out_sources = []
    seen = set()
    for s in sources:
        if not isinstance(s, dict):
            raise ValueError("bad_source")
        h = s.get("channel")
        state = s.get("status")
        ident = s.get("source_channel_id")
        checked = count(s.get("checked"), 5)
        if (
            not isinstance(h, str)
            or not HANDLE.fullmatch(h)
            or h.lower() in seen
            or state not in SOURCES
        ):
            raise ValueError("bad_source")
        seen.add(h.lower())
        matching = 0
        if state == "checked_bounded":
            if type(ident) is not int or ident <= 0 or ident >= 2**63:
                raise ValueError("bad_channel")
            matching = count(s.get("matching"), checked)
            if not raw["verified_session"]:
                raise ValueError("bad_session")
            allowed[h[1:].lower()] = (ident, matching)
        out_sources.append(
            {"channel": h, "status": state, "checked": checked, "matching": matching}
        )
    out_rows = []
    urls = set()
    observed: dict[str, int] = {}
    for row in rows:
        if (
            not isinstance(row, dict)
            or row.get("platform") != "telegram"
            or row.get("evidence_kind") != "exact_public_text"
        ):
            raise ValueError("bad_evidence")
        url = row.get("source_url")
        if not isinstance(url, str) or len(url) >= 180:
            raise ValueError("bad_public_link")
        m = POST.fullmatch(url)
        if (
            not m
            or m.group(1).lower() not in allowed
            or url.lower() in urls
            or row.get("source_channel_id") != allowed[m.group(1).lower()][0]
        ):
            raise ValueError("bad_public_link")
        urls.add(url.lower())
        h = m.group(1).lower()
        observed[h] = observed.get(h, 0) + 1
        if observed[h] > allowed[h][1]:
            raise ValueError("bad_matches")
        out_rows.append(
            {
                "platform": "telegram",
                "source_url": url,
                "occurred_at": time_value(row.get("occurred_at")),
                "evidence_kind": "exact_public_text",
            }
        )
    if any(observed.get(h, 0) != matching for h, (_, matching) in allowed.items()):
        raise ValueError("incomplete_evidence")
    if (
        raw["status"] in {"session_not_authorized", "rate_limited", "connection_unavailable"}
        and out_rows
    ):
        raise ValueError("bad_failed_report")
    if raw["status"] == "checked_configured_subset" and (
        not out_sources or any(s["status"] != "checked_bounded" for s in out_sources)
    ):
        raise ValueError("bad_source_status")
    extensions = verify_extensions(raw, allowed, urls, ticker_info, ticker_sent)
    return {
        **extensions,
        "status": raw["status"],
        "mint": mint,
        "scope": "configured_public_broadcasts_only",
        "checked_at": time_value(raw.get("checked_at")),
        "full_telegram_coverage": False,
        "verified_session": raw["verified_session"],
        "from_cache": raw["from_cache"],
        "sources": out_sources,
        "rows": out_rows,
        "archive_saved": False,
    }


def verify_extensions(raw, allowed, exact_urls, ticker_info, ticker_sent):
    """Project only signed, identity-checked public evidence. Keep ambiguous
    ticker candidates and global exact-mint evidence separate from old rows."""
    source_map = {s["channel"][1:].lower(): s for s in raw["sources"]}
    symbol = ticker_info[0] if ticker_info else None
    if ticker_sent and raw.get("ticker") != symbol:
        raise ValueError("ticker_mismatch")
    if not ticker_sent and (raw.get("ticker") is not None or raw.get("ticker_candidates")):
        raise ValueError("unexpected_ticker")
    candidates = []
    observed = {}
    seen = set(exact_urls)
    rows = raw.get("ticker_candidates", [])
    if not isinstance(rows, list) or len(rows) > 20:
        raise ValueError("bad_ticker_rows")
    for row in rows:
        url = row.get("source_url") if isinstance(row, dict) else None
        match = POST.fullmatch(url) if isinstance(url, str) else None
        if not (
            ticker_sent
            and match
            and row.get("platform") == "telegram"
            and row.get("evidence_kind") == "ambiguous_verified_ticker"
            and match[1].lower() in allowed
            and url.lower() not in seen
            and row.get("source_channel_id") == allowed[match[1].lower()][0]
        ):
            raise ValueError("bad_ticker_row")
        handle = match[1].lower()
        seen.add(url.lower())
        observed[handle] = observed.get(handle, 0) + 1
        candidates.append(
            {
                "source_url": url,
                "occurred_at": time_value(row.get("occurred_at")),
                "evidence_kind": "ambiguous_verified_ticker",
            }
        )
    for handle, (_, n_exact) in allowed.items():
        s = source_map[handle]
        checked = count(s.get("ticker_checked", 0), s["checked"])
        matches = count(s.get("ticker_matching", 0), checked)
        if observed.get(handle, 0) != matches or n_exact + matches > s["checked"]:
            raise ValueError("ticker_count_mismatch")
        if not ticker_sent and (checked or matches):
            raise ValueError("unexpected_ticker_count")
    status = (
        raw.get("ticker_status", "unavailable")
        if ticker_sent
        else ("bridge_upgrade_required" if ticker_info else "ticker_unavailable")
    )
    if status not in {
        "checked_bounded",
        "partial",
        "unavailable",
        "bridge_upgrade_required",
        "ticker_unavailable",
    }:
        raise ValueError("bad_ticker_status")
    global_raw = raw.get("global")
    global_report = {"status": "unsupported", "quota": None, "rows": [], "checked": 0}
    if global_raw is not None:
        if not isinstance(global_raw, dict):
            raise ValueError("bad_global_report")
        gstatus = global_raw.get("status")
        if gstatus not in {
            "disabled",
            "unsupported",
            "quota_unavailable",
            "free_quota_unavailable",
            "checked_bounded",
            "invalid_response",
            "rate_limited",
            "transport_unavailable",
            "telegram_rejected",
        }:
            raise ValueError("bad_global_status")
        checked = count(global_raw.get("checked"), 10)
        g_rows = global_raw.get("rows")
        if not isinstance(g_rows, list) or len(g_rows) > checked:
            raise ValueError("bad_global_rows")
        quota = global_raw.get("quota")
        clean_quota = None
        if quota is not None:
            if not isinstance(quota, dict) or type(quota.get("query_is_free")) is not bool:
                raise ValueError("bad_global_quota")
            total = count(quota.get("total_daily"), 100000)
            remains = count(quota.get("remaining"), total)
            wait = quota.get("wait_till")
            if wait is not None:
                wait = count(wait, 4102444800)
            clean_quota = {
                "total_daily": total,
                "remaining": remains,
                "query_is_free": quota["query_is_free"],
                "wait_till": wait,
            }
        if gstatus == "checked_bounded":
            if clean_quota is None or raw["verified_session"] is not True:
                raise ValueError("bad_global_session")
        elif g_rows or checked:
            raise ValueError("bad_global_failure")
        clean_rows = []
        seen_global = set()
        for row in g_rows:
            url = row.get("source_url") if isinstance(row, dict) else None
            if not (
                isinstance(url, str)
                and POST.fullmatch(url)
                and url.lower() not in seen_global
                and row.get("platform") == "telegram"
                and row.get("evidence_kind") == "exact_public_text"
                and row.get("public_broadcast_verified") is True
                and type(row.get("source_channel_id")) is int
                and 0 < row["source_channel_id"] < 2**63
            ):
                raise ValueError("bad_global_row")
            seen_global.add(url.lower())
            clean_rows.append(
                {
                    "source_url": url,
                    "occurred_at": time_value(row.get("occurred_at")),
                    "evidence_kind": "exact_public_text",
                }
            )
        global_report = {
            "status": gstatus,
            "quota": clean_quota,
            "rows": clean_rows,
            "checked": checked,
            "checked_at": time_value(global_raw.get("checked_at"))
            if gstatus == "checked_bounded"
            else None,
        }
    return {
        "ticker": {
            "status": status,
            "symbol": symbol,
            "metadata_source": "dexscreener-exact-solana-base-pair" if ticker_info else None,
            "metadata_at_ms": ticker_info[1] if ticker_info else None,
            "candidates": candidates,
        },
        "global_public": global_report,
    }


async def query_public_bridge(mint: str, ticker_proof: str | None = None) -> tuple[int, dict]:
    bearer = os.environ.get("TG_PUBLIC_BRIDGE_BEARER", "")
    mode = os.environ.get("TG_PUBLIC_BRIDGE_TRANSPORT", "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,100}", bearer):
        return 503, {"error": "public_bridge_not_configured"}
    if mode == "spool":
        root = os.environ.get("TG_PUBLIC_BRIDGE_SPOOL_DIR", "")
        if root != "/run/potapoff-tg-spool":
            return 503, {"error": "public_bridge_not_configured"}

        ticker_info = verify_ticker(mint, ticker_proof)

        def exchange():
            ticker_sent = False
            if ticker_info:
                try:
                    state = spool.read_status(root, bearer)
                    ticker_sent = state.get("ticker_query") is True
                except (ValueError, OSError, TypeError):
                    pass
            if ticker_sent and ticker_info:
                ident, end = spool.request(root, bearer, mint, ticker_info[0])
            else:
                ident, end = spool.request(root, bearer, mint)
            code, raw = spool.await_response(root, bearer, ident, mint, end, seconds=40)
            return code, raw, ticker_sent

        try:
            code, raw, ticker_sent = await asyncio.wait_for(asyncio.to_thread(exchange), timeout=41)
            if code == 429:
                retry = raw.get("retry_after_seconds", 60)
                return 429, {
                    "error": "collector_cooldown",
                    "retry_after_seconds": retry
                    if type(retry) is int and 1 <= retry <= 86400
                    else 60,
                }
            if code != 200:
                return 503, {"error": "public_bridge_unavailable"}
            return 200, verify_report(raw, mint, ticker_info, ticker_sent)
        except (TimeoutError, OSError, ValueError, TypeError, AttributeError, KeyError):
            return 503, {"error": "public_bridge_unavailable"}
    return 503, {"error": "public_bridge_not_configured"}


async def public_bridge_status() -> dict:
    """Admin-only local metadata. No Telegram requests, no session/account identifiers."""
    unavailable = {
        "available": False,
        "mode": "on_demand_only",
        "last_public_check": None,
        "full_telegram_coverage": False,
    }
    if (
        os.environ.get("TG_PUBLIC_BRIDGE_TRANSPORT") != "spool"
        or os.environ.get("TG_PUBLIC_BRIDGE_SPOOL_DIR") != "/run/potapoff-tg-spool"
    ):
        return unavailable
    key = os.environ.get("TG_PUBLIC_BRIDGE_BEARER", "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,100}", key):
        return unavailable
    try:
        state = await asyncio.wait_for(
            asyncio.to_thread(spool.read_status, "/run/potapoff-tg-spool", key), timeout=2
        )
        last = state.get("last_public_check")
        clean = None
        if last is not None:
            if (
                not isinstance(last, dict)
                or last.get("full_telegram_coverage") is not False
                or type(last.get("verified_session")) is not bool
            ):
                raise ValueError("invalid_status")
            if last.get("status") not in STATES:
                raise ValueError("invalid_status")
            clean = {
                "status": last["status"],
                "checked_at": time_value(last.get("checked_at")),
                "verified_session_at_check": last["verified_session"],
                "sources_checked": count(last.get("sources_checked"), 4),
                "returned_public_evidence": count(last.get("returned_public_evidence"), 20),
                "full_telegram_coverage": False,
            }
        return {
            "available": True,
            "mode": "on_demand_only",
            "heartbeat_at": dt.datetime.fromtimestamp(state["created"], tz=dt.UTC).isoformat(),
            "last_public_check": clean,
            "full_telegram_coverage": False,
        }
    except (TimeoutError, OSError, ValueError, TypeError, AttributeError):
        return unavailable
