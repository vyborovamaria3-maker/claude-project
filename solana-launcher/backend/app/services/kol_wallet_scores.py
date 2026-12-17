from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta
from math import isfinite
from statistics import median
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.analytics import Wallet
from app.models.kol_intelligence import (
    KOLProfile,
    KOLTradeEvent,
    KOLTradeSyncState,
    KOLWalletAttribution,
)
from app.services.kol_intelligence import _as_utc, canonical_kol_event_rows
from app.services.kol_metrics import _fifo_realized, utcnow


def _utc_isoformat(value: datetime | None) -> str | None:
    normalized = _as_utc(value)
    return normalized.isoformat() if normalized is not None else None


def _median_datetime(values: list[datetime]) -> datetime:
    ordered = sorted(values)
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[middle]
    return ordered[middle - 1] + (ordered[middle] - ordered[middle - 1]) / 2


async def build_kol_wallet_scores(
    session: AsyncSession,
    *,
    lookback_days: int = 90,
    limit: int = 100,
    handle: str | None = None,
) -> dict[str, Any]:
    """Calculate explainable early-entry and consistency scores from observed swap events.

    Early entry is based on each wallet's first observed buy and is relative only to the
    eligible KOL-wallet cohort observed for each mint. It is not a claim that the wallet
    bought before the wider market. Consistency requires complete backfill and fully
    matched, fully priced FIFO sell events in the trailing 30 days.
    """
    lookback_days = max(7, min(int(lookback_days), 365))
    limit = max(1, min(int(limit), 500))
    now = utcnow()
    cutoff = now - timedelta(days=lookback_days)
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
                    KOLWalletAttribution.chain == "solana",
                    KOLTradeEvent.chain == "solana",
                    KOLWalletAttribution.confidence >= 50,
                    KOLTradeEvent.occurred_at >= cutoff,
                    KOLTradeEvent.occurred_at <= now,
                )
                .order_by(KOLTradeEvent.occurred_at.asc(), KOLTradeEvent.id.asc())
            )
        ).tuples().all()
    )
    eligible_rows = [
        row
        for row in raw_rows
        if (
            (event_at := _as_utc(row[0].occurred_at)) is not None
            and (first_seen := _as_utc(row[2].first_seen_at)) is not None
            and event_at >= first_seen
        )
    ]
    canonical_rows = canonical_kol_event_rows(eligible_rows)

    attribution_info: dict[int, dict[str, Any]] = {}
    # Key by on-chain wallet ID, not attribution row: one wallet can have
    # multiple historical identity links and must never count as multiple peers.
    first_by_mint_wallet: dict[str, dict[int, tuple[datetime, int]]] = defaultdict(dict)
    for event, wallet, attribution, profile in canonical_rows:
        attribution_id = int(attribution.id)
        occurred_at = _as_utc(event.occurred_at)
        if occurred_at is None:
            continue
        attribution_info[attribution_id] = {
            "analyticsWalletId": int(wallet.id),
            "handle": profile.twitter_handle,
            "wallet": wallet.wallet_address,
            "firstSeenAt": _as_utc(attribution.first_seen_at),
            "confidence": float(attribution.confidence or 0.0),
            "verified": bool(attribution.verified),
        }
        # Entry timing is based on first buys, not sells or arbitrary swap legs.
        if event.side != "buy":
            continue
        wallet_id = int(wallet.id)
        existing = first_by_mint_wallet[event.mint_address].get(wallet_id)
        if existing is None or occurred_at < existing[0]:
            first_by_mint_wallet[event.mint_address][wallet_id] = (
                occurred_at,
                attribution_id,
            )

    normalized_handle = handle.strip().lstrip("@").casefold() if handle else None
    selected_attribution_ids = {
        attribution_id
        for attribution_id, info in attribution_info.items()
        if normalized_handle is None
        or str(info["handle"]).strip().lstrip("@").casefold() == normalized_handle
    }
    analytics_wallet_ids = {
        int(attribution_info[attribution_id]["analyticsWalletId"])
        for attribution_id in selected_attribution_ids
    }
    sync_states = list(
        (
            await session.execute(
                select(KOLTradeSyncState).where(
                    KOLTradeSyncState.analytics_wallet_id.in_(analytics_wallet_ids)
                )
            )
        ).scalars().all()
    ) if analytics_wallet_ids else []
    sync_state_by_wallet = {
        int(state.analytics_wallet_id): state for state in sync_states
    }
    complete_wallet_ids = {
        wallet_id
        for wallet_id, state in sync_state_by_wallet.items()
        if state.backfill_complete
    }

    history_events_by_wallet: dict[int, list[KOLTradeEvent]] = defaultdict(list)
    if complete_wallet_ids:
        history_events = list(
            (
                await session.execute(
                    select(KOLTradeEvent)
                    .where(
                        KOLTradeEvent.analytics_wallet_id.in_(complete_wallet_ids),
                        KOLTradeEvent.chain == "solana",
                        KOLTradeEvent.occurred_at <= now,
                    )
                    .order_by(KOLTradeEvent.occurred_at.asc(), KOLTradeEvent.id.asc())
                )
            ).scalars().all()
        )
        for event in history_events:
            history_events_by_wallet[int(event.analytics_wallet_id)].append(event)

    entry_scores: dict[int, list[float]] = defaultdict(list)
    lead_minutes: dict[int, list[float]] = defaultdict(list)
    eligible_mints = 0
    for _mint, firsts in first_by_mint_wallet.items():
        # A minimum cohort avoids awarding a score from a two-wallet comparison.
        if len(firsts) < 3:
            continue
        eligible_mints += 1
        ordered = sorted(firsts.items(), key=lambda item: (item[1][0], item[0]))
        cohort_times = [entry[0] for _wallet_id, entry in ordered]
        median_timestamp = _median_datetime(cohort_times)
        denominator = max(1, len(ordered) - 1)
        rank = 0
        while rank < len(ordered):
            end = rank + 1
            while end < len(ordered) and ordered[end][1][0] == ordered[rank][1][0]:
                end += 1
            average_rank = (rank + end - 1) / 2
            timestamp = ordered[rank][1][0]
            score = 100.0 * (1.0 - average_rank / denominator)
            for _wallet_id, (_same_timestamp, attribution_id) in ordered[rank:end]:
                entry_scores[attribution_id].append(score)
                lead_minutes[attribution_id].append(
                    (median_timestamp - timestamp).total_seconds() / 60.0
                )
            rank = end

    scores: list[dict[str, Any]] = []
    consistency_coverage = 0
    for attribution_id, info in attribution_info.items():
        analytics_wallet_id = int(info["analyticsWalletId"])
        sync_state = sync_state_by_wallet.get(analytics_wallet_id)
        history_complete = analytics_wallet_id in complete_wallet_ids
        first_seen_at = info["firstSeenAt"]
        events = sorted(
            history_events_by_wallet.get(analytics_wallet_id, []),
            key=lambda event: (_as_utc(event.occurred_at) or now, event.id),
        )
        realized = _fifo_realized(events) if history_complete else {}
        daily: dict[str, list[float]] = defaultdict(list)
        closed = wins = 0
        recent_cutoff = now - timedelta(days=30)
        for event in events:
            occurred_at = _as_utc(event.occurred_at)
            if (
                occurred_at is None
                or occurred_at < recent_cutoff
                or (first_seen_at is not None and occurred_at < first_seen_at)
                or event.side != "sell"
            ):
                continue
            profit = realized.get(event.id)
            if profit is None or not isfinite(profit):
                continue
            closed += 1
            wins += int(profit > 0)
            daily[occurred_at.date().isoformat()].append(profit)

        # Determine daily PnL sign using scaled values to avoid overflow.
        profitable_days = 0
        for day_values in daily.values():
            scale = max((abs(value) for value in day_values), default=0.0)
            if scale > 0 and sum(value / scale for value in day_values) > 0:
                profitable_days += 1
        observed_days = len(daily)
        if closed and history_complete:
            consistency_coverage += 1
            win_rate = wins / closed * 100
            profitable_day_rate = (
                profitable_days / observed_days * 100 if observed_days else 0.0
            )
            raw_consistency = 0.6 * win_rate + 0.4 * profitable_day_rate
            reliability = min(1.0, closed / 10.0)
            consistency_score = raw_consistency * reliability
        else:
            win_rate = None
            profitable_day_rate = None
            consistency_score = None
            closed = 0

        entries = entry_scores.get(attribution_id, [])
        leads = lead_minutes.get(attribution_id, [])
        scores.append(
            {
                **{
                    key: value
                    for key, value in info.items()
                    if key not in {"analyticsWalletId", "firstSeenAt"}
                },
                "earlyEntryScore": round(sum(entries) / len(entries), 2) if entries else None,
                "earlyEntrySampleMints": len(entries),
                "medianLeadMinutesVsCohort": (
                    round(median(leads), 2) if leads else None
                ),
                "consistencyScore": (
                    round(consistency_score, 2) if consistency_score is not None else None
                ),
                "consistencySampleTrades": closed,
                "historyComplete": history_complete,
                "lastSuccessfulSyncAt": (
                    _utc_isoformat(sync_state.last_success_at)
                    if sync_state
                    else None
                ),
                "lastSyncStatus": sync_state.status if sync_state else None,
                "lastSyncAttemptAt": (
                    _utc_isoformat(sync_state.last_attempt_at)
                    if sync_state
                    else None
                ),
                "winRatePct": round(win_rate, 2) if win_rate is not None else None,
                "profitableDaysPct": (
                    round(profitable_day_rate, 2)
                    if profitable_day_rate is not None
                    else None
                ),
                "profitableDays": profitable_days,
                "observedTradingDays": observed_days,
                "sampleConfidence": (
                    "high" if closed >= 20 else "medium" if closed >= 5 else "low"
                ),
            }
        )

    scores.sort(
        key=lambda item: (
            item["earlyEntryScore"] if item["earlyEntryScore"] is not None else -1,
            item["consistencyScore"] if item["consistencyScore"] is not None else -1,
            item["wallet"],
        ),
        reverse=True,
    )
    # Keep the full cohort in the calculation above; filtering in SQL would
    # destroy the cross-wallet comparison required by Early Entry Score.
    if normalized_handle is not None:
        scores = [
            item for item in scores
            if str(item["handle"]).strip().lstrip("@").casefold() == normalized_handle
        ]
    return {
        "status": "ok" if canonical_rows else "no_local_trade_history",
        "generatedAt": now.isoformat(),
        "methodology": {
            "earlyEntry": (
                "rank of each wallet's first observed buy per mint against eligible "
                "attributed KOL wallets in the same local event cohort; minimum 3 wallets "
                "per mint; not a comparison against the full market"
            ),
            "consistency": (
                "available only after provider backfill_complete; FIFO cost basis uses full "
                "wallet event history while only post-attribution sells are scored, then "
                "60% fully matched sell win rate plus 40% "
                "profitable-day rate, multiplied by min(closed sell events / 10, 1); "
                "trailing 30 days"
            ),
            "lookaheadGuard": (
                "events before first_seen_at are excluded; cohort coverage and current "
                "attribution confidence can still bias historical samples"
            ),
            "ownershipClaim": False,
        },
        "coverage": {
            "joinedRows": len(raw_rows),
            "eligibleUniqueEvents": len(canonical_rows),
            "wallets": len(scores),
            "mintsWithThreeOrMoreWallets": eligible_mints,
            "walletsWithClosedSellSamples": consistency_coverage,
            "walletsWithCompleteBackfill": len(complete_wallet_ids),
            "lookbackDays": lookback_days,
        },
        "items": scores[:limit],
    }
