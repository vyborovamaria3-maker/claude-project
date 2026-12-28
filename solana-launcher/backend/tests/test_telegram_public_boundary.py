import asyncio
import datetime
import importlib.util
import os
import pathlib
import secrets
import types
import unittest
from unittest.mock import patch

from app.services import telegram_public_bridge as v
from app.services import telegram_spool_protocol as sp

_spec = importlib.util.spec_from_file_location(
    "public_host_fixture",
    pathlib.Path(__file__).resolve().parents[2] / "scripts/telegram-public-host.py",
)
b = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(b)


def synthetic_mint(byte):
    n = int.from_bytes(bytes([byte]) * 32, "big")
    out = ""
    while n:
        n, rem = divmod(n, 58)
        out = b.BASE[rem] + out
    return out


M = synthetic_mint(7)
N = synthetic_mint(9)


def report(m=M):
    return {
        "status": "checked_configured_subset",
        "mint": m,
        "scope": "configured_public_broadcasts_only",
        "checked_at": "2001-01-02T00:00:00+00:00",
        "full_telegram_coverage": False,
        "verified_session": True,
        "from_cache": False,
        "sources": [
            {
                "channel": "@publictest",
                "status": "checked_bounded",
                "checked": 1,
                "matching": 1,
                "source_channel_id": 42,
            }
        ],
        "rows": [
            {
                "platform": "telegram",
                "source_url": "https://t.me/publictest/1",
                "occurred_at": "2001-01-01T00:00:00+00:00",
                "evidence_kind": "exact_public_text",
                "source_channel_id": 42,
            }
        ],
    }


class Limits(unittest.TestCase):
    def test_no_auto_collection(self):
        calls = []
        limiter = b.Limit(lambda m: calls.append(m))
        self.assertFalse(limiter.status()["live_coverage_claim"])
        self.assertIsNone(limiter.status()["last_public_check"])
        self.assertEqual(calls, [])

    def test_invalid_mint_no_call(self):
        calls = []
        limiter = b.Limit(lambda m: calls.append(m))
        self.assertEqual(limiter.get("http://evil.test")[0], 400)
        self.assertEqual(calls, [])

    def test_cache_global_cooldown(self):
        tick = [100.0]
        calls = []

        def read(m):
            calls.append(m)
            return report(m)

        limiter = b.Limit(read, lambda: tick[0])
        self.assertEqual(limiter.get(M)[0], 200)
        self.assertTrue(limiter.get(M)[1]["from_cache"])
        self.assertEqual(limiter.get(N)[0], 429)
        self.assertEqual(calls, [M])
        tick[0] += 61
        self.assertEqual(limiter.get(N)[0], 200)
        self.assertTrue(limiter.status()["last_public_check"]["verified_session"])
        tick[0] += 61
        self.assertFalse(limiter.get(M)[1]["from_cache"])
        self.assertEqual(calls, [M, N, M])

    def test_one_active(self):
        limiter = b.Limit(lambda m: report(m))
        limiter.active = True
        self.assertEqual(limiter.get(M)[0], 429)

    def test_floodwait_extended(self):
        t = [50.0]
        limiter = b.Limit(
            lambda m: {**report(m), "status": "partial", "retry_after_seconds": 300}, lambda: t[0]
        )
        limiter.get(M)
        t[0] += 61
        self.assertGreater(limiter.get(N)[1]["retry_after_seconds"], 230)

    def test_exception_fails_closed(self):
        def fail(m):
            raise RuntimeError("secret-not-returned")

        limiter = b.Limit(fail)
        self.assertEqual(limiter.get(M), (503, {"error": "source_unavailable"}))
        self.assertFalse(limiter.active)

    def test_capacity(self):
        self.assertEqual(b.MAX_CHANNELS, 4)
        self.assertEqual(b.RESULTS_PER_CHANNEL, 5)
        self.assertEqual(b.MAX_MINTS_CACHED, 64)


