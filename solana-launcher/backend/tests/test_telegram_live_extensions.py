"""Offline tests for protected ticker proof and signed report projection."""

import hashlib
import hmac
import os
import unittest
from unittest.mock import patch

from app.services.telegram_public_bridge import verify_report
from app.services.telegram_ticker_proof import verify_ticker

MINT = "E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump"
NOW = 1798587000000
AT = "2026-12-29T23:00:00+00:00"
KEY = "test-only-key-not-production"


def report():
    return {
        "mint": MINT,
        "status": "checked_configured_subset",
        "scope": "configured_public_broadcasts_only",
        "checked_at": AT,
        "full_telegram_coverage": False,
        "verified_session": True,
        "from_cache": False,
        "sources": [
            {
                "channel": "@publicauth",
                "status": "checked_bounded",
                "checked": 2,
                "matching": 0,
                "source_channel_id": 1,
                "ticker_checked": 2,
                "ticker_matching": 1,
            }
        ],
        "rows": [],
        "ticker": "ZC",
        "ticker_status": "checked_bounded",
        "ticker_candidates": [
            {
                "platform": "telegram",
                "evidence_kind": "ambiguous_verified_ticker",
                "source_url": "https://t.me/publicauth/1",
                "occurred_at": AT,
                "source_channel_id": 1,
            }
        ],
        "global": {
            "status": "checked_bounded",
            "checked": 1,
            "checked_at": AT,
            "quota": {"total_daily": 3, "remaining": 2, "query_is_free": False, "wait_till": None},
            "rows": [
                {
                    "platform": "telegram",
                    "evidence_kind": "exact_public_text",
                    "source_url": "https://t.me/freepump/2",
                    "occurred_at": AT,
                    "source_channel_id": 5,
                    "public_broadcast_verified": True,
                }
            ],
        },
    }


class LiveExtensionsTests(unittest.TestCase):
    def test_signed_metadata_only_exact_mint_and_fresh(self):
        stamp = NOW - 200
        secret = hmac.new(
            KEY.encode(), f"tg-ticker-v1|{MINT}|ZC|{stamp}".encode(), hashlib.sha256
        ).hexdigest()
        proof = f"ZC.{stamp}.{secret}"
        with patch.dict(os.environ, {"BACKEND_API_KEY": KEY}):
            self.assertEqual(verify_ticker(MINT, proof, NOW), ("ZC", stamp))
            self.assertIsNone(verify_ticker("other", proof, NOW))
            self.assertIsNone(verify_ticker(MINT, proof, NOW + 61000))
            self.assertIsNone(verify_ticker(MINT, proof.replace("ZC", "FAKE"), NOW))

    def test_independent_x_ticker_key_and_purpose(self):
        xkey = "x-test-separate-key-not-production"
        mac = hmac.new(
            xkey.encode(), f"x-ticker-v1|{MINT}|ZC|{NOW}".encode(), hashlib.sha256
        ).hexdigest()
        proof = f"ZC.{NOW}.{mac}"
        with patch.dict(os.environ, {"BACKEND_API_KEY": KEY, "X_PUBLIC_TICKER_PROOF_KEY": xkey}):
            self.assertEqual(verify_ticker(MINT, proof, NOW, purpose="x"), ("ZC", NOW))
            self.assertIsNone(verify_ticker(MINT, proof, NOW))
            self.assertIsNone(verify_ticker("other", proof, NOW, purpose="x"))

    def test_separate_protected_evidence(self):
        r = verify_report(report(), MINT, ("ZC", NOW), True)
        self.assertEqual(r["rows"], [])
        self.assertEqual(len(r["ticker"]["candidates"]), 1)
        self.assertEqual(len(r["global_public"]["rows"]), 1)
        self.assertFalse(r["full_telegram_coverage"])
        self.assertFalse(r["archive_saved"])

    def test_deny_unverified_global_or_ticker(self):
        r = report()
        r["global"]["rows"][0]["public_broadcast_verified"] = False
        with self.assertRaises(ValueError):
            verify_report(r, MINT, ("ZC", NOW), True)
        with self.assertRaises(ValueError):
            verify_report(report(), MINT, None, False)
        with self.assertRaises(ValueError):
            verify_report(report(), MINT, ("FAKE", NOW), True)

    def test_legacy_host_report_remains_compatible(self):
        r = report()
        for key in ("ticker", "ticker_status", "ticker_candidates", "global"):
            del r[key]
        for key in ("ticker_checked", "ticker_matching"):
            del r["sources"][0][key]
        checked = verify_report(r, MINT, ("ZC", NOW), False)
        self.assertEqual(checked["ticker"]["status"], "bridge_upgrade_required")
        self.assertEqual(checked["global_public"]["status"], "unsupported")


if __name__ == "__main__":
    unittest.main()
