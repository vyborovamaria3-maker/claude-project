from __future__ import annotations

from collections import defaultdict
from datetime import UTC, datetime, timedelta
from math import isfinite
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.analytics import Token, Wallet, WalletLink, WalletTrade
from app.models.kol_intelligence import KOLProfile, KOLTradeEvent, KOLWalletAttribution


def utcnow() -> datetime:
    return datetime.now(UTC)


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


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


def _temporal_coactivity_assessment(
    shared_token_count: int,
    gaps_minutes: list[float],
    *,
    sample_truncated: bool,
) -> tuple[int, float | None, float | None, str]:
    """Return observed co-active mint count, ratio, score and coverage label."""
    if shared_token_count <= 0:
        return 0, None, None, "no_shared_tokens"
    coactive_tokens = sum(
        1 for gap in gaps_minutes if isfinite(gap) and 0 <= gap <= 30
    )
    if sample_truncated:
        return coactive_tokens, None, None, "insufficient_temporal_coverage"

    ratio = coactive_tokens / shared_token_count
    score = min(100.0, ratio * 60.0 + min(coactive_tokens, 5) * 8.0)
    if coactive_tokens >= 2 and score >= 70:
        level = "elevated_temporal_coactivity"
    elif score >= 35:
        level = "moderate_temporal_coactivity"
    else:
        level = "low_temporal_coactivity"
    return coactive_tokens, ratio, score, level


def canonical_kol_event_rows(
    rows: list[tuple[KOLTradeEvent, Wallet, KOLWalletAttribution, KOLProfile]],
) -> list[tuple[KOLTradeEvent, Wallet, KOLWalletAttribution, KOLProfile]]:
    """Return one canonical identity attribution per blockchain event."""
    best_by_event: dict[int, tuple[KOLTradeEvent, Wallet, KOLWalletAttribution, KOLProfile]] = {}
    for row in rows:
        event, _wallet, attribution, profile = row
        existing = best_by_event.get(event.id)
        if existing is None or _attribution_rank(attribution, profile) > _attribution_rank(
            existing[2], existing[3]
        ):
            best_by_event[event.id] = row
    return list(best_by_event.values())


