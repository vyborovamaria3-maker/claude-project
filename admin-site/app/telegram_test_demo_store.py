"""State for the deliberately isolated Telegram TEST demo, never a business database."""
from __future__ import annotations

import os
import sqlite3
import stat
from contextlib import closing
from pathlib import Path
from typing import NamedTuple

SCOPE = "potapoff-telegram-test-demo-v1"
MARKER = "telegram-test-demo-only"
NAME = "policy.sqlite3"


class PolicyUnavailable(Exception):
    pass


class StaleRevision(Exception):
    pass


class Policy(NamedTuple):
    enabled: bool
    revision: int


def _safe(p: Path) -> bool:
    s = p.lstat()
    return not (stat.S_ISLNK(s.st_mode) or getattr(s, "st_file_attributes", 0) & 0x400)


def _file(directory: Path) -> Path:
    # Operators choose a dedicated mount/ACL, not a path from any HTTP input.
    marker, db = directory / MARKER, directory / NAME
    try:
        if not (directory.is_absolute() and _safe(directory) and directory.is_dir()
                and _safe(marker) and marker.is_file() and marker.stat().st_size <= 100
                and marker.read_text(encoding="ascii").strip() == SCOPE
                and _safe(db) and db.is_file() and db.stat().st_size <= 2 * 1024**2):
            raise PolicyUnavailable()
    except OSError as exc:
        raise PolicyUnavailable() from exc
    return db


def initialize(directory: Path) -> None:
    """Provision one new, empty, operator-selected TEST directory. Never replace a database."""
    if not directory.is_absolute():
        raise ValueError("An absolute dedicated TEST directory is required")
    directory.mkdir(mode=0o700, parents=False, exist_ok=False)
    (directory / MARKER).write_text(SCOPE, encoding="ascii")
    with closing(sqlite3.connect(directory / NAME)) as c, c:
        c.execute("CREATE TABLE policy (id INTEGER PRIMARY KEY CHECK(id=1), scope TEXT NOT NULL, "
                  "enabled INTEGER NOT NULL CHECK(enabled IN(0,1)), revision INTEGER NOT NULL CHECK(revision>=0))")
        c.execute("INSERT INTO policy VALUES(1,?,0,0)", (SCOPE,))


def _connect(directory: Path, mode: str) -> sqlite3.Connection:
    return sqlite3.connect(_file(directory).as_uri() + "?mode=" + mode, uri=True, timeout=0.4)


def _read(c: sqlite3.Connection) -> Policy:
    row = c.execute("SELECT enabled, revision FROM policy WHERE id=1 AND scope=?", (SCOPE,)).fetchone()
    if not row or row[0] not in (0, 1) or type(row[1]) is not int or row[1] < 0:
        raise PolicyUnavailable()
    return Policy(bool(row[0]), row[1])


def read(directory: Path) -> Policy:
    try:
        with closing(_connect(directory, "ro")) as c:
            c.execute("PRAGMA query_only=ON")
            return _read(c)
    except (sqlite3.Error, OSError) as exc:
        raise PolicyUnavailable() from exc


def set_enabled(directory: Path, enabled: bool, expected_revision: int) -> Policy:
    if type(enabled) is not bool or type(expected_revision) is not int or expected_revision < 0:
        raise ValueError("Invalid test policy")
    try:
        with closing(_connect(directory, "rw")) as c, c:
            c.execute("BEGIN IMMEDIATE")
            current = _read(c)
            if current.revision != expected_revision:
                raise StaleRevision()
            if current.enabled != enabled:
                c.execute("UPDATE policy SET enabled=?, revision=revision+1 WHERE id=1 AND scope=?",
                          (int(enabled), SCOPE))
            return _read(c)
    except (sqlite3.Error, OSError) as exc:
        raise PolicyUnavailable() from exc


def configured_directory() -> Path:
    value = os.environ.get("POTAPOFF_TELEGRAM_TEST_CONTROL_DIR", "")
    if os.environ.get("POTAPOFF_LOCAL_TELEGRAM_TEST_MODE") != "1" or not value:
        raise PolicyUnavailable()
    return Path(value)
