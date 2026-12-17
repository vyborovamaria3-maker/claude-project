from __future__ import annotations

import unittest
from datetime import datetime, timezone
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

from intelligence.core.hashing import build_document_hash
from intelligence.core.models import IntelligenceDocument
from intelligence.errors.exceptions import StorageError
from intelligence.storage.postgres_store import PostgresDocumentStore


NOW = datetime(2026, 8, 10, 5, 0, tzinfo=timezone.utc)


def document(document_id: str = "doc-1") -> IntelligenceDocument:
    value = IntelligenceDocument(
        id=document_id,
        source="web",
        content="evidence",
        collected_at=NOW,
        url="https://example.com",
        author="example.com",
        provider="jina-reader",
        entities=["webpage", "example.com"],
        metrics={"characters": 8},
    )
    value.raw_hash = build_document_hash(value)
    return value


VALID_HASH = document().raw_hash


def row(document_id: str = "doc-1", raw_hash: str | None = VALID_HASH) -> dict[str, Any]:
    return {
        "id": document_id,
        "source": "web",
        "content": "evidence",
        "collected_at": NOW,
        "url": "https://example.com",
        "author": "example.com",
        "provider": "jina-reader",
        "published_at": None,
        "entities_json": ["webpage", "example.com"],
        "metrics_json": {"characters": 8},
        "raw_hash": raw_hash,
    }


class FakeResult:
    def __init__(self, *, one: Any = None, many: list[Any] | None = None) -> None:
        self.one = one
        self.many = many or []

    def fetchone(self) -> Any:
        return self.one

    def fetchall(self) -> list[Any]:
        return list(self.many)


class FakeConnection:
    def __init__(self, results: list[FakeResult]) -> None:
        self.results = list(results)
        self.calls: list[tuple[str, Any]] = []
        self.exited_with: Any = None

    def __enter__(self) -> "FakeConnection":
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.exited_with = exc_type

    def execute(self, query: str, params: Any = None) -> FakeResult:
        self.calls.append((query, params))
        if not self.results:
            raise AssertionError("unexpected SQL execution")
        return self.results.pop(0)


class ConnectFactory:
    def __init__(self, connections: list[FakeConnection]) -> None:
        self.connections = list(connections)
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def __call__(self, dsn: str, **kwargs: Any) -> FakeConnection:
        self.calls.append((dsn, kwargs))
        if not self.connections:
            raise AssertionError("unexpected connection")
        return self.connections.pop(0)


class FakePool:
    def __init__(self, connection: FakeConnection, *args: Any, **kwargs: Any) -> None:
        self.connection_value = connection
        self.args = args
        self.kwargs = kwargs
        self.close_calls = 0
        self.open_wait: bool | None = None

    def connection(self) -> FakeConnection:
        return self.connection_value

    def open(self, *, wait: bool = False) -> None:
        self.open_wait = wait

    def close(self) -> None:
        self.close_calls += 1


