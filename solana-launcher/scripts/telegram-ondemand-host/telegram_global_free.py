"""One explicitly opted-in, fail-closed, public-only global Telegram query."""
import asyncio
import datetime
import re
import time

PUBLIC_HANDLE = re.compile(r"[A-Za-z][A-Za-z0-9_]{3,31}")
LIMIT = 10


def quota_state(value, now=None):
    now = int(time.time()) if now is None else now
    total = getattr(value, "total_daily", None)
    remains = getattr(value, "remains", None)
    stars = getattr(value, "stars_amount", None)
    free = getattr(value, "query_is_free", None)
    wait = getattr(value, "wait_till", None)
    if (
        type(total) is not int or type(remains) is not int or type(stars) is not int
        or not 0 <= remains <= total <= 100000 or stars < 0
        or (free is not None and type(free) is not bool)
        or (wait is not None and (type(wait) is not int or not 0 <= wait <= 4102444800))
    ):
        return None
    return {
        "total_daily": total, "remaining": remains, "query_is_free": free is True,
        "wait_till": wait, "free_permitted": free is True or (remains > 0 and (wait is None or wait <= now))
    }


async def global_exact(client, mint, reader, *, enabled=False, api=None):
    empty = {"status": "disabled", "quota": None, "rows": [], "checked": 0}
    if not enabled:
        return empty
    if api is None:
        try:
            from telethon.tl.functions.channels import (
                CheckSearchPostsFloodRequest, SearchPostsRequest,
            )
            from telethon.tl.types import InputPeerEmpty
            api = (CheckSearchPostsFloodRequest, SearchPostsRequest, InputPeerEmpty)
        except ImportError:
            return {**empty, "status": "unsupported"}
    check, search, empty_peer = api
    quota = None
    try:
        # Exactly one preflight; never reuse an old quota response.
        quota = quota_state(await asyncio.wait_for(client(check(query=mint)), timeout=3))
        if quota is None:
            return {**empty, "status": "quota_unavailable"}
        if not quota.pop("free_permitted"):
            return {**empty, "status": "free_quota_unavailable", "quota": quota}
        result = await asyncio.wait_for(
            client(search(query=mint, offset_rate=0, offset_peer=empty_peer(),
                          offset_id=0, limit=LIMIT, allow_paid_stars=0)),
            timeout=5,
        )
        # Public broadcast identity must be established BEFORE touching message text.
        chats = getattr(result, "chats", [])
        if not isinstance(chats, list) or len(chats) > 100:
            return {**empty, "status": "invalid_response", "quota": quota}
        public = {}
        for chat in chats:
            handle = getattr(chat, "username", None)
            ident = getattr(chat, "id", None)
            if (
                isinstance(chat, reader.Channel) and getattr(chat, "broadcast", False) is True
                and getattr(chat, "megagroup", False) is not True
                and isinstance(handle, str) and PUBLIC_HANDLE.fullmatch(handle)
                and type(ident) is int and 0 < ident < 2**63
            ):
                public[ident] = handle
        messages = getattr(result, "messages", [])
        if not isinstance(messages, list) or len(messages) > LIMIT:
            return {**empty, "status": "invalid_response", "quota": quota}
        rows = {}
        for message in messages:
            channel_id = getattr(getattr(message, "peer_id", None), "channel_id", None)
            handle = public.get(channel_id)
            if handle is None:
                continue
            for row in reader.safe_rows([message], mint, handle, channel_id):
                rows[row["source_url"].lower()] = {
                    **row, "source_channel_id": channel_id, "public_broadcast_verified": True,
                }
        # The response may supply a new quota snapshot; never infer consumption.
        after = getattr(result, "search_flood", None)
        updated = quota_state(after) if after is not None else None
        if updated:
            updated.pop("free_permitted")
        return {
            "status": "checked_bounded", "quota": updated or quota, "rows": list(rows.values()),
            "checked": len(messages), "checked_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        }
    except reader.FloodWaitError as exc:
        # Propagate cooldown to the existing one-account limiter; never retry.
        delay = getattr(exc, "seconds", 60)
        return {**empty, "status": "rate_limited", "retry_after_seconds": delay if type(delay) is int else 60}
    except (TimeoutError, ConnectionError, OSError):
        return {**empty, "status": "transport_unavailable"}
    except reader.RPCError:
        # Includes payment/premium errors or a quota race. No paid fallback.
        return {**empty, "status": "telegram_rejected", "quota": quota}
    except (TypeError, ValueError, AttributeError):
        return {**empty, "status": "invalid_response"}


def ticker_candidates(messages, mint, ticker, channel, channel_id, reader):
    """Only explicit cashtags, no unqualified bare-symbol correlation."""
    if not re.fullmatch(r"[A-Z0-9][A-Z0-9_]{1,14}", ticker):
        return []
    matches = re.compile(r"(?<![\w$])\$" + re.escape(ticker) + r"(?!\w)", re.I)
    rows = {}
    for message in messages[:5]:
        ident = getattr(message, "id", None)
        when = getattr(message, "date", None)
        if (
            type(ident) is not int or ident <= 0
            or getattr(getattr(message, "peer_id", None), "channel_id", None) != channel_id
            or not isinstance(when, datetime.datetime) or when.tzinfo is None
        ):
            continue
        text = getattr(message, "message", None)
        if not isinstance(text, str) or len(text) > 16000:
            continue
        if reader.exact_mint(text, mint) or not matches.search(text):
            continue
        rows[ident] = {
            "platform": "telegram", "source_url": f"https://t.me/{channel}/{ident}",
            "occurred_at": when.astimezone(datetime.timezone.utc).isoformat(),
            "evidence_kind": "ambiguous_verified_ticker", "source_channel_id": channel_id,
        }
    return list(rows.values())

