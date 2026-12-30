"""Exercise the real API rate limiter against an owned disposable Redis only."""
import argparse
import asyncio
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[2]
LABEL = "codex.predeploy.run"
URL = "redis://:disposable-auth-fixture@127.0.0.1:55440/15"


async def exercise(phase: str, key: str) -> None:
    from fastapi import FastAPI, Request
    import httpx
    from redis.asyncio import Redis
    from redis.backoff import NoBackoff
    from redis.asyncio.retry import Retry
    from redis.exceptions import ConnectionError as RedisConnectionError
    from types import SimpleNamespace
    from app.api.v1.auth import _rate_limit
    from app.core.rate_limit import RateLimiter, RateLimiterUnavailable

    clients = [Redis.from_url(URL, socket_connect_timeout=0.5, socket_timeout=0.5,
                              retry=Retry(NoBackoff(), 0)) for _ in range(2)]
    limiters = [RateLimiter(client) for client in clients]
    try:
        if phase != "outage":
            for attempt in range(40):
                try:
                    await clients[0].ping()
                    break
                except RedisConnectionError:
                    if attempt == 39:
                        raise
                    await asyncio.sleep(0.1)
        if phase == "quota":
            results = await asyncio.gather(*(
                limiters[index % 2].allow(key, limit=3, window_seconds=60, require_shared=True)
                for index in range(16)
            ))
            assert sum(result.allowed for result in results) == 3
            assert 0 < await clients[0].ttl(key) <= 60
        elif phase == "restart":
            # This phase is a separate OS process, with new clients and no
            # in-memory state from the quota phase.
            result = await limiters[0].allow(key, limit=3, window_seconds=60, require_shared=True)
            assert not result.allowed
        else:
            for limiter in limiters:
                try:
                    await limiter.allow(key, limit=3, window_seconds=60, require_shared=True)
                except RateLimiterUnavailable:
                    pass
                else:
                    raise AssertionError("Redis outage silently allowed an authentication attempt")
                assert not limiter._memory

        for limiter in limiters:
            app = FastAPI()
            app.state.settings = SimpleNamespace(environment="production")
            app.state.rate_limiter = limiter

            async def protected(request: Request):
                await _rate_limit(request, key=key, limit=3, window_seconds=60)
                return {"ok": True}

            app.add_api_route("/fixture-auth", protected)
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                         base_url="http://fixture.test") as http:
                response = await http.get("/fixture-auth")
            expected = 503 if phase == "outage" else 429
            assert response.status_code == expected, response.text
            assert "Retry-After" in response.headers
            assert "disposable-auth-fixture" not in response.text
            assert not limiter._memory
        print(f"SHARED_AUTH_REDIS_{phase.upper()}_PASS", flush=True)
    finally:
        for client in clients:
            await client.aclose()


def rehearsal() -> None:
    for directory in (ROOT, ROOT / "solana-launcher", ROOT / "solana-launcher/backend"):
        if any(path.name.startswith(".env") and not re.search(r"\.(example|sample|template)(\.|$)", path.name)
               for path in directory.iterdir()):
            raise RuntimeError("Use a clean fixture checkout without real dotenv files")

    def command(*args: str):
        return subprocess.run(["docker", *args], check=True, capture_output=True, text=True, timeout=60)

    endpoint = os.getenv("PREDEPLOY_DOCKER_ENDPOINT", "")
    if not endpoint:
        context = json.loads(command("context", "inspect").stdout)[0]
        endpoint = context["Endpoints"]["docker"]["Host"]
    if not endpoint.startswith(("unix://", "npipe://")):
        raise RuntimeError("Only the local Docker engine can host this fixture")

    def docker(*args: str):
        return command("--host", endpoint, *args)

    image = json.loads(docker("image", "inspect", "redis:7-alpine").stdout)[0]["Id"]
    run = str(uuid.uuid4())
    name = "codex-auth-redis-" + run[:8]
    network = name + "-net"

    def owned_container():
        result = subprocess.run(["docker", "--host", endpoint, "inspect", name],
                                capture_output=True, text=True, timeout=15)
        if result.returncode:
            return None
        container = json.loads(result.stdout)[0]
        if (container["Config"].get("Labels", {}).get(LABEL) != run
                or container["Name"] != "/" + name
                or any(mount["Type"] == "bind" for mount in container["Mounts"])):
            raise RuntimeError("Fixture ownership mismatch; refusing container mutation")
        ports = container["HostConfig"]["PortBindings"]["6379/tcp"]
        if ports != [{"HostIp": "127.0.0.1", "HostPort": "55440"}]:
            raise RuntimeError("Fixture port is not the expected private loopback port")
        return container

    try:
        docker("network", "create", "--label", f"{LABEL}={run}", network)
        docker("run", "-d", "--name", name, "--label", f"{LABEL}={run}",
               "--network", network, "--read-only", "--tmpfs", "/data:rw,noexec,nosuid,size=16m",
               "--memory", "128m", "--cpus", "1", "--publish", "127.0.0.1:55440:6379",
               image, "redis-server", "--save", "", "--appendonly", "no",
               "--requirepass", "disposable-auth-fixture")
        assert owned_container()["State"]["Running"]
        with tempfile.TemporaryDirectory(prefix="auth-redis-") as home:
            env = {key: value for key, value in os.environ.items()
                   if key.lower() in {"path", "systemroot", "windir", "comspec", "pathext", "systemdrive"}}
            env.update({"HOME": home, "USERPROFILE": home, "APPDATA": home, "LOCALAPPDATA": home,
                        "TMP": home, "TEMP": home, "TMPDIR": home, "PYTHONUTF8": "1",
                        "PYTHONPATH": str(ROOT / "solana-launcher/backend"), "ENVIRONMENT": "test",
                        "SECRET_KEY": "ci-signing-key-abcdefghijklmnopqrstuvwxyz-zyxwvutsrqponm",
                        "DATABASE_URL": "postgresql+asyncpg://fixture:fixture@127.0.0.1:1/unreachable"})
            key = "predeploy-auth:" + run
            for phase in ("quota", "restart", "outage"):
                if phase == "outage":
                    assert owned_container()["State"]["Running"]
                    docker("stop", "--time", "3", name)
                subprocess.run([sys.executable, str(Path(__file__).resolve()), "--phase", phase,
                                "--key", key], cwd=ROOT, env=env, check=True, timeout=45)
        print(f"SHARED_AUTH_REDIS_REHEARSAL_OK image={image}", flush=True)
    finally:
        if owned_container() is not None:
            docker("rm", "-f", "-v", name)
        result = subprocess.run(["docker", "--host", endpoint, "network", "inspect", network],
                                capture_output=True, text=True, timeout=15)
        if result.returncode == 0:
            details = json.loads(result.stdout)[0]
            if details.get("Labels", {}).get(LABEL) != run or details.get("Containers"):
                raise RuntimeError("Fixture network ownership mismatch; refusing removal")
            docker("network", "rm", network)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-disposable", action="store_true")
    parser.add_argument("--phase", choices=("quota", "restart", "outage"))
    parser.add_argument("--key", default="")
    args = parser.parse_args()
    if args.phase:
        if not args.key.startswith("predeploy-auth:"):
            parser.error("Invalid fixture key")
        asyncio.run(exercise(args.phase, args.key))
    elif args.run_disposable:
        rehearsal()
    else:
        parser.error("Pass --run-disposable to create and remove an owned local fixture")
