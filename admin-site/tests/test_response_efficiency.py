from __future__ import annotations

import contextlib
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from app.config import DataSourceConfig
from app.database import DataSource, SourceRegistry
from app.services import global_search, relation_graph


class ResponseEfficiencyTest(unittest.TestCase):
    def test_postgres_estimates_use_one_catalog_query(self):
        source = DataSource(DataSourceConfig(
            id="test", label="Test", kind="postgres", dsn="postgresql://localhost/test",
        ))
        connection = MagicMock()
        connection.execute.return_value.fetchall.return_value = [
            {"relname": "Tokens", "count": 42},
            {"relname": "tokens", "count": 3},
        ]

        @contextlib.contextmanager
        def connect():
            yield connection

        with patch.object(source, "tables", return_value=["Tokens", "tokens", "empty"]), patch.object(source, "connect", connect):
            self.assertEqual(source.estimate_counts(["Tokens", "tokens", "empty"]), [
                {"name": "Tokens", "rows": 42},
                {"name": "tokens", "rows": 3},
                {"name": "empty", "rows": 0},
            ])
        connection.execute.assert_called_once()
        self.assertIn("pg_stat_user_tables", connection.execute.call_args.args[0])

    def test_cross_table_search_skips_counts_but_pagination_keeps_exact_total(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "product.db"
            with contextlib.closing(sqlite3.connect(path)) as db:
                db.execute("CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT, password TEXT)")
                db.executemany("INSERT INTO items VALUES (?, ?, ?)", [
                    (1, "token-one", "secret"), (2, "token-two", "secret"), (3, "other", "secret"),
                ])
                db.commit()

            registry = SourceRegistry([DataSourceConfig(
                id="test", label="Test", kind="sqlite", dsn=str(path),
            )])
            source = registry.get("test")
            original_connect = source.connect
            statements = []

            @contextlib.contextmanager
            def traced_connect():
                with original_connect() as db:
                    db.set_trace_callback(statements.append)
                    yield db

            try:
                with patch.object(source, "connect", traced_connect):
                    result = global_search(registry, "token", limit_per_table=1)
                    self.assertEqual(len(result["results"]), 1)
                    self.assertEqual(result["results"][0]["row"]["password"], "••••••")
                    self.assertFalse(any("COUNT(*)" in sql.upper() for sql in statements))
                    statements.clear()
                    graph = relation_graph(registry, "token")
                    self.assertEqual(len(graph["edges"]), 4)
                    self.assertFalse(any("COUNT(*)" in sql.upper() for sql in statements))
                    page = source.rows("items", search="token", page_size=1)
                    self.assertEqual(page["total"], 2)
                    self.assertEqual(len(page["rows"]), 1)
                    self.assertTrue(any("COUNT(*)" in sql.upper() for sql in statements))
            finally:
                registry.close()


if __name__ == "__main__":
    unittest.main()
