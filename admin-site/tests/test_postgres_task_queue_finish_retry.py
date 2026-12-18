from __future__ import annotations

import sys
import threading
import unittest
from pathlib import Path

import psycopg

ADMIN_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ADMIN_ROOT))

from app.postgres_task_queue import PostgresTaskQueue, _serialize_task_result


class PostgresTaskQueueFinishRetryTests(unittest.TestCase):
    def _queue(self) -> PostgresTaskQueue:
        queue = PostgresTaskQueue.__new__(PostgresTaskQueue)
        queue._stop = threading.Event()
        queue._poll_seconds = 0.01
        return queue

    def test_transient_completion_database_error_is_retried(self) -> None:
        queue = self._queue()
        attempts = 0
        persisted: list[tuple[str, str, object, bool]] = []

        def flaky_finish(task_id: str, lease_token: str, *, result=None, failed=False) -> None:
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise psycopg.OperationalError("temporary connection failure")
            persisted.append((task_id, lease_token, result, failed))

        queue._finish = flaky_finish  # type: ignore[method-assign]

        completed = queue._finish_with_retry(
            "task-1",
            "lease-1",
            result={"ok": True},
        )

        self.assertTrue(completed)
        self.assertEqual(attempts, 2)
        self.assertEqual(persisted, [("task-1", "lease-1", {"ok": True}, False)])

    def test_nonfinite_result_is_not_valid_jsonb(self) -> None:
        for value in (float("nan"), float("inf"), float("-inf")):
            with self.assertRaises(ValueError):
                _serialize_task_result({"nested": [value]})

    def test_permanent_data_error_marks_task_failed_without_retrying_result(self) -> None:
        queue = self._queue()
        attempts = []

        def finish(task_id, lease_token, *, result=None, failed=False):
            attempts.append(failed)
            if not failed:
                raise psycopg.errors.InvalidTextRepresentation("invalid JSONB")

        queue._finish = finish  # type: ignore[method-assign]
        self.assertTrue(queue._finish_with_retry("task", "lease", result={"bad": True}))
        self.assertEqual(attempts, [False, True])

    def test_permanent_schema_error_releases_worker(self) -> None:
        queue = self._queue()
        attempts = []

        def finish(task_id, lease_token, *, result=None, failed=False):
            attempts.append(failed)
            raise psycopg.errors.UndefinedTable("schema missing")

        queue._finish = finish  # type: ignore[method-assign]
        self.assertFalse(queue._finish_with_retry("task", "lease", result={"ok": True}))
        self.assertEqual(attempts, [False])

    def test_shutdown_stops_completion_retry_without_killing_process(self) -> None:
        queue = self._queue()
        attempts = 0

        def unavailable_finish(task_id: str, lease_token: str, *, result=None, failed=False) -> None:
            nonlocal attempts
            attempts += 1
            queue._stop.set()
            raise psycopg.OperationalError("database unavailable")

        queue._finish = unavailable_finish  # type: ignore[method-assign]

        completed = queue._finish_with_retry("task-2", "lease-2", failed=True)

        self.assertFalse(completed)
        self.assertEqual(attempts, 1)
        self.assertTrue(queue._stop.is_set())


if __name__ == "__main__":
    unittest.main()