async def build_kol_token_intelligence(
    session: AsyncSession,
    mint_address: str,
) -> dict[str, Any]:
    now = utcnow()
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
                    KOLTradeEvent.mint_address == mint_address,
                    KOLTradeEvent.chain == "solana",
                    KOLTradeEvent.occurred_at >= now - timedelta(days=7),
                    KOLTradeEvent.occurred_at <= now,
                    KOLWalletAttribution.chain == "solana",
                    KOLWalletAttribution.confidence >= 50,
                )
            )
        )
        .tuples()
        .all()
    )
    # Point-in-time identity guard: a wallet must not be attributed to a KOL
    # before the attribution was first observed by this system. Without this,
    # current labels can leak backwards into historical token-flow signals.
    eligible_rows = [
        row
        for row in raw_rows
        if (
            (event_at := _as_utc(row[0].occurred_at)) is not None
            and (first_seen := _as_utc(row[2].first_seen_at)) is not None
            and event_at >= first_seen
        )
    ]
    rows = canonical_kol_event_rows(eligible_rows)
    if not rows:
        historical_event_count = await session.scalar(
            select(func.count(KOLTradeEvent.id)).where(
                KOLTradeEvent.mint_address == mint_address,
                KOLTradeEvent.chain == "solana",
                KOLTradeEvent.occurred_at < now - timedelta(days=7),
                KOLTradeEvent.occurred_at <= now,
            )
        )
        return {
            "status": (
                "no_recent_local_trade_history"
                if historical_event_count
                else "no_local_trade_history"
            ),
            "historical_event_count": int(historical_event_count or 0),
            "mint": mint_address,
            "ownership_claim": False,
            "windows": {},
            "actors": [],
        }

    windows: dict[str, Any] = {}
    for label, delta in (
        ("1h", timedelta(hours=1)),
        ("24h", timedelta(hours=24)),
        ("7d", timedelta(days=7)),
    ):
        cutoff = now - delta
        buyers: set[str] = set()
        sellers: set[str] = set()
        handles_by_identity: dict[str, str] = {}
        buy_value = 0.0
        sell_value = 0.0
        buy_event_count = 0
        sell_event_count = 0
        valued_buys = 0
        valued_sells = 0
        high_confidence_buyers: set[str] = set()

        for event, _wallet, attribution, profile in rows:
            occurred_at = _as_utc(event.occurred_at)
            if occurred_at is None or occurred_at < cutoff:
                continue
            handle = profile.twitter_handle.strip().lstrip("@")
            identity = handle.casefold()
            if not identity:
                continue
            handles_by_identity.setdefault(identity, handle)
            try:
                value = float(event.value_usd) if event.value_usd is not None else None
            except (TypeError, ValueError, OverflowError):
                value = None
            if value is not None and (not isfinite(value) or value < 0):
                value = None
            if event.side == "buy":
                buy_event_count += 1
                buyers.add(identity)
                if attribution.confidence >= 90:
                    high_confidence_buyers.add(identity)
                if value is not None and value >= 0:
                    buy_value += value
                    valued_buys += 1
            elif event.side == "sell":
                sell_event_count += 1
                sellers.add(identity)
                if value is not None and value >= 0:
                    sell_value += value
                    valued_sells += 1

        totals_finite = isfinite(buy_value) and isfinite(sell_value)
        event_count = buy_event_count + sell_event_count
        buy_valuation_complete = valued_buys == buy_event_count
        sell_valuation_complete = valued_sells == sell_event_count
        valuation_complete = (
            event_count > 0
            and buy_valuation_complete
            and sell_valuation_complete
        )
        # A partial sum is not a trustworthy net-flow estimate: missing values
        # on either side can reverse the apparent direction of KOL activity.
        net_flow = (
            buy_value - sell_value
            if event_count > 0 and valuation_complete
            and totals_finite
            else None
        )
        if net_flow is not None and not isfinite(net_flow):
            net_flow = None
        ratio = (len(buyers) / max(1, len(sellers))) if buyers else 0.0
        windows[label] = {
            "buyers": len(buyers),
            "sellers": len(sellers),
            "buyer_seller_ratio": round(ratio, 3),
            "high_confidence_buyers": len(high_confidence_buyers),
            "gross_buy_value_usd": (
                round(buy_value, 2)
                if buy_event_count and buy_valuation_complete and isfinite(buy_value)
                else None
            ),
            "gross_sell_value_usd": (
                round(sell_value, 2)
                if sell_event_count and sell_valuation_complete and isfinite(sell_value)
                else None
            ),
            "net_flow_usd": round(net_flow, 2) if net_flow is not None else None,
            "handles": sorted(handles_by_identity[key] for key in (buyers | sellers))[:50],
            "valuation_coverage": {
                "buy_events": valued_buys,
                "sell_events": valued_sells,
                "event_count": event_count,
                "buy_event_count": buy_event_count,
                "sell_event_count": sell_event_count,
                "unvalued_buy_events": buy_event_count - valued_buys,
                "unvalued_sell_events": sell_event_count - valued_sells,
                "complete": valuation_complete,
                "totals_finite": totals_finite,
            },
        }

    actor_map: dict[str, dict[str, Any]] = {}
    for event, wallet, _attribution, profile in rows:
        handle = profile.twitter_handle.strip().lstrip("@")
        identity = handle.casefold()
        if not identity:
            continue
        actor = actor_map.setdefault(
            identity,
            {
                "handle": handle,
                "display_name": profile.display_name,
                "profile_confidence": profile.confidence,
                "verified": profile.verified,
                "wallets": set(),
                "trades": 0,
                "last_activity_at": None,
            },
        )
        actor["wallets"].add(wallet.wallet_address)
        actor["trades"] += 1
        activity = _as_utc(event.occurred_at)
        if activity and (
            actor["last_activity_at"] is None or activity > actor["last_activity_at"]
        ):
            actor["last_activity_at"] = activity

    actors = []
    for actor in actor_map.values():
        actors.append(
            {
                **actor,
                "wallets": sorted(actor["wallets"]),
                "last_activity_at": (
                    actor["last_activity_at"].isoformat() if actor["last_activity_at"] else None
                ),
            }
        )
    actors.sort(
        key=lambda item: (
            item["last_activity_at"] or "",
            item["profile_confidence"],
        ),
        reverse=True,
    )

    one_hour = windows["1h"]
    net = one_hour.get("net_flow_usd")
    if (
        one_hour["buyers"] >= 3
        and one_hour["buyer_seller_ratio"] >= 2
        and net is not None
        and net > 0
    ):
        signal = "kol_accumulation"
    elif (
        one_hour["sellers"] >= 3
        and one_hour["sellers"] > one_hour["buyers"]
        and net is not None
        and net < 0
    ):
        signal = "kol_distribution"
    elif one_hour["buyers"] or one_hour["sellers"]:
        signal = "mixed_kol_activity"
    else:
        signal = "no_recent_kol_activity"

    return {
        "status": "ok",
        "mint": mint_address,
        "signal": signal,
        "ownership_claim": False,
        "attribution_note": (
            "Each on-chain KOLTradeEvent is counted once using an eligible identity "
            "attribution; events before first_seen_at are excluded and handles are "
            "deduplicated case-insensitively. Confidence and verification use the latest "
            "stored attribution snapshot, so historical confidence look-ahead remains. "
            "Behavioral or related-wallet links are not treated as proof of ownership."
        ),
        "event_source": "kol_trade_events",
        "windows": windows,
        "actors": actors[:30],
    }


