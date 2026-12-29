"""Indexed, bounded SELECT-only adapter for the public Telegram dossier."""

from __future__ import annotations

import asyncio
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.social_intelligence import (
    SocialEvent,
    TelegramCall,
    TelegramChannel,
    TelegramMessage,
    TelegramTokenMention,
)
from app.services.telegram_dossier_model import (
    CHANNEL_LIMIT,
    HISTORY_LIMIT,
    PEER_LIMIT,
    POST_LIMIT,
    build_dossier,
    dedupe_posts,
    prior_calls,
    verified_post,
)

# Bound the database work per process; no background tasks, retries, or writes.
_READ_SLOTS = asyncio.Semaphore(2)
READ_TIMEOUT_SECONDS = 7.0
PUBLIC_PRODUCERS = ("public_web", "bounded_public_mtproto_verified")


class TelegramDossierBusy(Exception):
    """The bounded local reader is already serving two requests."""


def _mention_query():
    m, c, msg, call = TelegramTokenMention, TelegramChannel, TelegramMessage, TelegramCall
    # Request only the fields needed by the projection. No private sender identifiers,
    # channel title, session data, raw payload, or other-message context is selected.
    return (
        select(
            m.mint_address.label("mint"), m.source_url.label("url"), c.username.label("handle"),
            c.id.label("channelId"), c.entity_type.label("channelType"),
            c.meta["broadcast"].as_boolean().label("broadcast"),
            c.meta["public_web"].as_boolean().label("publicWeb"),
            msg.raw["collector"].as_string().label("producer"),
            msg.raw["forwarded_from"].as_string().label("forwardedFrom"),
            msg.raw["is_forwarded"].as_boolean().label("isForwarded"),
            msg.published_at.label("publishedAt"), msg.edited_at.label("editedAt"),
            msg.text.label("text"), m.is_explicit_call.label("explicit"),
            call.called_at.label("callAt"), call.is_explicit_call.label("callExplicit"),
            call.call_price_usd.label("entryPrice"), call.call_market_cap_usd.label("entryCap"),
            call.roi_multiple.label("roi"), call.outcome.label("outcome"),
            call.evaluated_at.label("evaluatedAt"),
            call.meta["evaluation_window_hours"].as_integer().label("evaluation_window_hours"),
            call.meta["observed_hours"].as_float().label("observed_hours"),
            call.meta["final_to_peak"].as_float().label("final_to_peak"),
            call.meta["loss_requires_full_horizon"].as_boolean().label(
            "loss_requires_full_horizon"),
            call.meta["causal_call_baseline"].as_boolean().label("causal_call_baseline"),
            call.meta["outcome_windows_version"].as_integer().label("outcome_windows_version"),
            call.meta["outcome_windows_updated_at"].as_string().label("outcome_windows_updated_at"),
            call.meta["outcome_windows"].label("outcome_windows"),
        )
        .select_from(m)
        .join(c, c.id == m.channel_id)
        .join(msg, and_(msg.id == m.message_id, msg.channel_id == m.channel_id))
        .outerjoin(call, and_(call.mention_id == m.id, call.message_id == m.message_id,
                              call.channel_id == m.channel_id, call.mint_address == m.mint_address))
        .where(c.entity_type == "channel", c.username.is_not(None), m.source_url.is_not(None),
        func.length(msg.text) <= 16000,
               or_(and_(c.meta["broadcast"].as_boolean().is_(True),
                        msg.raw["collector"].as_string() == "mtproto"),
                   and_(c.meta["public_web"].as_boolean().is_(True),
                        msg.raw["collector"].as_string() == "public_web")))
    )


def _message(row: dict[str, Any]) -> dict[str, Any]:
    values = dict(row)
    values["kind"] = "message"
    values["channelMeta"] = {"broadcast": values.pop("broadcast"), "public_web": values.pop(
        "publicWeb")}
    values["messageMeta"] = {"forwarded_from": values.pop("forwardedFrom"), "is_forwarded":
        values.pop("isForwarded")}
    values["callMeta"] = {key: values.pop(key) for key in (
        "evaluation_window_hours", "observed_hours", "final_to_peak", "loss_requires_full_horizon",
        "causal_call_baseline", "outcome_windows_version", "outcome_windows_updated_at",
        "outcome_windows",
    )}
    return values