class Boundary(unittest.TestCase):
    def test_valid(self):
        q = report()
        q["rows"][0]["text"] = "must not return"
        d = v.verify_report(q, M)
        self.assertEqual(len(d["rows"]), 1)
        self.assertFalse(d["archive_saved"])
        self.assertNotIn("text", d["rows"][0])
        self.assertNotIn("must not return", str(d))
        self.assertFalse(d["full_telegram_coverage"])

    def test_public_link_needs_string(self):
        for invalid in (None, 42):
            with self.subTest(invalid=invalid):
                payload = report()
                payload["rows"][0]["source_url"] = invalid
                with self.assertRaisesRegex(ValueError, "bad_public_link"):
                    v.verify_report(payload, M)

    def test_no_global_zero(self):
        q = report()
        q["rows"] = []
        q["sources"][0]["matching"] = 0
        q["sources"][0]["checked"] = 0
        d = v.verify_report(q, M)
        self.assertEqual(d["rows"], [])
        self.assertFalse(d["full_telegram_coverage"])

    def test_wrong_mint(self):
        with self.assertRaises(ValueError):
            v.verify_report(report(), N)

    def test_source_scope(self):
        for url in (
            "https://t.me/c/99/1",
            "https://evil.test/publictest/1",
            "https://t.me/privateperson/1",
            "https://t.me/publictest/1?x=y",
        ):
            q = report()
            q["rows"][0]["source_url"] = url
            with self.assertRaises(ValueError):
                v.verify_report(q, M)

    def test_exact_source_id(self):
        q = report()
        q["rows"][0]["source_channel_id"] = 43
        with self.assertRaises(ValueError):
            v.verify_report(q, M)

    def test_source_cap(self):
        q = report()
        q["sources"][0]["checked"] = 6
        with self.assertRaises(ValueError):
            v.verify_report(q, M)

    def test_false_session_rejected(self):
        q = report()
        q["verified_session"] = False
        with self.assertRaises(ValueError):
            v.verify_report(q, M)

    def test_coverage_forgery(self):
        q = report()
        q["full_telegram_coverage"] = True
        with self.assertRaises(ValueError):
            v.verify_report(q, M)

    def test_no_runtime_no_external(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(
                asyncio.run(v.query_public_bridge(M)),
                (503, {"error": "public_bridge_not_configured"}),
            )

    def test_forbidden_destination(self):
        with patch.dict(
            os.environ,
            {
                "TG_PUBLIC_BRIDGE_TRANSPORT": "http",
                "TG_PUBLIC_BRIDGE_BEARER": secrets.token_urlsafe(32),
            },
            clear=True,
        ):
            self.assertEqual(
                asyncio.run(v.query_public_bridge(M)),
                (503, {"error": "public_bridge_not_configured"}),
            )


class BackendTransport(unittest.TestCase):
    def test_valid_signed_spool_exchange_adapter(self):
        secret = secrets.token_urlsafe(32)
        env = {
            "TG_PUBLIC_BRIDGE_TRANSPORT": "spool",
            "TG_PUBLIC_BRIDGE_BEARER": secret,
            "TG_PUBLIC_BRIDGE_SPOOL_DIR": "/run/potapoff-tg-spool",
        }
        with (
            patch.dict(os.environ, env, clear=True),
            patch.object(sp, "request", return_value=("fixture-job", 10)) as request,
            patch.object(sp, "await_response", return_value=(200, report())) as fetch,
        ):
            code, value = asyncio.run(v.query_public_bridge(M))
            self.assertEqual(code, 200)
            self.assertEqual(value["rows"][0]["source_url"], "https://t.me/publictest/1")
            self.assertFalse(value["archive_saved"])
            request.assert_called_once_with("/run/potapoff-tg-spool", secret, M)
            fetch.assert_called_once()

    def test_wrong_mint_and_timeout_fail_closed(self):
        env = {
            "TG_PUBLIC_BRIDGE_TRANSPORT": "spool",
            "TG_PUBLIC_BRIDGE_BEARER": secrets.token_urlsafe(32),
            "TG_PUBLIC_BRIDGE_SPOOL_DIR": "/run/potapoff-tg-spool",
        }
        with (
            patch.dict(os.environ, env, clear=True),
            patch.object(sp, "request", return_value=("fixture-job", 10)),
            patch.object(sp, "await_response", return_value=(200, report(N))),
        ):
            self.assertEqual(
                asyncio.run(v.query_public_bridge(M)), (503, {"error": "public_bridge_unavailable"})
            )
        with (
            patch.dict(os.environ, env, clear=True),
            patch.object(sp, "request", side_effect=TimeoutError),
        ):
            self.assertEqual(
                asyncio.run(v.query_public_bridge(M)), (503, {"error": "public_bridge_unavailable"})
            )

    def test_spool_path_immutable_on_backend(self):
        env = {
            "TG_PUBLIC_BRIDGE_TRANSPORT": "spool",
            "TG_PUBLIC_BRIDGE_BEARER": secrets.token_urlsafe(32),
            "TG_PUBLIC_BRIDGE_SPOOL_DIR": "/tmp/untrusted",
        }
        with patch.dict(os.environ, env, clear=True), patch.object(sp, "request") as request:
            self.assertEqual(
                asyncio.run(v.query_public_bridge(M)),
                (503, {"error": "public_bridge_not_configured"}),
            )
            request.assert_not_called()


class SignedSpool(unittest.TestCase):
    def setUp(self):
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name).resolve()
        (self.root / "requests").mkdir()
        (self.root / "responses").mkdir()
        self.key = secrets.token_urlsafe(32)
        self.calls = []

        def fake(m):
            self.calls.append(m)
            return report(m)

        self.limiter = b.Limit(fake)

    def tearDown(self):
        self.tmp.cleanup()

    def test_roundtrip(self):
        ident, end = sp.request(self.root, self.key, M)
        self.assertEqual(sp.host_once(self.root, self.key, self.limiter, b.mint_ok), 1)
        self.assertEqual(sp.await_response(self.root, self.key, ident, M, end, seconds=1)[0], 200)
        self.assertEqual(self.calls, [M])
        self.assertEqual(list((self.root / "requests").glob("*.json")), [])

    def test_unsigned_tamper_no_calls(self):
        ident, end = sp.request(self.root, self.key, M)
        p = sp.file_path(self.root, "requests", ident)
        value = sp.read_file(p, 1024)
        value["data"]["mint"] = N
        sp.atomic(p, value, 1024)
        self.assertEqual(sp.host_once(self.root, self.key, self.limiter, b.mint_ok), 0)
        self.assertEqual(self.calls, [])

    def test_expired_no_calls(self):
        import secrets
        import time

        ident = secrets.token_hex(16)
        payload = {
            "kind": "telegram-public-mint",
            "id": ident,
            "mint": M,
            "created": int(time.time()) - 100,
            "expires": int(time.time()) - 55,
        }
        p = sp.file_path(self.root, "requests", ident)
        sp.atomic(p, sp.signed(payload, self.key), 1024)
        self.assertEqual(sp.host_once(self.root, self.key, self.limiter, b.mint_ok), 0)
        self.assertFalse(p.exists())
        self.assertEqual(self.calls, [])

    def test_replay_signed_job_while_response_exists(self):
        ident, end = sp.request(self.root, self.key, M)
        p = sp.file_path(self.root, "requests", ident)
        value = sp.read_file(p, 1024)
        sp.host_once(self.root, self.key, self.limiter, b.mint_ok)
        sp.atomic(p, value, 1024)
        self.assertEqual(sp.host_once(self.root, self.key, self.limiter, b.mint_ok), 0)
        self.assertEqual(self.calls, [M])
        sp.await_response(self.root, self.key, ident, M, end, seconds=1)

    def test_filename_traversal(self):
        with self.assertRaises(ValueError):
            sp.file_path(self.root, "requests", "../anything")

    def test_response_mint_mismatch(self):
        ident, end = sp.request(self.root, self.key, M)
        sp.host_once(self.root, self.key, self.limiter, b.mint_ok)
        p = sp.file_path(self.root, "responses", ident)
        data = sp.verify(sp.read_file(p, 65536), self.key)
        data["mint"] = N
        sp.atomic(p, sp.signed(data, self.key), 65536)
        with self.assertRaises(ValueError):
            sp.await_response(self.root, self.key, ident, M, end, seconds=1)

    def test_queue_bound(self):
        sp.request(self.root, self.key, M)
        sp.request(self.root, self.key, N)
        with self.assertRaises(ValueError):
            sp.request(self.root, self.key, M)

    def test_signature_covers_created(self):
        ident, end = sp.request(self.root, self.key, M)
        value = sp.read_file(sp.file_path(self.root, "requests", ident), 1024)
        value["data"]["created"] += 1
        with self.assertRaises(ValueError):
            sp.verify(value, self.key)

    def test_status_signed_and_no_collection(self):
        sp.publish_status(self.root, self.key, self.limiter)
        state = sp.read_status(self.root, self.key)
        self.assertIsNone(state["last_public_check"])
        self.assertEqual(self.calls, [])
        with self.assertRaises(ValueError):
            sp.read_status(self.root, secrets.token_urlsafe(32))

    def test_runtime_off_status(self):
        with patch.dict(os.environ, {"TG_PUBLIC_BRIDGE_TRANSPORT": ""}):
            s = asyncio.run(v.public_bridge_status())
            self.assertFalse(s["available"])
            self.assertIsNone(s["last_public_check"])


