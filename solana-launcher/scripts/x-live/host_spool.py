"""Host-side signed request poller; network activity only for an unexpired authenticated request.

Run as a single low-memory host process, with dedicated ACL-restricted spool + key.
The browser state stays on host. No background searches or account rotation.
"""
from __future__ import annotations

import itertools
import json
import os
from pathlib import Path
import subprocess
import time

from app.services import telegram_spool_protocol as wire
from app.services import x_public_bridge as bridge


class Limiter:
    def __init__(self):
        self.last = 0.0
        self.cache: dict[str, tuple[float, dict]] = {}

    def get(self, mint: str, ticker: dict | None = None) -> tuple[int, dict]:
        now = time.monotonic()
        cache_key = mint + ":" + (ticker["symbol"] if ticker else "")
        old = self.cache.get(cache_key)
        if old and now - old[0] < 120:
            return 200, dict(old[1], fromCache=True)
        if self.last and now - self.last < 60:
            return 429, {"error": "collector_cooldown"}
        self.last = now
        try:
            driver = Path(__file__).with_name("host-reader-cli.mjs").resolve(strict=True)
            result = subprocess.run(
                ["node", str(driver)], input=json.dumps({"mint": mint, "ticker": ticker}), text=True,
                encoding="utf-8", capture_output=True, timeout=30, check=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            if result.returncode or len(result.stdout.encode("utf-8")) > 16384:
                return 503, {"error": "public_x_unavailable"}
            body = bridge.verify_report(json.loads(result.stdout), mint)
            if body["status"] in {"empty", "evidence"}:
                self.cache[cache_key] = (time.monotonic(), body)
                while len(self.cache) > 16:
                    del self.cache[next(iter(self.cache))]
            return 200, body
        except (OSError, ValueError, subprocess.SubprocessError):
            return 503, {"error": "public_x_unavailable"}


def host_once(root: str, key: str, limiter: Limiter, seen: dict[str, int]) -> int:
    p = wire.root_path(root)
    now = int(time.time())
    for ident in list(seen):
        if seen[ident] < now:
            del seen[ident]
    for folder, kind, size in (
        ("requests", bridge.REQUEST, wire.MAX_REQUEST),
        ("responses", bridge.RESULT, wire.MAX_RESPONSE),
    ):
        for f in itertools.islice((p / folder).glob("*.json"), 8):
            if not wire.valid_id(f.stem):
                continue
            try:
                old = wire.verify(wire.read_file(f, size), key)
                if old.get("kind") == kind and old.get("id") == f.stem:
                    if type(old.get("expires")) is int and old["expires"] < now:
                        wire.remove_exact(f)
            except (ValueError, OSError, TypeError):
                continue
    paths = list(itertools.islice((p / "requests").glob("*.json"), 3))
    if len(paths) > 2:
        return 0
    for f in sorted(paths):
        ident = f.stem
        if not wire.valid_id(ident) or ident in seen or len(seen) >= 128:
            continue
        try:
            data = wire.verify(wire.read_file(f, wire.MAX_REQUEST), key)
            if (
                set(data) not in ({"kind", "id", "mint", "created", "expires"},
                                  {"kind", "id", "mint", "created", "expires", "ticker"})
                or data["kind"] != bridge.REQUEST or data["id"] != ident
                or type(data["created"]) is not int or type(data["expires"]) is not int
                or data["expires"] != data["created"] + bridge.TTL
                or not data["created"] <= now <= data["expires"]
                or data["expires"] - now < 30
                or not bridge.valid_mint(data["mint"])
            ):
                continue
            res = wire.file_path(p, "responses", ident)
            if res.exists():
                continue
            seen[ident] = data["expires"]
            ticker = data.get("ticker")
            if ticker is not None:
                if (
                    not isinstance(ticker, dict) or set(ticker) != {"symbol", "observedAt"}
                    or not isinstance(ticker["symbol"], str)
                    or not bridge.TICKER.fullmatch(ticker["symbol"])
                    or type(ticker["observedAt"]) is not int
                    or not now * 1000 - 60_000 <= ticker["observedAt"] <= (now + 1) * 1000
                ):
                    ticker = None
            code, payload = limiter.get(data["mint"], ticker)
            result = dict(data, kind=bridge.RESULT, status=code, payload=payload)
            result.pop("ticker", None)
            if int(time.time()) <= data["expires"] and f.exists():
                wire.atomic(res, wire.signed(result, key), wire.MAX_RESPONSE)
            wire.remove_exact(f)
            return 1
        except (ValueError, OSError, TypeError, KeyError):
            continue
    return 0


def main():
    key = os.environ.get("X_PUBLIC_BRIDGE_BEARER", "")
    root = os.environ.get("X_PUBLIC_HOST_SPOOL_DIR", "")
    if not bridge.KEY.fullmatch(key) or not root:
        raise SystemExit("Private X bridge configuration missing")
    wire.root_path(root)
    # Caller must enforce singleton service (dedicated task instance) and private ACL.
    # No scheduled scans; polling only consumes explicitly signed requests.
    limiter, seen = Limiter(), {}
    while True:
        host_once(root, key, limiter, seen)
        time.sleep(.25)


if __name__ == "__main__":
    main()
