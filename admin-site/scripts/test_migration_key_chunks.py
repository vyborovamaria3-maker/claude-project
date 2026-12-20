#!/usr/bin/env python3
"""Unit coverage for bounded migration-key verification."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from migrate_admin_state_to_postgres import _assert_keys_migrated  # noqa: E402


class _Cursor:
    def __init__(self, *, missing_after: int | None = None):
        self.calls: list[list[object]] = []
        self.missing_after = missing_after
        self._row: dict[str, int] = {"count": 0}

    def execute(self, _query, params):
        keys = list(params[0])
        self.calls.append(keys)
        missing = 1 if self.missing_after is not None and len(self.calls) > self.missing_after else 0
        self._row = {"count": len(keys) - missing}

    def fetchone(self):
        return self._row


def main() -> None:
    cursor = _Cursor()
    _assert_keys_migrated(cursor, "admin_audit", "id", iter(range(25)), chunk_size=10)
    assert [len(batch) for batch in cursor.calls] == [10, 10, 5]

    failing = _Cursor(missing_after=1)
    try:
        _assert_keys_migrated(failing, "admin_audit", "id", iter(range(25)), chunk_size=10)
    except SystemExit as exc:
        assert "Incomplete PostgreSQL transfer" in str(exc)
    else:
        raise AssertionError("missing keys must fail closed")

    print("ADMIN_MIGRATION_KEY_CHUNKS_OK")


if __name__ == "__main__":
    main()
