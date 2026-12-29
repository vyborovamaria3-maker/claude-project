#!/usr/bin/env python3
"""Synthetic, offline author-outcomes archive for compiled subscriber canaries only."""
from __future__ import annotations

import hashlib
import json
import sys
import time
from pathlib import Path

TARGET = "E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump"
HISTORY = "9Pq7aLAbhDG2tTnS22cm6kuysZVcZpLFE368HWuypump"
ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
QUOTE = "So11111111111111111111111111111111111111112"
BASE = "https://api.geckoterminal.com/api/v2/networks/solana"
MINUTE5 = 300_000
HOUR = 3_600_000


def stable(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
                      allow_nan=False).encode()


def sha(value):
    return hashlib.sha256(stable(value)).hexdigest()


def synthetic_pool(mint):
    raw = hashlib.sha256(("fixture-only-pool-" + mint).encode()).digest()
    n = int.from_bytes(raw, "big")
    result = ""
    while n:
        n, digit = divmod(n, 58)
        result = ALPHABET[digit] + result
    return "1" * (len(raw) - len(raw.lstrip(b"\0"))) + result


def proof(mint, post, *, thin=False):
    pool = synthetic_pool(mint)
    fetched = post + 25 * HOUR
    candles = []
    for stamp in range(post - 24 * HOUR, post + 24 * HOUR + MINUTE5, MINUTE5):
        if stamp <= post:
            price = 1.0
        elif stamp <= post + HOUR:
            price = round(1 + .2 * (stamp - post) / HOUR, 9)
        else:
            price = round(1.2 + .3 * (stamp - post - HOUR) / (23 * HOUR), 9)
        volume = 50.0 if thin and stamp == post + HOUR else 1500.0
        candles.append([stamp, price, price * 1.02, price * .98, price, volume])
    return {
        "version": 1, "source": "geckoterminal", "network": "solana", "currency": "usd",
        "mint": mint, "pool": pool, "token_side": "base", "interval_ms": MINUTE5,
        "fetched_at": fetched, "pool_observed_at": fetched - 1000,
        "lookup_url": BASE + "/tokens/" + mint + "/pools?page=1",
        "request_url": BASE + "/pools/" + pool + "/ohlcv/minute?aggregate=5&limit=1000"
        "&currency=usd&token=base&include_empty_intervals=false&before_timestamp="
        + str(fetched // 1000),
        "pool_record": {
            "type": "pool", "id": "solana_" + pool,
            "attributes": {"address": pool, "pool_created_at": "2021-01-01T00:00:00Z"},
            "relationships": {
                "base_token": {"data": {"type": "token", "id": "solana_" + mint}},
                "quote_token": {"data": {"type": "token", "id": "solana_" + QUOTE}},
            },
        },
        "ohlcv_meta": {"base": {"address": mint}, "quote": {"address": QUOTE}},
        "candles": candles,
    }


def example(mint, post, *, handle, tweet_id, evidence, prospective=True, horizon=1, text=None):
    text = text or f"{mint} AI technology network research model infrastructure signal"
    entry_at = next(c[0] for c in evidence["candles"] if c[0] >= post)
    entry = next(c[1] for c in evidence["candles"] if c[0] == entry_at)
    exit_at = entry_at + horizon * HOUR
    exit_price = next(c[1] for c in evidence["candles"] if c[0] == exit_at)
    first_seen = post + 60_000 if prospective else post + HOUR
    discovered = post + 120_000 if prospective else post + HOUR + 60_000
    return {
        "tweet_id": str(tweet_id), "mint": mint, "author": handle, "posted_at": post,
        "source_text": text, "source_hash": hashlib.sha256(text.encode()).hexdigest(),
        "url": f"https://x.com/{handle}/status/{tweet_id}", "first_seen_at": first_seen,
        "discovered_at": discovered, "horizon_hours": horizon, "entry_at": entry_at,
        "exit_at": exit_at, "entry_usd": entry, "exit_usd": exit_price,
        "gross_return": exit_price / entry - 1,
        "net_return": exit_price * .99 / (entry * 1.01) - 1,
        "evidence_hash": sha(evidence), "evaluated_at": evidence["fetched_at"],
        "mode": "prospective" if prospective else "retrospective",
    }


def write_fixture(directory, now=None):
    directory = Path(directory)
    now = int(time.time() * 1000) if now is None else now
    post = now // MINUTE5 * MINUTE5 - 4 * 24 * HOUR
    old = post - 14 * 24 * HOUR
    current_proof = proof(TARGET, post)
    old_proof = proof(HISTORY, old)
    directory.mkdir(parents=True, exist_ok=True)
    evidence_dir = directory / "evidence"
    evidence_dir.mkdir(exist_ok=True)
    for value in (current_proof, old_proof):
        (evidence_dir / f"author-{sha(value)}.json").write_bytes(stable(value))
    rows = [
        example(TARGET, post, handle="fixturealpha", tweet_id="11110001", evidence=current_proof),
        example(TARGET, post + MINUTE5, handle="fixturebeta", tweet_id="11110002",
                evidence=current_proof, prospective=False),
        example(HISTORY, old, handle="fixturealpha", tweet_id="11110003", evidence=old_proof),
    ]
    report = {
        "version": 1, "checked_at": now - 1, "state": {"scan_caught_up": False},
        "totals": {"confirmed_posts": 3, "confirmed_tokens": 2}, "examples": rows,
        "authors": [], "candidates": [], "method": {"scope": "synthetic tests only"},
    }
    (directory / "report.json").write_bytes(stable(report))
    return {"mint": TARGET, "posts": 2, "authors": 2, "firstAuthor": "fixturealpha",
            "historicalCalls": 1, "historyQualified": False, "net1hPct": (1.2*.99/1.01-1)*100}


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("usage: fixture_author_outcomes.py NEW_DIRECTORY")
    print(json.dumps(write_fixture(sys.argv[1])))

