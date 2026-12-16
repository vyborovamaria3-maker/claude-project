from __future__ import annotations

from bisect import bisect_left, bisect_right
from collections import defaultdict, deque
from itertools import groupby
from datetime import UTC, datetime, timedelta
from math import isfinite, sqrt
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.analytics import Token, TokenMetric, Wallet
from app.models.kol_intelligence import KOLProfile, KOLTradeEvent, KOLWalletAttribution


def utcnow() -> datetime:
    return datetime.now(UTC)


def _safe_float(value: Any) -> float | None:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    if parsed != parsed or parsed in {float("inf"), float("-inf")}:
        return None
    return parsed


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def _attribution_rank(
    attribution: KOLWalletAttribution,
    profile: KOLProfile,
) -> tuple[int, float, float, int]:
    return (
        1 if attribution.verified else 0,
        float(attribution.confidence or 0.0),
        float(profile.confidence or 0.0),
        -int(profile.id or 0),
    )


def _percentile(values: list[float], percentile: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    if len(ordered) == 1:
        return ordered[0]
    position = (len(ordered) - 1) * percentile
    lower = int(position)
    upper = min(lower + 1, len(ordered) - 1)
    weight = position - lower
    return ordered[lower] * (1 - weight) + ordered[upper] * weight


def _round(value: float | None, digits: int = 3) -> float | None:
    return round(value, digits) if value is not None and isfinite(value) else None


def _finite_ratio(numerator: float | None, denominator: float | None) -> float | None:
    if numerator is None or denominator is None or denominator <= 0:
        return None
    ratio = numerator / denominator
    return ratio if isfinite(ratio) else None


def _price_at_or_before(
    points: list[tuple[datetime, float]],
    timestamps: list[datetime],
    target: datetime,
    *,
    max_age: timedelta,
) -> tuple[float, datetime] | None:
    target = _aware(target)
    index = bisect_right(timestamps, target) - 1
    if index < 0:
        return None
    timestamp, price = points[index]
    if target - timestamp > max_age:
        return None
    return price, timestamp


def _price_at_or_after(
    points: list[tuple[datetime, float]],
    timestamps: list[datetime],
    target: datetime,
    *,
    max_lag: timedelta,
) -> tuple[float, datetime] | None:
    target = _aware(target)
    index = bisect_left(timestamps, target)
    if index >= len(points):
        return None
    timestamp, price = points[index]
    if timestamp - target > max_lag:
        return None
    return price, timestamp


def _summary(values: list[float]) -> dict[str, Any]:
    # Invalid returns must never contaminate win rates or risk statistics.
    clean = [value for value in values if isfinite(value)]
    if not clean:
        return {
            "samples": 0,
            "winRate": None,
            "avgDirectionalReturnPct": None,
            "medianDirectionalReturnPct": None,
            "p25DirectionalReturnPct": None,
            "p75DirectionalReturnPct": None,
            "bestDirectionalReturnPct": None,
            "worstDirectionalReturnPct": None,
            "risk": {
                "averageWinPct": None,
                "averageLossPct": None,
                "profitFactor": None,
                "volatilityStdDevPct": None,
                "downsideDeviationPct": None,
                "returnToVolatility": None,
                "returnToDownside": None,
                "interpretation": "descriptive_per_signal_not_portfolio_performance",
            },
        }

    wins = [value for value in clean if value > 0]
    losses = [value for value in clean if value < 0]
    scale = max(max(abs(value) for value in clean), 1.0)
    normalized = [value / scale for value in clean]
    normalized_mean = sum(normalized) / len(normalized)
    mean = normalized_mean * scale
    normalized_variance = (
        sum((value - normalized_mean) ** 2 for value in normalized) / len(normalized)
    )
    volatility = scale * sqrt(normalized_variance)
    downside = scale * sqrt(
        sum(min(value, 0.0) ** 2 for value in normalized) / len(normalized)
    )
    gross_profit_scaled = sum(value / scale for value in wins)
    gross_loss_scaled = abs(sum(value / scale for value in losses))
    profit_factor = (
        gross_profit_scaled / gross_loss_scaled if gross_loss_scaled else None
    )
    average_win = sum(value / len(wins) for value in wins) if wins else None
    average_loss = sum(value / len(losses) for value in losses) if losses else None
    mean_result: float | None = mean if isfinite(mean) else None
    volatility_result: float | None = volatility if isfinite(volatility) else None
    downside_result: float | None = downside if isfinite(downside) else None
    return {
        "samples": len(clean),
        "winRate": round(len(wins) / len(clean) * 100, 2),
        "avgDirectionalReturnPct": _round(mean_result),
        "medianDirectionalReturnPct": _round(_percentile(clean, 0.5)),
        "p25DirectionalReturnPct": _round(_percentile(clean, 0.25)),
        "p75DirectionalReturnPct": _round(_percentile(clean, 0.75)),
        "bestDirectionalReturnPct": round(max(clean), 3),
        "worstDirectionalReturnPct": round(min(clean), 3),
        "risk": {
            "averageWinPct": _round(average_win),
            "averageLossPct": _round(average_loss),
            "profitFactor": _round(profit_factor, 3),
            "volatilityStdDevPct": _round(volatility_result),
            "downsideDeviationPct": _round(downside_result),
            "returnToVolatility": _round(_finite_ratio(mean_result, volatility_result), 4),
            "returnToDownside": _round(_finite_ratio(mean_result, downside_result), 4),
            "interpretation": "descriptive_per_signal_not_portfolio_performance",
        },
    }


async def backtest_kol_signals(
    session: AsyncSession,
    *,
    lookback_days: int = 90,
    min_kols: int = 3,
    min_confidence: float = 70.0,
    window_minutes: int = 60,
    cooldown_minutes: int = 60,
    cost_bps: int = 50,
    horizons_hours: tuple[int, ...] = (1, 6, 24),
    max_signals: int = 500,
    strict_attribution_time: bool = True,
) -> dict[str, Any]:
    """Backtest granular KOL swap events against independently timestamped prices.

    Signal construction uses only KOLTradeEvent rows that already occurred by the
    trigger. Entry prices come exclusively from TokenMetric rows at or before the
    trigger. Future TokenMetric rows are used only for outcome measurement.
    """
    now = utcnow()
    cutoff = now - timedelta(days=lookback_days)
    window = timedelta(minutes=window_minutes)
    cooldown = timedelta(minutes=cooldown_minutes)

    raw_rows = list(
        (
            await session.execute(
                select(KOLTradeEvent, Wallet, KOLWalletAttribution, KOLProfile)
                .join(Wallet, Wallet.id == KOLTradeEvent.analytics_wallet_id)
                .join(
                    KOLWalletAttribution,
                    KOLWalletAttribution.analytics_wallet_id == Wallet.id,
                )
                .join(KOLProfile, KOLProfile.id == KOLWalletAttribution.kol_id)
                .where(
                    KOLTradeEvent.occurred_at >= cutoff,
                    KOLTradeEvent.occurred_at <= now,
                    KOLTradeEvent.chain == "solana",
                    KOLWalletAttribution.chain == "solana",
                    KOLWalletAttribution.confidence >= min_confidence,
                )
            )
        ).all()
    )

    canonical_events: dict[
        int,
        tuple[KOLTradeEvent, Wallet, KOLWalletAttribution, KOLProfile],
    ] = {}
    for event, wallet, attribution, profile in raw_rows:
        event_at = _aware(event.occurred_at)
        first_seen_at = _aware(attribution.first_seen_at)
        if strict_attribution_time and event_at < first_seen_at:
            continue
        existing = canonical_events.get(event.id)
        if existing is None or _attribution_rank(attribution, profile) > _attribution_rank(
            existing[2], existing[3]
        ):
            canonical_events[event.id] = (event, wallet, attribution, profile)

    mints = sorted({event.mint_address for event, *_rest in canonical_events.values()})
    tokens_by_mint: dict[str, Token] = {}
    if mints:
        tokens_by_mint = {
            token.mint_address: token
            for token in (await session.execute(select(Token).where(Token.mint_address.in_(mints))))
            .scalars()
            .all()
        }

    events_by_token_side: dict[tuple[int, str], list[dict[str, Any]]] = defaultdict(list)
    token_ids: set[int] = set()
    events_without_token_record = 0
    for event, wallet, attribution, profile in canonical_events.values():
        token = tokens_by_mint.get(event.mint_address)
        if token is None:
            events_without_token_record += 1
            continue
        if event.side not in {"buy", "sell"}:
            continue
        token_ids.add(token.id)
        signal_type = "accumulation" if event.side == "buy" else "distribution"
        events_by_token_side[(token.id, signal_type)].append(
            {
                "timestamp": _aware(event.occurred_at),
                "handle": profile.twitter_handle,
                "wallet": wallet.wallet_address,
                "eventId": event.id,
                "txSignature": event.tx_signature,
                "confidence": float(attribution.confidence or 0.0),
            }
        )

    metric_rows: list[tuple[int, datetime, float | None]] = []
    if token_ids:
        metric_rows = list(
            (
                await session.execute(
                    select(TokenMetric.token_id, TokenMetric.timestamp, TokenMetric.price_usd)
                    .where(
                        TokenMetric.token_id.in_(token_ids),
                        TokenMetric.timestamp >= cutoff - timedelta(hours=3),
                        TokenMetric.timestamp <= now,
                        TokenMetric.price_usd.is_not(None),
                    )
                    .order_by(TokenMetric.token_id.asc(), TokenMetric.timestamp.asc())
                )
            ).tuples().all()
        )

    price_points: dict[int, list[tuple[datetime, float]]] = defaultdict(list)
    for token_id, timestamp, raw_price in metric_rows:
        price = _safe_float(raw_price)
        if price is not None and price > 0:
            price_points[token_id].append((_aware(timestamp), price))
    price_timestamps = {
        token_id: [timestamp for timestamp, _price in points]
        for token_id, points in price_points.items()
    }

    tokens_by_id = {token.id: token for token in tokens_by_mint.values()}
    all_signals: list[dict[str, Any]] = []
    raw_signal_triggers = 0
    skipped_no_baseline = 0
    for (token_id, signal_type), raw_events in events_by_token_side.items():
        events = sorted(
            raw_events,
            key=lambda item: (
                item["timestamp"],
                str(item["handle"]).strip().lstrip("@").casefold(),
                int(item["eventId"]),
            ),
        )
        active: deque[dict[str, Any]] = deque()
        last_signal_at: datetime | None = None

        # Events with the same provider timestamp are simultaneous for this
        # backtest. Add the whole batch before checking the quorum so DB row order
        # cannot arbitrarily omit same-time KOL participants.
        for timestamp, timestamp_events in groupby(
            events, key=lambda item: item["timestamp"]
        ):
            batch = list(timestamp_events)
            while active and timestamp - active[0]["timestamp"] > window:
                active.popleft()
            active.extend(batch)

            # Count one identity once inside a signal window, retaining its newest
            # event even when it traded through multiple attributed wallets.
            by_handle: dict[str, dict[str, Any]] = {}
            for active_event in active:
                # X handles are case-insensitive. Multiple wallets or casing
                # variants for one identity must not inflate the KOL quorum.
                identity_key = str(active_event["handle"]).strip().lstrip("@").casefold()
                if not identity_key:
                    continue
                by_handle[identity_key] = active_event
            if len(by_handle) < min_kols:
                continue
            if last_signal_at is not None and timestamp - last_signal_at < cooldown:
                continue

            raw_signal_triggers += 1
            participants = sorted(by_handle.values(), key=lambda item: item["handle"])
            points = price_points.get(token_id, [])
            timestamps = price_timestamps.get(token_id, [])
            resolved_baseline = _price_at_or_before(
                points,
                timestamps,
                timestamp,
                max_age=timedelta(hours=2),
            )
            if resolved_baseline is None:
                # Advance the cooldown clock at the real trigger. Waiting for a later
                # observable price would bias the sample toward well-covered tokens.
                skipped_no_baseline += 1
                last_signal_at = timestamp
                continue

            baseline_price, baseline_timestamp = resolved_baseline
            returns: dict[str, Any] = {}
            for horizon in horizons_hours:
                target = timestamp + timedelta(hours=horizon)
                tolerance = timedelta(minutes=90 if horizon == 1 else 180 if horizon <= 6 else 360)
                future = _price_at_or_after(
                    points,
                    timestamps,
                    target,
                    max_lag=tolerance,
                )
                if future is None:
                    returns[f"{horizon}h"] = None
                    continue
                future_price, future_timestamp = future
                raw_return = (future_price / baseline_price - 1) * 100
                if not isfinite(raw_return):
                    returns[f"{horizon}h"] = None
                    continue
                directional = raw_return if signal_type == "accumulation" else -raw_return
                net_directional = directional - (cost_bps / 100)
                if not isfinite(net_directional):
                    returns[f"{horizon}h"] = None
                    continue
                returns[f"{horizon}h"] = {
                    "futurePriceUsd": round(future_price, 12),
                    "priceTimestamp": future_timestamp.isoformat(),
                    "rawReturnPct": round(raw_return, 3),
                    "directionalReturnPct": round(directional, 3),
                    "netDirectionalReturnPct": round(net_directional, 3),
                    "win": net_directional > 0,
                }

            token = tokens_by_id[token_id]
            all_signals.append(
                {
                    "signalType": signal_type,
                    "mint": token.mint_address,
                    "symbol": token.symbol,
                    "tokenName": token.name,
                    "signalAt": timestamp.isoformat(),
                    "windowMinutes": window_minutes,
                    "kolCount": len(participants),
                    "handles": [item["handle"] for item in participants],
                    "wallets": sorted({item["wallet"] for item in participants}),
                    # Keep tradeIds as a compatibility alias while exposing the true
                    # event ids explicitly to newer clients.
                    "tradeIds": sorted({int(item["eventId"]) for item in participants}),
                    "eventIds": sorted({int(item["eventId"]) for item in participants}),
                    "txSignatures": sorted({str(item["txSignature"]) for item in participants}),
                    "minParticipantConfidence": round(
                        min(item["confidence"] for item in participants), 2
                    ),
                    "baselinePriceUsd": round(float(baseline_price), 12),
                    "baselinePriceAt": baseline_timestamp.isoformat(),
                    "baselineSource": "token_metric_before_signal",
                    "returns": returns,
                }
            )
            last_signal_at = timestamp

    all_signals.sort(key=lambda item: item["signalAt"], reverse=True)

    by_horizon: dict[str, dict[str, Any]] = {}
    by_side: dict[str, dict[str, Any]] = {}
    for horizon in horizons_hours:
        key = f"{horizon}h"
        values = [
            float(signal["returns"][key]["netDirectionalReturnPct"])
            for signal in all_signals
            if signal["returns"].get(key) is not None
        ]
        by_horizon[key] = _summary(values)

    for side in ("accumulation", "distribution"):
        side_signals = [signal for signal in all_signals if signal["signalType"] == side]
        side_horizons: dict[str, Any] = {}
        for horizon in horizons_hours:
            key = f"{horizon}h"
            values = [
                float(signal["returns"][key]["netDirectionalReturnPct"])
                for signal in side_signals
                if signal["returns"].get(key) is not None
            ]
            side_horizons[key] = _summary(values)
        by_side[side] = {
            "signals": len(side_signals),
            "horizons": side_horizons,
        }

    returned_signals = all_signals[:max_signals]
    unique_events = len(canonical_events)
    return {
        "status": "ok",
        "generatedAt": now.isoformat(),
        "period": {
            "lookbackDays": lookback_days,
            "from": cutoff.isoformat(),
            "to": now.isoformat(),
        },
        "parameters": {
            "minKols": min_kols,
            "minConfidence": min_confidence,
            "windowMinutes": window_minutes,
            "cooldownMinutes": cooldown_minutes,
            "costBps": cost_bps,
            "horizonsHours": list(horizons_hours),
            "strictAttributionTime": strict_attribution_time,
        },
        "coverage": {
            "joinedEventRows": len(raw_rows),
            "uniqueEvents": unique_events,
            # Backward-compatible aliases consumed by the existing UI/tests.
            "joinedTradeRows": len(raw_rows),
            "uniqueTrades": unique_events,
            "eventsWithoutTokenRecord": events_without_token_record,
            "tokensWithAttributedTrades": len(token_ids),
            "tokensWithPriceHistory": len(price_points),
            "rawSignalTriggers": raw_signal_triggers,
            "signalsSkippedNoBaseline": skipped_no_baseline,
            "signals": len(all_signals),
            "returnedSignals": len(returned_signals),
            "signalsWith24hOutcome": sum(
                1 for signal in all_signals if signal["returns"].get("24h") is not None
            ),
        },
        "summary": {
            "byHorizon": by_horizon,
            "bySignalType": by_side,
        },
        "methodology": {
            "entryPrice": (
                "latest TokenMetric at or before the signal (max age 2h); "
                "signals without a pre-signal price are excluded from evaluated outcomes"
            ),
            "outcomes": (
                "first TokenMetric at or after each target horizon within a bounded lag tolerance"
            ),
            "eventGranularity": (
                "granular KOLTradeEvent swap legs identified by "
                "wallet + transaction signature + event index"
            ),
            "dedupe": (
                "one strongest eligible KOL attribution per on-chain event; "
                "one identity per rolling signal window"
            ),
            "transactionCost": f"{cost_bps} bps subtracted from directional return",
            "lookaheadGuard": (
                "future prices and provider trade prices are never used "
                "for signal construction or entry selection"
            ),
            "attributionBias": (
                "strict: each event only uses attributions already observed by that event timestamp"
                if strict_attribution_time
                else "current KOL attribution snapshot is applied to historical events; "
                "this can introduce selection/look-ahead bias"
            ),
            "attributionConfidenceCaveat": (
                "strict mode prevents identity labels first observed after an event from "
                "qualifying that event, but confidence and verification are read from the "
                "latest stored attribution snapshot; historical confidence look-ahead remains"
                if strict_attribution_time
                else "identity, confidence and verification use the current attribution snapshot"
            ),
        },
        "signals": returned_signals,
    }