def _event_query(mint: str, now: datetime):
    e = SocialEvent
    return select(
        e.mint_address.label("mint"), e.source_url.label("url"), e.source_handle.label("handle"),
        e.occurred_at.label("publishedAt"), e.text.label("text"),
        e.payload["collector"].as_string().label("collector"),
        e.payload["origin"].as_string().label("origin"),
        e.metrics["origin"].as_string().label("metricOrigin"),
        e.metrics["explicit_call"].as_boolean().label("explicit"),
        e.payload["forwarded_from"].as_string().label("forwardedFrom"),
        e.payload["is_forwarded"].as_boolean().label("isForwarded"),
    ).where(
        e.mint_address == mint, e.platform == "telegram", e.event_type == "token_mention",
        e.source_url.is_not(None), e.occurred_at <= now, func.length(e.text) <= 16000,
        or_(e.payload["collector"].as_string().in_(PUBLIC_PRODUCERS),
            e.payload["origin"].as_string() == "bounded_public_mtproto_verified",
            e.metrics["origin"].as_string() == "bounded_public_mtproto_verified"),
    ).order_by(e.occurred_at.asc(), e.id.asc()).limit(POST_LIMIT + 1)


def _event(row: dict[str, Any]) -> dict[str, Any]:
    values = dict(row)
    values["kind"] = "event"
    origins = (values.pop("origin"), values.pop("metricOrigin"), values.pop("collector"))
    values["producer"] = ("bounded_public_mtproto_verified"
        if "bounded_public_mtproto_verified" in origins
                          else "public_web" if "public_web" in origins else None)
    values["messageMeta"] = {"forwarded_from": values.pop("forwardedFrom"), "is_forwarded":
        values.pop("isForwarded")}
    return values


async def _query(session: AsyncSession, statement, transform) -> list[dict[str, Any]]:
    return [transform(dict(row)) for row in (await session.execute(statement)).mappings().all()]


async def _read(session: AsyncSession, mint: str) -> dict[str, Any]:
    now = datetime.now(UTC)
    m = TelegramTokenMention
    current = await _query(
        session,
        _mention_query().where(m.mint_address == mint, m.first_seen_at <= now)
        .order_by(m.first_seen_at.asc(), m.id.asc()).limit(POST_LIMIT+1),
        _message,
    )
    events = await _query(session, _event_query(mint, now), _event)
    capped = len(current) > POST_LIMIT or len(events) > POST_LIMIT
    rows = current[:POST_LIMIT] + events[:POST_LIMIT]
    verified = dedupe_posts([p for row in rows if (p := verified_post(row, mint, now))])
    if not verified:
        return build_dossier(mint, rows, {}, [], now, post_truncated=capped)
    as_of = verified[0]["_time"]
    posts = verified[:POST_LIMIT]
    handles = list(dict.fromkeys(p["handle"] for p in posts))[:CHANNEL_LIMIT]
    # Historical identities must be unambiguous. Handle-only SocialEvent can be shown,
    # but is not sufficient to associate prior private or imported posts with a channel.
    channel_ids: dict[str, set[int]] = defaultdict(set)
    for p in posts:
        if p["handle"] in handles and type(p["_channelId"]) is int:
            channel_ids[p["handle"]].add(p["_channelId"])
    since = as_of - timedelta(days=90)
    history: dict[str, list[dict[str, Any]]] = {}
    truncated: set[str] = set()
    for handle in handles:
        ids = channel_ids[handle]
        if len(ids) != 1:
            continue
        hist = await _query(
            session,
            _mention_query().where(
                m.channel_id == next(iter(ids)), m.mint_address != mint,
                m.first_seen_at >= since, m.first_seen_at < as_of,
            ).order_by(m.first_seen_at.asc(), m.id.asc()).limit(HISTORY_LIMIT+1),
            _message,
        )
        if len(hist) > HISTORY_LIMIT:
            truncated.add(handle)
        history[handle] = hist[:HISTORY_LIMIT]
    # Obtain the peer ranking for historical mints only, never scan the entire
    # caller database. If any cap is reached the comparable rank is unavailable.
    historical_posts = [
        p for hist in history.values() for row in hist
        if (p := verified_post(row, row.get("mint"), as_of))
    ]
    relevant_mints = sorted({p["_mint"] for p in prior_calls(historical_posts, mint, as_of)})
    peers_truncated = len(relevant_mints) > 200
    peers: list[dict[str, Any]] = []
    if relevant_mints and not peers_truncated:
        peers = await _query(
            session,
            _mention_query().where(
                m.mint_address.in_(relevant_mints), m.is_explicit_call.is_(True),
                m.first_seen_at >= since, m.first_seen_at < as_of,
            ).order_by(m.first_seen_at.asc(), m.id.asc()).limit(PEER_LIMIT+1),
            _message,
        )
        peers_truncated = len(peers) > PEER_LIMIT
    return build_dossier(mint, rows, history, peers[:PEER_LIMIT], now, post_truncated=capped,
                         history_truncated=truncated, peers_truncated=peers_truncated)


async def read_telegram_dossier(session: AsyncSession, mint: str) -> dict[str, Any]:
    """Auth runs in the caller's existing subscriber dependency; never commit."""
    if _READ_SLOTS.locked():
        raise TelegramDossierBusy
    async with _READ_SLOTS, asyncio.timeout(READ_TIMEOUT_SECONDS):
        return await _read(session, mint)