async def _token_participation(
    session: AsyncSession,
    wallet_ids: set[int],
    *,
    as_of: datetime | None = None,
) -> dict[int, set[str]]:
    token_sets: dict[int, set[str]] = {wallet_id: set() for wallet_id in wallet_ids}
    as_of = as_of or utcnow()
    if not wallet_ids:
        return token_sets

    event_rows = (
        await session.execute(
            select(KOLTradeEvent.analytics_wallet_id, KOLTradeEvent.mint_address)
            .where(
                KOLTradeEvent.analytics_wallet_id.in_(wallet_ids),
                KOLTradeEvent.chain == "solana",
                KOLTradeEvent.occurred_at <= as_of,
            )
            .distinct()
        )
    ).all()
    for wallet_id, mint in event_rows:
        token_sets.setdefault(int(wallet_id), set()).add(str(mint))

    missing = {wallet_id for wallet_id, tokens in token_sets.items() if not tokens}
    if missing:
        legacy_rows = (
            await session.execute(
                select(WalletTrade.wallet_id, Token.mint_address)
                .join(Token, Token.id == WalletTrade.token_id)
                .where(
                    WalletTrade.wallet_id.in_(missing),
                    WalletTrade.buy_timestamp <= as_of,
                )
                .distinct()
            )
        ).all()
        for wallet_id, mint in legacy_rows:
            token_sets.setdefault(int(wallet_id), set()).add(str(mint))
    return token_sets


