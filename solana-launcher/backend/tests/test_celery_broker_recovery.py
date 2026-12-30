"""Owned RabbitMQ/Redis/PostgreSQL rehearsal with the actual refresh task."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import secrets
import socket
import subprocess
import sys
import time
import urllib.request
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from app.db.base import Base
from app.models.analytics import Token, Wallet, WalletLink, WalletTrade
from app.models.periodic_run import PeriodicRun
from celery import Celery
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

pytestmark = pytest.mark.skipif(
    os.getenv("RUN_CELERY_RECOVERY_TESTS") != "1",
    reason="Explicit owned Docker rehearsal runs in celery-recovery CI",
)


@pytest.mark.asyncio
async def test_real_broker_worker_crash_duplicate_delivery_and_retry(tmp_path):
    owner = "celery-recovery-" + uuid4().hex[:12]
    containers = []
    workers = []
    worker_logs = []
    results = []
    engine = None
    app = None
    docker = ["docker"]

    def command(args):
        return subprocess.run(docker + args, check=True, text=True, capture_output=True)

    def inspect(name):
        return json.loads(command(["inspect", name]).stdout)[0]

    def owned(name):
        assert name in containers
        assert inspect(name)["Config"]["Labels"].get("codex.recovery.owner") == owner

    def start(kind, image, ports, extra, startup=()):
        name = owner + "-" + kind
        # Pin chosen loopback ports. Docker may choose new host ports on restart
        # for a port-zero mapping, which would test a stale address instead.
        publication = []
        for port in ports:
            with socket.socket() as reservation:
                reservation.bind(("127.0.0.1", 0))
                host_port = reservation.getsockname()[1]
            publication.extend(["-p", f"127.0.0.1:{host_port}:{port}"])
        command(
            [
                "run",
                "-d",
                "--name",
                name,
                "--label",
                "codex.recovery.owner=" + owner,
                *publication,
                *extra,
                image,
                *startup,
            ]
        )
        containers.append(name)
        info = inspect(name)
        return name, {
            p: info["NetworkSettings"]["Ports"][str(p) + "/tcp"][0]["HostPort"] for p in ports
        }

    async def until(predicate, deadline_seconds=60):
        end = time.monotonic() + deadline_seconds
        last_error = "condition false"
        while time.monotonic() < end:
            try:
                result = predicate()
                if result:
                    return result
            except Exception as error:
                last_error = type(error).__name__ + str(getattr(error, "code", ""))
            await asyncio.sleep(0.2)
        pytest.fail("Owned recovery fixture did not reach the expected state (" + last_error + ")")

    async def completed(result, expected):
        # Poll persisted result metadata, without retaining PubSub subscriptions
        # to a result store that the rehearsal deliberately destroys.
        await until(lambda: result.ready(), deadline_seconds=45)
        assert result.successful(), type(result.result).__name__
        assert result.result == expected

    try:
        pg, pgports = start(
            "pg",
            "postgres:16-alpine",
            [5432],
            [
                "--memory",
                "256m",
                "--tmpfs",
                "/var/lib/postgresql/data:rw,size=192m",
                "-e",
                "POSTGRES_PASSWORD=fixture-only",
                "-e",
                "POSTGRES_DB=celery_recovery_test",
            ],
        )
        rabbit, mqports = start(
            "rabbit",
            "rabbitmq:3-management-alpine",
            [5672, 15672],
            [
                "--memory",
                "512m",
                "-e",
                "RABBITMQ_DEFAULT_USER=fixture",
                "-e",
                "RABBITMQ_DEFAULT_PASS=fixture-only",
                "-e",
                "RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS=+S 2:2",
            ],
        )
        _redis, redisports = start(
            "redis",
            "redis:7-alpine",
            [6379],
            ["--memory", "64m"],
            ["redis-server", "--save", "", "--appendonly", "no"],
        )
        await until(lambda: command(["exec", pg, "pg_isready", "-U", "postgres"]).returncode == 0)
        management = "http://127.0.0.1:" + mqports[15672]

        def api(path):
            request = urllib.request.Request(management + path)
            auth = base64.b64encode(b"fixture:fixture-only").decode()
            request.add_header("Authorization", "Basic " + auth)
            with urllib.request.urlopen(request, timeout=2) as response:
                return json.load(response)

        await until(lambda: api("/api/overview"))
        url = (
            "postgresql+asyncpg://postgres:fixture-only@127.0.0.1:"
            + pgports[5432]
            + "/celery_recovery_test"
        )
        engine = create_async_engine(url)
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        now = datetime.now(UTC)
        async with factory() as session:
            wallets = [Wallet(wallet_address="recovery-a"), Wallet(wallet_address="recovery-b")]
            token = Token(mint_address="recovery-token")
            session.add_all([*wallets, token])
            await session.flush()
            session.add_all(
                [WalletTrade(wallet_id=w.id, token_id=token.id, buy_timestamp=now) for w in wallets]
            )
            await session.commit()
        broker = "amqp://fixture:fixture-only@127.0.0.1:" + mqports[5672] + "//"
        backend = "redis://127.0.0.1:" + redisports[6379] + "/1"
        app = Celery("recovery-producer", broker=broker, backend=backend)
        app.conf.update(
            task_serializer="json",
            accept_content=["json"],
            redis_socket_timeout=2,
            redis_socket_connect_timeout=2,
        )
        env = {
            k: v
            for k, v in os.environ.items()
            if k.upper()
            in {
                "PATH",
                "SYSTEMROOT",
                "WINDIR",
                "TEMP",
                "TMP",
                "USERPROFILE",
                "APPDATA",
                "LOCALAPPDATA",
                "PATHEXT",
                "COMSPEC",
            }
        }
        env.update(
            ENVIRONMENT="test",
            DATABASE_URL=url,
            SECRET_KEY=secrets.token_urlsafe(48),
            CELERY_BROKER_URL=broker,
            CELERY_RESULT_BACKEND=backend,
            REDIS_URL="redis://127.0.0.1:" + redisports[6379] + "/0",
        )

        # Each task in the same worker process creates its own event loop.
        # Exercise the real Redis transport on warm reads and after failure.
        cache_script = """
