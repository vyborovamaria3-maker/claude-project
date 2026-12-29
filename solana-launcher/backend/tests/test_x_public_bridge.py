import tempfile
import importlib.util
import unittest
from pathlib import Path

from app.services import telegram_spool_protocol as wire
from app.services import x_public_bridge as bridge

MINT = "E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump"
KEY = "K" * 48


def report():
    return {
        "version": 1, "mint": MINT, "scope": "bounded_public_web_search",
        "checkedAt": "2026-12-30T00:00:00Z", "complete": False, "archiveSaved": False,
        "verifiedSession": True, "fromCache": False, "ticker": None, "tickerVerified": False,
        "status": "evidence", "rows": [{
            "id": "123", "handle": "fixture", "url": "https://x.com/fixture/status/123",
            "postedAt": "2026-12-29T23:59:00Z", "kind": "exact_mint",
            "visibility": "public_guest_verified",
        }],
    }


class PublicXTests(unittest.TestCase):
    def test_strict_report(self):
        self.assertEqual(bridge.verify_report(report(), MINT), report())
        for field, value in (("complete", True), ("verifiedSession", False), ("mint", "bad")):
            raw = report()
            raw[field] = value
            with self.assertRaises(ValueError):
                bridge.verify_report(raw, MINT)
        raw = report()
        raw["rows"][0]["visibility"] = "unknown"
        with self.assertRaises(ValueError):
            bridge.verify_report(raw, MINT)

    def test_terminal_state(self):
        raw = report()
        raw["rows"] = []
        raw["status"] = "inconclusive"
        self.assertEqual(bridge.verify_report(raw, MINT)["status"], "inconclusive")
        raw["status"] = "evidence"
        with self.assertRaises(ValueError):
            bridge.verify_report(raw, MINT)

    def test_signed_private_spool_exchange(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td).resolve()
            (p / "requests").mkdir()
            (p / "responses").mkdir()
            ident, end = bridge.request(str(p), KEY, MINT)
            signed = wire.verify(wire.read_file(p / "requests" / (ident + ".json"), 1024), KEY)
            self.assertEqual(signed["kind"], bridge.REQUEST)
            self.assertEqual(signed["mint"], MINT)
            payload = dict(signed, kind=bridge.RESULT, status=200, payload=report())
            wire.atomic(p / "responses" / (ident + ".json"), wire.signed(payload, KEY), 65536)
            self.assertEqual(bridge.await_response(str(p), KEY, ident, MINT, end), (200, report()))
            self.assertFalse((p / "requests" / (ident + ".json")).exists())
            self.assertFalse((p / "responses" / (ident + ".json")).exists())

    def test_host_consumes_only_signed_current_x_request(self):
        path = Path(__file__).resolve().parents[2] / "scripts/x-live/host_spool.py"
        spec = importlib.util.spec_from_file_location("x_host_fixture", path)
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        class FakeLimiter:
            calls = 0

            def get(self, mint, ticker=None):
                self.calls += 1
                return 200, report()

        with tempfile.TemporaryDirectory() as td:
            p = Path(td).resolve()
            (p / "requests").mkdir()
            (p / "responses").mkdir()
            limiter = FakeLimiter()
            ident, end = bridge.request(str(p), KEY, MINT)
            signed = wire.verify(wire.read_file(p / "requests" / (ident + ".json"), 1024), KEY)
            wire.atomic(p / "requests" / (ident + ".json"), wire.signed(signed, "F" * 48), 1024)
            self.assertEqual(mod.host_once(str(p), KEY, limiter, {}), 0)
            self.assertEqual(limiter.calls, 0)
            wire.atomic(p / "requests" / (ident + ".json"), wire.signed(signed, KEY), 1024)
            self.assertEqual(mod.host_once(str(p), KEY, limiter, {}), 1)
            self.assertEqual(limiter.calls, 1)
            self.assertEqual(bridge.await_response(str(p), KEY, ident, MINT, end), (200, report()))

    def test_reject_cross_protocol_response(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td).resolve()
            (p / "requests").mkdir()
            (p / "responses").mkdir()
            ident, end = bridge.request(str(p), KEY, MINT)
            signed = wire.verify(wire.read_file(p / "requests" / (ident + ".json"), 1024), KEY)
            payload = dict(signed, kind="telegram-public-result", status=200, payload=report())
            wire.atomic(p / "responses" / (ident + ".json"), wire.signed(payload, KEY), 65536)
            with self.assertRaises(ValueError):
                bridge.await_response(str(p), KEY, ident, MINT, end)


if __name__ == "__main__":
    unittest.main()
