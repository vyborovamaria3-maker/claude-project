"""Production-mode localhost TLS rehearsal. Never use the operator's settings or stores."""

import ipaddress
import os
import secrets
import socket
import ssl
import subprocess
import sys
import time
from contextlib import ExitStack
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

ROOT = Path(__file__).resolve().parents[1]
HOST = "127.0.0.1"


def port():
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        return sock.getsockname()[1]


def tls_files(folder):
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "localhost")])
    now = datetime.now(UTC)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .serial_number(x509.random_serial_number())
        .public_key(key.public_key())
        .not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(hours=1))
        .add_extension(
            x509.SubjectAlternativeName(
                [x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address(HOST))]
            ),
            critical=False,
        )
        .sign(key, hashes.SHA256())
    )
    crt, pem = folder / "test.crt", folder / "test.key"
    crt.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    pem.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    return crt, pem


def wait_for(check):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        try:
            if check():
                return
        except httpx.ConnectError:
            pass
        time.sleep(0.25)
    pytest.fail("Fixture did not become ready")


@pytest.mark.skipif(os.getenv("RUN_READY_STACK_TESTS") != "1", reason="Dedicated Docker CI")
def test_tls_readiness_tracks_database_and_redis(tmp_path):
    assert not (ROOT / ".env").exists(), "Run in a checkout without a backend .env"
    owner = secrets.token_hex(16)
    password = secrets.token_hex(32)

    def docker(*args, check=True):
        return subprocess.run(
            ["docker", *args],
            env={**os.environ, "POSTGRES_PASSWORD": password},
            text=True,
            capture_output=True,
            check=check,
            timeout=120,
        )

    def change(cid, *args):
        label = docker("inspect", "-f", '{{ index .Config.Labels "codex.ready.owner" }}', cid)
        assert label.stdout.strip() == owner
        docker(*args, cid)

    with ExitStack() as cleanup:

        def start(image, target, memory, *args):
            bound = port()
            cid = docker(
                "run",
                "-d",
                "--label",
                "codex.ready.owner=" + owner,
                "--memory",
                memory,
                "-p",
                f"{HOST}:{bound}:{target}",
                *args,
                image,
            ).stdout.strip()
            cleanup.callback(change, cid, "rm", "-fv")
            return cid, bound

        pg, pg_port = start(
            "postgres:16-alpine",
            5432,
            "256m",
            "-e",
            "POSTGRES_PASSWORD",
            "-e",
            "POSTGRES_DB=readiness_test",
        )
        redis, redis_port = start("redis:7-alpine", 6379, "64m")
        wait_for(
            lambda: (
                docker(
                    "exec",
                    pg,
                    "pg_isready",
                    "-h",
                    HOST,
                    "-U",
                    "postgres",
                    "-d",
                    "readiness_test",
                    check=False,
                ).returncode
                == 0
            )
        )
        keep = "PATH SYSTEMROOT TEMP TMP WINDIR USERPROFILE APPDATA LOCALAPPDATA PATHEXT COMSPEC"
        env = {k: os.environ[k] for k in keep.split() if k in os.environ}
        for key in (
            "ADMIN_PASSWORD",
            "ADMIN_SESSION_SECRET",
            "SECRET_KEY",
            "BACKEND_API_KEY",
            "SUBSCRIPTION_INTERNAL_KEY",
            "SUBSCRIPTION_ADMIN_KEY",
            "SUBSCRIPTION_PASSWORD_ENCRYPTION_KEY",
        ):
            env[key] = secrets.token_urlsafe(40)
        env.update(
            ENVIRONMENT="production",
            DEBUG="false",
            DATABASE_URL=f"postgresql+asyncpg://postgres:{password}@{HOST}:{pg_port}/readiness_test",
            REDIS_URL=f"redis://{HOST}:{redis_port}/0",
            TG_AUTOSTART="false",
            TG_PUBLIC_WEB_ENABLED="false",
            TG_PUBLIC_WEB_REFRESH_ENABLED="false",
            TG_DATASET_IMPORT_ENABLED="false",
            TG_DATASET_SYNC_ENABLED="false",
        )
        for command, revision in (
            ("upgrade", "heads"),
            ("downgrade", "0029_tg_dataset_ckpt"),
            ("upgrade", "heads"),
        ):
            subprocess.run(
                [sys.executable, "-m", "alembic", command, revision],
                cwd=ROOT,
                env=env,
                check=True,
                capture_output=True,
                timeout=90,
            )

        crt, pem = tls_files(tmp_path)
        api_port = port()
        server = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "app.main:app",
                "--host",
                HOST,
                "--port",
                str(api_port),
                "--ssl-certfile",
                str(crt),
                "--ssl-keyfile",
                str(pem),
            ],
            cwd=ROOT,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        cleanup.callback(server.wait, timeout=15)
        cleanup.callback(server.terminate)
        client = cleanup.enter_context(
            httpx.Client(
                base_url=f"https://{HOST}:{api_port}",
                verify=ssl.create_default_context(cafile=crt),
                trust_env=False,
                timeout=8,
            )
        )

        def ready():
            assert server.poll() is None, "API exited"
            return client.get("/ready").status_code == 200

        wait_for(ready)
        for dependency in (pg, redis):
            change(dependency, "stop", "-t", "5")
            response = client.get("/ready")
            assert response.status_code == 503
            assert response.json() == {"detail": "not ready"}
            assert client.get("/health").status_code == 200
            change(dependency, "start")
            wait_for(ready)