async def related_wallet_candidates(
    session: AsyncSession,
    wallet_address: str,
    *,
    limit: int = 20,
) -> list[dict[str, Any]]:
    """Return behavioral wallet candidates using bounded Jaccard token overlap.

    Event-ledger overlap is primary. Legacy wallet_links remains a candidate source
    only, because its stored counters historically inflated across refreshes. No
    behavioral candidate is presented as an ownership claim.
    """
    wallet = (
        await session.execute(
            select(Wallet).where(Wallet.wallet_address == wallet_address).limit(1)
        )
    ).scalar_one_or_none()
    if wallet is None:
        return []

    requested_limit = max(1, min(limit, 100))
    candidate_limit = min(500, max(50, requested_limit * 8))
    now = utcnow()
    source_tokens = (
        await _token_participation(session, {wallet.id}, as_of=now)
    ).get(wallet.id, set())
    if not source_tokens:
        return []

    overlap_rows = (
        await session.execute(
            select(
                KOLTradeEvent.analytics_wallet_id,
                func.count(func.distinct(KOLTradeEvent.mint_address)).label("shared"),
            )
            .where(
                KOLTradeEvent.analytics_wallet_id != wallet.id,
                KOLTradeEvent.chain == "solana",
                KOLTradeEvent.occurred_at <= now,
                KOLTradeEvent.mint_address.in_(source_tokens),
            )
            .group_by(KOLTradeEvent.analytics_wallet_id)
            .order_by(func.count(func.distinct(KOLTradeEvent.mint_address)).desc())
            .limit(candidate_limit)
        )
    ).all()
    candidate_ids = {int(wallet_id) for wallet_id, _shared in overlap_rows}

    legacy_links = list(
        (
            await session.execute(
                select(WalletLink).where(
                    or_(
                        WalletLink.wallet_a_id == wallet.id,
                        WalletLink.wallet_b_id == wallet.id,
                    )
                )
                .order_by(WalletLink.similarity_score.desc())
                .limit(candidate_limit)
            )
        ).scalars().all()
    )
    legacy_by_other: dict[int, WalletLink] = {}
    for link in legacy_links:
        other_id = link.wallet_b_id if link.wallet_a_id == wallet.id else link.wallet_a_id
        candidate_ids.add(other_id)
        legacy_by_other[other_id] = link

    if not candidate_ids:
        return []
    others = {
        item.id: item
        for item in (
            await session.execute(select(Wallet).where(Wallet.id.in_(candidate_ids)))
        ).scalars().all()
    }
    token_sets = await _token_participation(
        session, {wallet.id, *candidate_ids}, as_of=now
    )

    # Jaccard overlap says two wallets traded the same assets, not that they
    # coordinated. Add a separate, bounded temporal-co-activity evidence signal.
    temporal_cutoff = now - timedelta(days=90)
    temporal_rows = (
        await session.execute(
            select(
                KOLTradeEvent.analytics_wallet_id,
                KOLTradeEvent.mint_address,
                KOLTradeEvent.occurred_at,
            )
            .where(
                KOLTradeEvent.analytics_wallet_id.in_({wallet.id, *candidate_ids}),
                KOLTradeEvent.mint_address.in_(source_tokens),
                KOLTradeEvent.chain == "solana",
                KOLTradeEvent.occurred_at >= temporal_cutoff,
                KOLTradeEvent.occurred_at <= now,
            )
            .order_by(KOLTradeEvent.occurred_at.desc())
            .limit(20_000)
        )
    ).all()
    temporal_sample_truncated = len(temporal_rows) == 20_000
    activity: dict[tuple[int, str], set[datetime]] = defaultdict(set)
    for wallet_id, mint, occurred_at in temporal_rows:
        normalized_at = _as_utc(occurred_at)
        if normalized_at is not None:
            activity[(int(wallet_id), str(mint))].add(normalized_at)

    result: list[dict[str, Any]] = []
    for other_id in candidate_ids:
        other = others.get(other_id)
        if other is None:
            continue
        other_tokens = token_sets.get(other_id, set())
        shared_tokens = source_tokens & other_tokens
        if not shared_tokens:
            continue
        union_tokens = source_tokens | other_tokens
        similarity = len(shared_tokens) / len(union_tokens) if union_tokens else 0.0
        temporal_gaps_minutes: list[float] = []
        for mint in shared_tokens:
            source_times = sorted(activity.get((wallet.id, mint), set()))
            candidate_times = sorted(activity.get((other_id, mint), set()))
            left = right = 0
            minimum_gap: float | None = None
            while left < len(source_times) and right < len(candidate_times):
                gap = abs((source_times[left] - candidate_times[right]).total_seconds()) / 60
                minimum_gap = gap if minimum_gap is None else min(minimum_gap, gap)
                if source_times[left] < candidate_times[right]:
                    left += 1
                else:
                    right += 1
            if minimum_gap is not None:
                temporal_gaps_minutes.append(minimum_gap)

        (
            coactive_tokens,
            coactivity_ratio,
            coactivity_score,
            coactivity_level,
        ) = _temporal_coactivity_assessment(
            len(shared_tokens),
            temporal_gaps_minutes,
            sample_truncated=temporal_sample_truncated,
        )
        min_temporal_gap = min(temporal_gaps_minutes) if temporal_gaps_minutes else None
        legacy_link = legacy_by_other.get(other_id)
        result.append(
            {
                "address": other.wallet_address,
                "similarity_score": round(max(0.0, min(1.0, similarity)), 6),
                "co_activity_shared_tokens_30m": coactive_tokens,
                "co_activity_ratio_30m": (
                    round(coactivity_ratio, 6) if coactivity_ratio is not None else None
                ),
                "co_activity_score": (
                    round(coactivity_score, 2) if coactivity_score is not None else None
                ),
                "co_activity_level": coactivity_level,
                "co_activity_min_gap_minutes": (
                    round(min_temporal_gap, 2) if min_temporal_gap is not None else None
                ),
                "temporal_evidence": {
                    "method": "same_mint_activity_within_30m",
                    "lookback_days": 90,
                    "sample_truncated": temporal_sample_truncated,
                    "events_scanned": len(temporal_rows),
                    "is_ownership_proof": False,
                },
                "shared_tokens_count": len(shared_tokens),
                "first_interaction_date": (
                    legacy_link.first_interaction_date.isoformat()
                    if legacy_link and legacy_link.first_interaction_date
                    else None
                ),
                "details": {
                    **((legacy_link.details or {}) if legacy_link else {}),
                    "method": "jaccard_unique_token_participation",
                    "event_ledger_primary": True,
                    "legacy_graph_candidate": legacy_link is not None,
                    "stored_shared_tokens_count": (
                        legacy_link.shared_tokens_count if legacy_link else None
                    ),
                },
                "classification": "possible_related_wallet",
                "ownership_claim": False,
            }
        )

    result.sort(
        key=lambda item: (
            item["co_activity_score"] if item["co_activity_score"] is not None else -1,
            item["similarity_score"],
            item["shared_tokens_count"],
            item["address"],
        ),
        reverse=True,
    )
    return result[:requested_limit]