import asyncio
from app.services.cache import cache_scope, cache_json, read_json_cache, delete_cache

async def write():
    async with cache_scope():
        await cache_json("cache-fixture", {"count": 1}, 60)
        assert await read_json_cache("cache-fixture") == {"count": 1}
        raise ValueError("fixture rollback")

try:
    asyncio.run(write())
except ValueError as error:
    assert str(error) == "fixture rollback"
assert asyncio.run(read_json_cache("cache-fixture")) == {"count": 1}
asyncio.run(delete_cache("cache-fixture"))
assert asyncio.run(read_json_cache("cache-fixture")) is None
"""

        def check_cache():
            return subprocess.run(
                [sys.executable, "-c", cache_script],
                cwd=Path(__file__).resolve().parents[1],
                env=env,
                capture_output=True,
                timeout=25,
            )

        cache_result = await asyncio.to_thread(check_cache)
        assert cache_result.returncode == 0, "Worker Redis cache failed across event loops"

        def worker():
            path = tmp_path / f"worker-{len(workers)}.log"
            worker_logs.append(path)
            output = path.open("wb")
            process = subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "celery",
                    "-A",
                    "app.tasks.celery_app:celery_app",
                    "worker",
                    "--pool=solo",
                    "--concurrency=1",
                    "--loglevel=WARNING",
                    "--without-gossip",
                    "--without-mingle",
                ],
                cwd=Path(__file__).resolve().parents[1],
                env=env,
                stdout=output,
                stderr=subprocess.STDOUT,
            )
            output.close()
            workers.append(process)
            return process

        def queue():
            return api("/api/queues/%2F/celery")

        task = "app.tasks.etl.refresh_links"
        stable_key = "recovery-refresh-" + uuid4().hex
        first = app.send_task(task, task_id=stable_key, delivery_mode=2)
        results.append(first)
        await until(lambda: queue().get("messages_ready") == 1)
        assert queue()["durable"] is True
        owned(rabbit)
        command(["restart", rabbit])
        await until(lambda: queue().get("messages_ready") == 1)
        running = worker()
        await until(lambda: queue().get("consumers", 0) > 0)

        def health_probe():
            return subprocess.run(
                [sys.executable, "-m", "app.cli.celery_worker_health"],
                cwd=Path(__file__).resolve().parents[1],
                env=env,
                capture_output=True,
                timeout=15,
            )

        probe = await asyncio.to_thread(health_probe)
        assert probe.returncode == 0
        await completed(first, 1)
        # Duplicate broker delivery with the same stable correlation ID.
        results.append(app.send_task(task, task_id=stable_key, delivery_mode=2))
        await until(lambda: queue().get("messages") == 0)

        # Kill a worker while the actual projection waits for transaction ownership.
        async with factory() as gate:
            await gate.execute(text("SELECT pg_advisory_xact_lock(21804, 1)"))
            crash = app.send_task(task, delivery_mode=2)
            results.append(crash)
            await until(lambda: queue().get("messages_unacknowledged") == 1)
            running.kill()
            running.wait(timeout=10)
            await until(lambda: queue().get("messages_ready") == 1)
            running = worker()
            await until(lambda: queue().get("messages_unacknowledged") == 1)
            await gate.commit()
        await completed(crash, 0)

        # A terminated task DB connection must retry, then complete after recovery.
        async with factory() as gate:
            await gate.execute(text("SELECT pg_advisory_xact_lock(21804, 1)"))
            retry = app.send_task(task, delivery_mode=2)
            results.append(retry)
            await until(lambda: queue().get("messages_unacknowledged") == 1)
            pid = None
            for _ in range(100):
                pid = await gate.scalar(
                    text(
                        "SELECT pid FROM pg_locks WHERE locktype='advisory' AND classid=21804 "
                        "AND objid=1 AND NOT granted LIMIT 1"
                    )
                )
                if pid:
                    break
                await asyncio.sleep(0.05)
            assert pid is not None
            await gate.execute(text("SELECT pg_terminate_backend(:pid)"), {"pid": pid})
            await until(lambda: retry.state == "RETRY")
            await gate.commit()
        await completed(retry, 0)
        # Result DB 1 is disposable metadata for this PostgreSQL projection.
        # A lost result must not be interpreted as a missing business effect.
        owned(_redis)
        running.kill()
        running.wait(timeout=10)
        command(["restart", _redis])
        app.close()
        app = Celery("recovered-producer", broker=broker, backend=backend)
        app.conf.update(redis_socket_timeout=2, redis_socket_connect_timeout=2)
        running = worker()
        rebuilt = app.AsyncResult(stable_key)
        results.append(rebuilt)
        await until(lambda: rebuilt.state == "PENDING")
        restored_result = app.send_task(task, delivery_mode=2)
        results.append(restored_result)
        await completed(restored_result, 0)
        async with factory() as session:
            link = (await session.scalars(select(WalletLink))).one()
            assert link.shared_tokens_count == 1
            assert link.similarity_score == 1
        assert running.poll() is None
        # Two actual Beat processes share one PostgreSQL-fenced publisher.
        # Use the real application/scheduler with only the local projection in
        # the fixture schedule, preventing any external provider request.
        fixture_module = tmp_path / "periodic_fixture.py"
        fixture_module.write_text(
            "from app.tasks.celery_app import celery_app\n"
            "celery_app.conf.beat_schedule = {'fixture-links': "
            "{'task': 'app.tasks.etl.refresh_links', 'schedule': 86400}}\n"
            "celery_app.conf.periodic_redelivery_seconds = 5\n",
            encoding="utf-8",
        )
        beat_env = {**env, "PYTHONPATH": str(tmp_path) + os.pathsep + str(Path.cwd())}

        def beat():
            path = tmp_path / f"beat-{len(workers)}.log"
            worker_logs.append(path)
            with path.open("wb") as output:
                process = subprocess.Popen(
                    [
                        sys.executable,
                        "-m",
                        "celery",
                        "-A",
                        "periodic_fixture:celery_app",
                        "beat",
                        "--loglevel=INFO",
                    ],
                    cwd=Path(__file__).resolve().parents[1],
                    env=beat_env,
                    stdout=output,
                    stderr=subprocess.STDOUT,
                )
            workers.append(process)
            return process

        async def done():
            async with factory() as session:
                return (await session.scalars(select(PeriodicRun))).all()

        beats = [beat(), beat()]
        deadline = time.monotonic() + 40
        while time.monotonic() < deadline:
            ledger = await done()
            if ledger and all(row.status == "done" for row in ledger):
                break
            await asyncio.sleep(0.2)
        else:
            pytest.fail("Actual Beat did not complete the authoritative projection run")
        assert len(ledger) == 1
        key = ledger[0].key
        assert ledger[0].dispatches == 1
        duplicate = app.send_task(
            "app.tasks.periodic.execute", args=[key], task_id=key, ignore_result=True
        )
        results.append(duplicate)
        await until(lambda: queue().get("messages") == 0)
        for process in [*beats, running]:
            process.kill()
            process.wait(timeout=10)
        # The completed key survives Beat replacement and Redis loss. Seed a
        # pending run from a missed UTC slot, then deliberately destroy ONLY this
        # owned fixture queue to exercise recovery beyond ordinary restart.
        async with factory() as session:
            from datetime import timedelta

            from app.services.periodic_work import run_key

            slot = ledger[0].scheduled_for - timedelta(days=1)
            next_key = run_key(task, slot)
            session.add(PeriodicRun(key=next_key, task_name=task, scheduled_for=slot))
            await session.commit()
        publisher = beat()
        await until(lambda: queue().get("messages_ready", 0) >= 1)
        # Broker management may expose a ready message before the publisher
        # commits. This scenario specifically destroys a confirmed delivery.
        deadline = time.monotonic() + 25
        while time.monotonic() < deadline:
            snapshot = next(row for row in await done() if row.key == next_key)
            if snapshot.dispatches >= 1:
                break
            await asyncio.sleep(0.2)
        else:
            pytest.fail("Fixture broker did not confirm the queued work before queue loss")
        assert snapshot.status == "pending"
        publisher.kill()
        publisher.wait(timeout=10)
        owned(rabbit)
        request = urllib.request.Request(management + "/api/queues/%2F/celery", method="DELETE")
        request.add_header(
            "Authorization", "Basic " + base64.b64encode(b"fixture:fixture-only").decode()
        )

        def destroy_fixture_queue():
            with urllib.request.urlopen(request, timeout=5) as response:
                assert response.status == 204

        await asyncio.to_thread(destroy_fixture_queue)
        replacement = beat()
        running = worker()
        deadline = time.monotonic() + 40
        while time.monotonic() < deadline:
            ledger = await done()
            if len(ledger) == 2 and all(row.status == "done" for row in ledger):
                break
            await asyncio.sleep(0.2)
        else:
            pytest.fail("Outbox did not reconstruct lost fixture queue work")
        recovered = next(row for row in ledger if row.key == next_key)
        assert recovered.dispatches > snapshot.dispatches >= 1
        assert replacement.poll() is None and running.poll() is None
        async with factory() as session:
            link = (await session.scalars(select(WalletLink))).one()
            assert link.shared_tokens_count == 1 and link.similarity_score == 1
    finally:
        # AsyncResult finalizers unsubscribe. Detach while tearing down this
        # deliberately discarded fixture so GC never reconnects after removal.
        for result in results:
            result.backend = None
        for process in workers:
            if process.poll() is None:
                process.kill()
            process.wait(timeout=10)
        for path in worker_logs:
            import re

            diagnostics = path.read_text(errors="replace").splitlines()
            print(
                "Worker diagnostics",
                [
                    re.sub(r"://[^/@\\s]+:[^/@\\s]+@", "://[redacted]@", line)
                    for line in diagnostics[-18:]
                ],
            )
        if app:
            app.backend.result_consumer.stop()
            app.backend.client.close()
            app.close()
        if engine:
            await engine.dispose()
        for name in reversed(containers):
            owned(name)
            info = inspect(name)
            print(
                name.rsplit("-", 1)[-1],
                {k: info["State"].get(k) for k in ("Status", "OOMKilled", "ExitCode")},
            )
            command(["rm", "-f", "-v", name])
