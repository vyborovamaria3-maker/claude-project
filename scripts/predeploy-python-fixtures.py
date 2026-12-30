"""Prepare only the Python Intelligence database in the owned PG fixture.

Invoke through predeploy.mjs, which verifies the running Docker container before
passing these URLs. Direct use also rejects all non-fixture database identities.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from intelligence.storage.postgres_schema import initialize_postgres_schema


def prepare() -> None:
    writer = os.environ.get("POTAPOFF_TEST_POSTGRES_DSN", "")
    reader = os.environ.get("POTAPOFF_TEST_POSTGRES_READONLY_DSN", "")
    for value, user, password in (
        (writer, "predeploy_admin", "disposable-predeploy-fixture"),
        (reader, "predeploy_intelligence_reader", "disposable-predeploy-reader"),
    ):
        url = urlsplit(value)
        if (url.scheme != "postgresql" or url.hostname != "127.0.0.1"
                or url.port != 55433 or url.path != "/python_predeploy"
                or url.username != user or url.password != password
                or url.query or url.fragment):
            raise RuntimeError("Python fixture preparation requires its exact disposable URLs")
    initialize_postgres_schema(writer)
    with psycopg.connect(writer, autocommit=True) as connection:
        if not connection.execute(
            "SELECT 1 FROM pg_roles WHERE rolname='predeploy_intelligence_reader'"
        ).fetchone():
            connection.execute(
                "CREATE ROLE predeploy_intelligence_reader LOGIN "
                "PASSWORD 'disposable-predeploy-reader'"
            )
        connection.execute(
            "ALTER ROLE predeploy_intelligence_reader NOSUPERUSER NOCREATEDB "
            "NOCREATEROLE NOREPLICATION NOINHERIT NOBYPASSRLS"
        )
        connection.execute("GRANT CONNECT ON DATABASE python_predeploy TO predeploy_intelligence_reader")
        connection.execute("GRANT USAGE ON SCHEMA public TO predeploy_intelligence_reader")
        connection.execute(
            "GRANT SELECT ON intelligence_documents, intelligence_jobs TO predeploy_intelligence_reader"
        )
    print("PYTHON_INTELLIGENCE_FIXTURE_PREPARED")


if __name__ == "__main__":
    prepare()
