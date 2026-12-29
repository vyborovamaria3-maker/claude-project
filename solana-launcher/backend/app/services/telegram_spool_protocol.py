"""Private mount protocol for signed mint queries and bounded public evidence."""

import hashlib
import hmac
import itertools
import json
import os
import pathlib
import re
import secrets
import stat
import time

ID = re.compile(r"[a-f0-9]{32}")
MAX_REQUEST = 1024
MAX_RESPONSE = 65536
TTL = 45


def canonical(v):
    return json.dumps(
        v, ensure_ascii=True, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode("ascii")


def signature(payload, key):
    return hmac.new(key.encode("ascii"), canonical(payload), hashlib.sha256).hexdigest()


def signed(payload, key):
    return {"data": payload, "mac": signature(payload, key)}


def verify(value, key):
    if (
        not isinstance(value, dict)
        or set(value) != {"data", "mac"}
        or not isinstance(value["data"], dict)
        or not isinstance(value["mac"], str)
    ):
        raise ValueError("bad_envelope")
    if not hmac.compare_digest(
        value["mac"].encode("utf-8"), signature(value["data"], key).encode("ascii")
    ):
        raise ValueError("invalid_mac")
    return value["data"]


def valid_id(v):
    return isinstance(v, str) and bool(ID.fullmatch(v))


def reparse(path):
    try:
        return path.is_symlink() or bool(
            getattr(path.lstat(), "st_file_attributes", 0)
            & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
        )
    except FileNotFoundError:
        return False


def root_path(path):
    p = pathlib.Path(path)
    if not p.is_absolute() or reparse(p) or p.resolve(strict=True) != p:
        raise ValueError("private_spool_path")
    for name in ("requests", "responses"):
        d = p / name
        if reparse(d) or not d.is_dir() or d.resolve() != d:
            raise ValueError("private_spool_path")
    return p


def file_path(root, kind, ident):
    if not valid_id(ident) or kind not in ("requests", "responses"):
        raise ValueError("invalid_id")
    return root / kind / (ident + ".json")


def read_file(path, maximum):
    if reparse(path) or not path.is_file() or path.stat().st_size > maximum:
        raise ValueError("invalid_file")
    with path.open("rb") as f:
        b = f.read(maximum + 1)
    if len(b) > maximum:
        raise ValueError("oversize")
    return json.loads(b)


def atomic(path, value, maximum):
    data = canonical(value)
    if len(data) > maximum or reparse(path):
        raise ValueError("oversize_or_reparse")
    temp = path.with_name(path.stem + "." + secrets.token_hex(8) + ".tmp")
    try:
        with temp.open("xb") as f:
            f.write(data)
        os.replace(temp, path)
    finally:
        if temp.exists():
            temp.unlink()


def remove_exact(path):
    # Only generated, exact request/response filenames are passed here.
    if reparse(path):
        return
    try:
        path.unlink()
    except FileNotFoundError:
        pass


def request(root, key, mint, ticker=None):
    p = root_path(root)
    ident = secrets.token_hex(16)
    created = int(time.time())
    end = created + TTL
    if len(list(itertools.islice((p / "requests").glob("*.json"), 2))) >= 2:
        raise ValueError("queue_full")
    payload = {
        "kind": "telegram-public-mint",
        "id": ident,
        "mint": mint,
        "created": created,
        "expires": end,
    }
    if ticker is not None:
        if not isinstance(ticker, str) or not re.fullmatch(r"[A-Z0-9][A-Z0-9_]{1,14}", ticker):
            raise ValueError("invalid_ticker")
        payload["ticker"] = ticker
    atomic(file_path(p, "requests", ident), signed(payload, key), MAX_REQUEST)
    return ident, end


def check_request(v, key, ident):
    p = verify(v, key)
    now = int(time.time())
    if (
        set(p)
        not in (
            {"kind", "id", "mint", "created", "expires"},
            {"kind", "id", "mint", "created", "expires", "ticker"},
        )
        or (
            "ticker" in p
            and (
                not isinstance(p["ticker"], str)
                or not re.fullmatch(r"[A-Z0-9][A-Z0-9_]{1,14}", p["ticker"])
            )
        )
        or p.get("kind") != "telegram-public-mint"
        or p.get("id") != ident
        or type(p.get("created")) is not int
        or type(p.get("expires")) is not int
        or p["expires"] != p["created"] + TTL
        or not p["created"] <= now <= p["expires"]
        or not isinstance(p.get("mint"), str)
    ):
        raise ValueError("invalid_request")
    return p


def host_once(root, key, limiter, mint_ok, seen=None):
    p = root_path(root)
    checked = 0
    if seen is not None:
        now = int(time.time())
        for ident in list(seen):
            if seen[ident] < now:
                del seen[ident]
    # Reap only signed expired envelopes in these two dedicated queues, bounded.
    for kind, maxsize in (("requests", MAX_REQUEST), ("responses", MAX_RESPONSE)):
        for f in itertools.islice((p / kind).glob("*.json"), 8):
            if not valid_id(f.stem):
                continue
            try:
                old = verify(read_file(f, maxsize), key)
                if (
                    old.get("id") == f.stem
                    and old.get("kind")
                    == ("telegram-public-mint" if kind == "requests" else "telegram-public-result")
                    and type(old.get("expires")) is int
                    and int(time.time()) > old["expires"]
                ):
                    remove_exact(f)
            except (ValueError, OSError, TypeError):
                pass
    # Only consume up to eight exact-named files. Never read arbitrary paths.
    files = list(itertools.islice((p / "requests").glob("*.json"), 9))
    if len(files) > 8:
        return 0
    for path in sorted(files):
        ident = path.stem
        if not valid_id(ident):
            continue
        try:
            data = check_request(read_file(path, MAX_REQUEST), key, ident)
            res = file_path(p, "responses", ident)
            if res.exists() and not reparse(res):
                continue
            if not mint_ok(data["mint"]):
                continue
            if seen is not None:
                if ident in seen or len(seen) >= 128:
                    continue
                seen[ident] = data["expires"]
            code, body = (
                limiter.get(data["mint"], data["ticker"])
                if "ticker" in data
                else limiter.get(data["mint"])
            )
            envelope = {
                "kind": "telegram-public-result",
                "id": ident,
                "mint": data["mint"],
                "created": data["created"],
                "expires": data["expires"],
                "status": code,
                "payload": body,
            }
            # After expiration the caller has given up; do not write stale response.
            if int(time.time()) <= data["expires"]:
                atomic(res, signed(envelope, key), MAX_RESPONSE)
                checked += 1
            remove_exact(path)
        except (ValueError, OSError, TypeError):
            continue
    return checked


def await_response(root, key, ident, mint, end, seconds=40.0):
    p = root_path(root)
    deadline = min(time.monotonic() + seconds, time.monotonic() + max(0, end - time.time()))
    req = file_path(p, "requests", ident)
    res = file_path(p, "responses", ident)
    try:
        while time.monotonic() < deadline:
            if res.exists():
                data = verify(read_file(res, MAX_RESPONSE), key)
                if (
                    set(data) != {"kind", "id", "mint", "created", "expires", "status", "payload"}
                    or data.get("kind") != "telegram-public-result"
                    or data.get("id") != ident
                    or data.get("mint") != mint
                    or data.get("expires") != end
                    or data.get("created") != end - TTL
                    or type(data.get("status")) is not int
                    or data["status"] not in (200, 400, 429, 503)
                    or not isinstance(data.get("payload"), dict)
                ):
                    raise ValueError("bad_response")
                return data["status"], data["payload"]
            time.sleep(0.25)
        raise TimeoutError("no_private_spool_response")
    finally:
        remove_exact(req)
        remove_exact(res)


def publish_status(root, key, limiter):
    p = root_path(root)
    now = int(time.time())
    state = limiter.status()
    fresh = {
        "kind": "telegram-public-status",
        "created": now,
        "expires": now + 45,
        "mode": "on_demand_only",
        "busy": state["busy"],
        "last_public_check": state["last_public_check"],
        "full_telegram_coverage": False,
    }
    if state.get("ticker_query") is True:
        fresh["ticker_query"] = True
    atomic(p / "status.json", signed(fresh, key), MAX_REQUEST * 4)


def read_status(root, key):
    p = root_path(root)
    state = verify(read_file(p / "status.json", MAX_REQUEST * 4), key)
    now = int(time.time())
    if (
        set(state) - {"ticker_query"}
        != {
            "kind",
            "created",
            "expires",
            "mode",
            "busy",
            "last_public_check",
            "full_telegram_coverage",
        }
        or ("ticker_query" in state and state["ticker_query"] is not True)
        or state.get("kind") != "telegram-public-status"
        or state.get("mode") != "on_demand_only"
        or state.get("full_telegram_coverage") is not False
        or type(state.get("created")) is not int
        or type(state.get("expires")) is not int
        or state["expires"] != state["created"] + 45
        or not state["created"] <= now <= state["expires"]
        or type(state.get("busy")) is not bool
    ):
        raise ValueError("stale_or_invalid_status")
    return state
