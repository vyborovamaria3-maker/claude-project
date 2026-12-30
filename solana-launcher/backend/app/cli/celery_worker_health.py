"""Verify that this container's worker responds through its configured broker."""

from __future__ import annotations

import socket

from app.tasks.celery_app import celery_app


def main() -> int:
    destination = "celery@" + socket.gethostname()
    try:
        replies = celery_app.control.ping(destination=[destination], timeout=3)
        return (
            0 if any(row.get(destination, {}).get("ok") == "pong" for row in (replies or [])) else 1
        )
    except Exception:
        # A health failure must not emit a broker URL or configuration value.
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