class MockHostSearch(unittest.TestCase):
    def configuration(self, handles):
        return (1, "not-used", "not-used", tuple(handles), 18090)

    def mock(self, kind, authorized=True, fail=None):
        class Channel:
            def __init__(self, name, broadcast=True):
                self.username = name
                self.broadcast = broadcast
                self.megagroup = not broadcast
                self.id = 17

        class Flood(Exception):
            pass

        class RPC(Exception):
            pass

        calls = []

        class Client:
            async def connect(self):
                calls.append("connect")

            async def is_user_authorized(self):
                return authorized

            async def get_entity(self, name):
                calls.append(("entity", name))
                return Channel(name, kind == "public")

            async def get_messages(self, entity, limit, search):
                calls.append(("search", entity.username, limit, search))
                if fail == "rpc":
                    raise RPC()
                stamp = datetime.datetime(2001, 1, 1, tzinfo=datetime.UTC)

                def msg(i, t, cid):
                    return types.SimpleNamespace(
                        id=i, message=t, peer_id=types.SimpleNamespace(channel_id=cid), date=stamp
                    )

                return [
                    msg(1, " " + M + " ", 17),
                    msg(1, M, 17),
                    msg(2, "2" + M, 17),
                    msg(3, M, 18),
                    msg(4, "unrelated", 17),
                    msg(5, M, 17),
                ]

            async def disconnect(self):
                calls.append("disconnect")

        mocks = types.SimpleNamespace(
            Channel=Channel,
            TelegramClient=lambda *a, **kw: Client(),
            StringSession=lambda x: x,
            FloodWaitError=Flood,
            RPCError=RPC,
            ProxyType=types.SimpleNamespace(HTTP="http"),
        )
        return mocks, calls

    def test_exact_public_only(self):
        mock, calls = self.mock("public")
        out = asyncio.run(b.search_once(self.configuration(["publicfixture"]), M, mock))
        self.assertEqual(len(out["rows"]), 1)
        self.assertEqual(out["rows"][0]["source_url"], "https://t.me/publicfixture/1")
        self.assertEqual(out["sources"][0]["checked"], 5)
        self.assertEqual(out["sources"][0]["matching"], 1)
        self.assertEqual(calls.count(("search", "publicfixture", 5, M)), 1)
        self.assertEqual(calls[-1], "disconnect")
        self.assertEqual(v.verify_report({**out, "from_cache": False}, M)["archive_saved"], False)

    def test_no_private_or_megagroup_search(self):
        mock, calls = self.mock("private")
        out = asyncio.run(b.search_once(self.configuration(["publicfixture"]), M, mock))
        self.assertEqual(out["sources"][0]["status"], "not_public_broadcast")
        self.assertFalse(any(isinstance(k, tuple) and k[0] == "search" for k in calls))
        self.assertFalse(out["rows"])

    def test_unauthorized_no_entity(self):
        mock, calls = self.mock("public", authorized=False)
        out = asyncio.run(b.search_once(self.configuration(["publicfixture"]), M, mock))
        self.assertEqual(calls, ["connect", "disconnect"])
        self.assertEqual(out["status"], "session_not_authorized")

    def test_rpc_failure_distinct_from_empty_checked(self):
        mock, calls = self.mock("public", fail="rpc")
        out = asyncio.run(b.search_once(self.configuration(["publicfixture"]), M, mock))
        self.assertEqual(out["status"], "partial")
        self.assertEqual(out["sources"][0]["status"], "telegram_rejected")
        self.assertEqual(out["rows"], [])

    def test_invalid_configuration_prevents_connection(self):
        valid = {
            "TG_HOST_API_ID": "1",
            "TG_HOST_API_HASH": secrets.token_hex(16),
            "TG_HOST_DEDICATED_SESSION": secrets.token_hex(32),
            "TG_HOST_PUBLIC_CHANNELS": "publicfixture,fixture2",
            "TG_HOST_LOOPBACK_HTTP_PROXY": "http://127.0.0.1:18090",
        }
        self.assertEqual(b.configuration(valid)[3], ("publicfixture", "fixture2"))
        for bad in [
            "https://t.me/+example",
            "joinchat",
            "publicfixture,publicfixture",
            "fixture1,fixture2,fixture3,fixture4,fixture5",
            "",
        ]:
            with self.assertRaises(ValueError):
                b.configuration({**valid, "TG_HOST_PUBLIC_CHANNELS": bad})
        with self.assertRaises(ValueError):
            b.configuration({**valid, "TG_HOST_LOOPBACK_HTTP_PROXY": "http://example.invalid:80"})


