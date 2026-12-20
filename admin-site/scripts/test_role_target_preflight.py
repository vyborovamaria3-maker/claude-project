#!/usr/bin/env python3
"""Unit coverage for Admin PostgreSQL role preflight policy."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from provision_admin_postgres import _assert_role_targets_safe  # noqa: E402


class _Result:
    def __init__(self, rows):
        self._rows = rows

    def fetchall(self):
        return self._rows


class _FakeDb:
    def __init__(self, rows):
        self.rows = rows
        self.query = None
        self.params = None

    def execute(self, query, params):
        self.query = query
        self.params = params
        return _Result(self.rows)


def main() -> None:
    drifted = _FakeDb([
        ("admin_runtime", False),
    ])
    _assert_role_targets_safe(drifted, {"admin_runtime"})
    assert "rolsuper" in drifted.query
    assert drifted.params == (["admin_runtime"],)

    superuser = _FakeDb([
        ("admin_runtime", True),
    ])
    try:
        _assert_role_targets_safe(superuser, {"admin_runtime"})
    except RuntimeError as exc:
        assert "superuser" in str(exc)
    else:
        raise AssertionError("existing superuser must remain a hard preflight failure")

    print("ADMIN_ROLE_PREFLIGHT_POLICY_OK")


if __name__ == "__main__":
    main()
