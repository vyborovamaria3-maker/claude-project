"""Bounded read-only snapshot adapter; no collection, network or database changes."""
from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import threading
import time
from pathlib import Path
from typing import Any

from app.services.x_dossier_model import (
    annotate,
    arr,
    build_dossier,
    empty_dossier,
    ms,
    obj,
    safe_hash,
    valid_mint,
    validated_proof,
    verified_source,
)

CAP = 8 * 1024 * 1024
TOTAL = 48 * 1024 * 1024
SLOTS = threading.BoundedSemaphore(2)
FIXED = {"report.json", "groups.json", "timing.json", "recurring.json"}


class XDossierBusy(Exception):
    pass


class Snapshot:
    def __init__(self, path: str):
        if not Path(path).is_absolute():
            raise ValueError("absolute archive root required")
        self.fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        self.bytes = 0
        self.reads = 0
        self.deadline = time.monotonic() + 6

    def close(self):
        os.close(self.fd)

    def read(self, name: str, subdir: str | None = None) -> dict[str, Any]:
        if subdir is None:
            allowed = name in FIXED
        else:
            prefix = {"groups": "group", "evidence": "author"}.get(subdir)
            allowed = bool(prefix and re.fullmatch(prefix + r"-[a-f0-9]{64}\.json", name))
        if not allowed or self.reads >= 40 or time.monotonic() > self.deadline:
            return {}
        self.reads += 1
        child = None
        fd = None
        try:
            if subdir:
                child = os.open(
                    subdir, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=self.fd
                )
            fd = os.open(
                name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK,
                dir_fd=child if child is not None else self.fd,
            )
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_size > min(CAP, TOTAL-self.bytes):
                return {}
            with os.fdopen(fd, "rb") as stream:
                fd = None
                raw = stream.read(min(CAP, TOTAL-self.bytes) + 1)
            self.bytes += len(raw)
            if self.bytes > TOTAL or len(raw) > CAP:
                return {}
            return obj(json.loads(raw))
        except (OSError, ValueError, UnicodeError, RecursionError):
            return {}
        finally:
            if fd is not None:
                os.close(fd)
            if child is not None:
                os.close(child)


def _records(snapshot: Snapshot, mint: str, now: int) -> dict[str, Any]:
    report = snapshot.read("report.json")
    archive = ms(report.get("checked_at"), now)
    if report.get("version") != 1 or archive is None:
        return empty_dossier(mint, "unavailable", "Архив авторов X отсутствует или некорректен.")
    records = []
    proofs = {}
    seen_proofs: set[str] = set()
    seen_groups: set[str] = set()

    def source(row, date, kind, *, first=False):
        if date is None:
            return None
        try:
            return verified_source(obj(row), now, first=first, archive_at=date, source=kind)
        except (ValueError, UnicodeError, OverflowError, TypeError):
            return None

    def add(p):
        if not p:
            return
        records.append(p)
        for h in p["_hashes"]:
            if h in seen_proofs or len(seen_proofs) >= 24:
                continue
            seen_proofs.add(h)
            raw = snapshot.read("author-" + h + ".json", "evidence")
            try:
                proof = validated_proof(raw, h, now)
            except (ValueError, TypeError, RecursionError, OverflowError):
                proof = None
            if proof:
                proofs[h] = proof

    examples = [
        p for raw in arr(report.get("examples"), 60)
        if (p := source(raw, archive, "example", first=True))
    ]
    for p in examples:
        if p["mint"] == mint:
            add(p)

    group_index = snapshot.read("groups.json")
    group_date = ms(group_index.get("checked_at"), now)

    def group(group_id, token, date):
        if (
            date is None or safe_hash(group_id) is None or not valid_mint(token)
            or group_id in seen_groups or len(seen_groups) >= 12
        ):
            return
        seen_groups.add(group_id)
        value = snapshot.read("group-" + group_id + ".json", "groups")
        if value.get("id") != group_id or value.get("mint") != token:
            return
        if value.get("token_confirmed") is not True:
            return
        members = arr(value.get("members"), 100)
        ids = [obj(p).get("tweet_id") for p in members]
        if not ids or not all(isinstance(i, str) and re.fullmatch(r"[1-9][0-9]{0,23}", i)
            for i in ids):
            return
        if len(set(ids)) != len(ids):
            return
        digest = hashlib.sha256(
            ("group-v1|" + token + "|" + "|".join(sorted(ids))).encode()
        ).hexdigest()
        if digest != group_id:
            return
        for row in members:
            r = obj(row)
            if r.get("mint") == token and r.get("token_status") == "confirmed":
                add(source(r, date, "group"))

    for item in arr(group_index.get("groups"), 100):
        g = obj(item)
        if g.get("mint") == mint and g.get("token_confirmed") is True:
            group(g.get("id"), mint, group_date)

    timing = snapshot.read("timing.json")
    timing_date = ms(timing.get("checked_at"), now)
    for row in arr(timing.get("records"), 1000):
        r = obj(row)
        if r.get("mint") == mint:
            add(source(r, timing_date, "timing"))

    active = {
        p["handle"] for p in records if p["mint"] == mint and annotate(p, proofs, now) is not None
    }
    for p in examples:
        if p["mint"] != mint and p["handle"] in active:
            add(p)
    # Earlier exact group evidence may contradict a prospective first marker.
    for item in arr(group_index.get("groups"), 100):
        g = obj(item)
        if g.get("mint") != mint and active.intersection(arr(g.get("authors"), 100)):
            if g.get("token_confirmed") is True:
                group(g.get("id"), g.get("mint"), group_date)
    recurrent = snapshot.read("recurring.json")
    recur_date = ms(recurrent.get("checked_at"), now)
    for item in arr(recurrent.get("pairs"), 100):
        r = obj(item)
        authors = arr(r.get("authors"), 2)
        if len(authors) != 2 or not all(isinstance(a, str) and a in active for a in authors):
            continue
        for entry in arr(r.get("tokens"), 20):
            e = obj(entry)
            if e.get("token_confirmed") is True and e.get("mint") != mint:
                group(e.get("group_id"), e.get("mint"), recur_date)
    return build_dossier(mint, records, proofs, now, archive)


def read_x_dossier(mint: str, directory: str | None = None, now: int | None = None) -> dict:
    if not valid_mint(mint):
        raise ValueError("invalid mint")
    path = directory if directory is not None else os.environ.get(
        "X_AUTHOR_OUTCOMES_READ_DIRECTORY")
    if not path:
        return empty_dossier(mint, "unavailable",
            "Архив авторов X не подключён; live X недоступен.")
    if not SLOTS.acquire(blocking=False):
        raise XDossierBusy()
    snapshot = None
    try:
        snapshot = Snapshot(path)
        return _records(snapshot, mint, now if now is not None else time.time_ns() // 1_000_000)
    except (OSError, ValueError, TypeError, RecursionError, OverflowError, UnicodeError):
        return empty_dossier(mint, "unavailable", "Не удалось безопасно прочитать архив авторов X.")
    finally:
        if snapshot is not None:
            snapshot.close()
        SLOTS.release()