class ReplayConsumed(unittest.TestCase):
    setUp = SignedSpool.setUp
    tearDown = SignedSpool.tearDown

    def test_replay_after_response_consumed(self):
        seen = {}
        ident, end = sp.request(self.root, self.key, M)
        p = sp.file_path(self.root, "requests", ident)
        value = sp.read_file(p, 1024)
        self.assertEqual(sp.host_once(self.root, self.key, self.limiter, b.mint_ok, seen), 1)
        sp.await_response(self.root, self.key, ident, M, end, seconds=1)
        sp.atomic(p, value, 1024)
        self.assertEqual(sp.host_once(self.root, self.key, self.limiter, b.mint_ok, seen), 0)
        self.assertEqual(self.calls, [M])


class RouteContract(unittest.TestCase):
    def test_explicit_auth_endpoint(self):
        import ast

        src = (
            pathlib.Path(__file__).resolve().parents[1] / "app/api/v1/telegram_intelligence.py"
        ).read_text("utf8")
        tree = ast.parse(src)
        names = {f.name: f for f in tree.body if isinstance(f, ast.AsyncFunctionDef)}
        q = names["public_telegram_query"]
        status = names["public_telegram_status"]
        self.assertIn("social_router.post", ast.unparse(q.decorator_list[0]))
        self.assertIn("get_current_subscriber", ast.unparse(q.args.defaults[-1]))
        self.assertIn("social_router.get", ast.unparse(status.decorator_list[0]))
        self.assertIn("get_current_superuser", ast.unparse(status.args.defaults[-1]))
        self.assertIn("query_public_bridge(mint)", ast.unparse(q))
        self.assertIn("Same-origin request required", ast.unparse(q))

    def test_route_rejects_before_spool(self):
        import ast
        from urllib.parse import urlsplit

        from fastapi import APIRouter, Depends, HTTPException, Request
        from fastapi.responses import JSONResponse, Response

        src = (
            pathlib.Path(__file__).resolve().parents[1] / "app/api/v1/telegram_intelligence.py"
        ).read_text("utf8")
        tree = ast.parse(src)
        q = next(
            f
            for f in tree.body
            if isinstance(f, ast.AsyncFunctionDef) and f.name == "public_telegram_query"
        )
        calls = []

        async def query(m):
            calls.append(m)
            return 200, {"scope": "fixture"}

        async def subscriber():
            return object()

        ns = dict(
            Request=Request,
            Depends=Depends,
            HTTPException=HTTPException,
            Response=Response,
            JSONResponse=JSONResponse,
            social_router=APIRouter(),
            get_current_subscriber=subscriber,
            query_public_bridge=query,
            is_solana_address=b.mint_ok,
            urlsplit=urlsplit,
        )
        exec(compile(ast.Module(body=[q], type_ignores=[]), "fixture-route", "exec"), ns)
        fn = ns["public_telegram_query"]

        def req(**headers):
            return types.SimpleNamespace(headers=headers)

        for bad, request, status in [
            ("not-mint", req(host="localhost"), 400),
            (M, req(host="localhost", origin="http://example.invalid"), 403),
            (M, req(host="localhost", **{"sec-fetch-site": "cross-site"}), 403),
        ]:
            with self.assertRaises(HTTPException) as cm:
                asyncio.run(fn(bad, request, object()))
            self.assertEqual(cm.exception.status_code, status)
        self.assertEqual(calls, [])
        self.assertEqual(asyncio.run(fn(M, req(host="localhost"), object())).status_code, 200)
        self.assertEqual(calls, [M])


if __name__ == "__main__":
    unittest.main()