class PostgresDocumentStoreTests(unittest.TestCase):
    def test_save_inserts_native_jsonb_and_returns_document(self) -> None:
        connection = FakeConnection([FakeResult(one=row())])
        factory = ConnectFactory([connection])
        store = PostgresDocumentStore("postgresql://db/intelligence", connect_factory=factory)

        saved = store.save(document())

        self.assertEqual(saved.id, "doc-1")
        self.assertEqual(saved.entities, ["webpage", "example.com"])
        self.assertEqual(len(connection.calls), 1)
        query, params = connection.calls[0]
        self.assertIn("ON CONFLICT (raw_hash) DO NOTHING", query)
        self.assertIsInstance(params[8], Jsonb)
        self.assertIsInstance(params[9], Jsonb)
        self.assertIn("row_factory", factory.calls[0][1])
        self.assertEqual(factory.calls[0][1]["connect_timeout"], 5)

    def test_save_duplicate_hash_returns_existing_document(self) -> None:
        connection = FakeConnection(
            [
                FakeResult(one=None),
                FakeResult(one=row("existing")),
            ]
        )
        store = PostgresDocumentStore(
            "postgresql://db/intelligence",
            connect_factory=ConnectFactory([connection]),
        )

        saved = store.save(document("incoming"))

        self.assertEqual(saved.id, "existing")
        self.assertEqual(len(connection.calls), 2)
        self.assertIn("WHERE raw_hash = %s", connection.calls[1][0])

    def test_get_list_and_list_recent_map_rows(self) -> None:
        get_connection = FakeConnection([FakeResult(one=row())])
        list_connection = FakeConnection([FakeResult(many=[row("a"), row("b")])])
        recent_connection = FakeConnection([FakeResult(many=[row("b")])])
        factory = ConnectFactory([get_connection, list_connection, recent_connection])
        store = PostgresDocumentStore("postgresql://db/intelligence", connect_factory=factory)

        self.assertEqual(store.get("doc-1").id, "doc-1")
        self.assertEqual([item.id for item in store.list_all()], ["a", "b"])
        self.assertEqual([item.id for item in store.list_recent(1)], ["b"])
        self.assertEqual(recent_connection.calls[0][1], (1,))

    def test_list_recent_rejects_bool_zero_and_negative_limits(self) -> None:
        store = PostgresDocumentStore(
            "postgresql://db/intelligence",
            connect_factory=ConnectFactory([]),
        )
        for value in (True, 0, -1):
            with self.subTest(value=value), self.assertRaises(ValueError):
                store.list_recent(value)

    def test_malformed_json_shapes_are_rejected(self) -> None:
        bad = row()
        bad["entities_json"] = {"not": "a-list"}
        connection = FakeConnection([FakeResult(one=bad)])
        store = PostgresDocumentStore(
            "postgresql://db/intelligence",
            connect_factory=ConnectFactory([connection]),
        )
        with self.assertRaises(StorageError):
            store.get("doc-1")

    def test_connection_error_does_not_expose_dsn_or_driver_message(self) -> None:
        class FailingFactory:
            def __call__(self, dsn: str, **kwargs: Any) -> Any:
                raise psycopg.OperationalError("password=super-secret host=internal-db")

        store = PostgresDocumentStore(
            "postgresql://user:dsn-secret@internal-db/intelligence",
            connect_factory=FailingFactory(),
        )
        with self.assertRaises(StorageError) as captured:
            store.get("doc-1")
        message = str(captured.exception)
        self.assertNotIn("super-secret", message)
        self.assertNotIn("dsn-secret", message)
        self.assertNotIn("internal-db", message)

    def test_default_store_uses_bounded_lazy_pool_and_closes_it(self) -> None:
        connection = FakeConnection([FakeResult(one=row())])
        created: list[FakePool] = []

        def pool_factory(*args: Any, **kwargs: Any) -> FakePool:
            pool = FakePool(connection, *args, **kwargs)
            created.append(pool)
            return pool

        store = PostgresDocumentStore("postgresql://db/intelligence", pool_factory=pool_factory)
        self.assertEqual(store.get("doc-1").id, "doc-1")
        self.assertEqual(len(created), 1)
        self.assertEqual(created[0].args, ("postgresql://db/intelligence",))
        self.assertEqual(created[0].kwargs["min_size"], 1)
        self.assertEqual(created[0].kwargs["max_size"], 8)
        self.assertEqual(created[0].kwargs["max_waiting"], 32)
        self.assertFalse(created[0].kwargs["open"])
        self.assertFalse(created[0].open_wait)
        store.close()
        store.close()
        self.assertEqual(created[0].close_calls, 1)
        with self.assertRaises(StorageError):
            store.get("doc-1")

    def test_pool_configuration_rejects_unsafe_sizes(self) -> None:
        for kwargs in ({"pool_min_size": 9, "pool_max_size": 8}, {"pool_max_size": 0}, {"pool_max_size": 65}, {"pool_timeout": 0}, {"pool_timeout": float("inf")}):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                PostgresDocumentStore("postgresql://db/intelligence", **kwargs)

    def test_pool_is_closed_if_startup_fails(self) -> None:
        class FailingPool(FakePool):
            def open(self, *, wait: bool = False) -> None:
                raise RuntimeError("pool start failed")

        created: list[FailingPool] = []

        def pool_factory(*args: Any, **kwargs: Any) -> FailingPool:
            pool = FailingPool(FakeConnection([]), *args, **kwargs)
            created.append(pool)
            return pool

        with self.assertRaises(StorageError):
            PostgresDocumentStore("postgresql://db/intelligence", pool_factory=pool_factory)
        self.assertEqual(created[0].close_calls, 1)


    def test_pool_checkout_timeout_is_wrapped_without_exposing_connection_details(self) -> None:
        from psycopg_pool import PoolTimeout

        class TimeoutPool:
            def __init__(self, *args: Any, **kwargs: Any) -> None:
                pass

            def open(self, *, wait: bool = True) -> None:
                self.open_wait = wait

            def connection(self) -> Any:
                raise PoolTimeout("pool timeout password=do-not-leak")

            def close(self) -> None:
                pass

        store = PostgresDocumentStore(
            "postgresql://user:dsn-secret@internal-db/intelligence",
            pool_factory=TimeoutPool,
        )
        with self.assertRaises(StorageError) as captured:
            store.get("doc-1")
        self.assertNotIn("do-not-leak", str(captured.exception))
        self.assertNotIn("dsn-secret", str(captured.exception))

    def test_empty_dsn_is_rejected(self) -> None:
        with self.assertRaises(ValueError):
            PostgresDocumentStore("  ")


if __name__ == "__main__":
    unittest.main()
