"""Offline verified fixtures; no provider, account or database calls."""
from __future__ import annotations

import hashlib
import json
import runpy
import tempfile
import unittest
from pathlib import Path

from app.services.x_dossier_model import (
    DAY,
    HOUR,
    aggregate,
    canonical_digest,
    price_windows,
    timing,
    validated_proof,
    verified_source,
)
from app.services.x_dossier_reader import Snapshot, read_x_dossier

FIXTURE = runpy.run_path(
    str(Path(__file__).resolve().parents[2] / "scripts/x-dossier/fixture_author_outcomes.py")
)
MINT = FIXTURE["TARGET"]
NOW = 1_798_581_600_000


class XDossierTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name)
        FIXTURE["write_fixture"](self.path, NOW)
        self.report = json.loads((self.path / "report.json").read_text())

    def tearDown(self):
        self.temp.cleanup()

    def save(self):
        (self.path / "report.json").write_text(json.dumps(self.report))

    def result(self, mint=MINT, now=NOW):
        return read_x_dossier(mint, str(self.path), now)

    def test_exact_archive_and_historical_no_lookahead(self):
        r = self.result()
        self.assertEqual(r["status"], "evidence")
        self.assertEqual(r["coverage"]["posts"], 2)
        self.assertEqual(r["coverage"]["authors"], 2)
        self.assertEqual(r["token"]["firstAuthor"], "fixturealpha")
        self.assertFalse(r["complete"])
        history = r["authors"][0]["history"]
        self.assertEqual(history["uniqueMints"], 1)
        self.assertNotEqual(history["calls"][0]["mint"], MINT)
        self.assertFalse(history["windows"][2]["qualified"])
        self.assertIsNone(history["windows"][2]["medianNetPct"])
        self.assertAlmostEqual(r["posts"][0]["windows"][2]["netPct"], 17.623762)
        self.assertEqual(r["posts"][0]["windows"][-1]["status"], "unknown")
        self.assertEqual(r["posts"][1]["mode"], "retrospective")

    def test_wrong_mint_and_tampered_text(self):
        raw = self.report["examples"][0]
        raw["source_text"] = "AI research " + MINT + "suffix"
        raw["source_hash"] = hashlib.sha256(raw["source_text"].encode()).hexdigest()
        self.save()
        self.assertEqual(self.result()["coverage"]["posts"], 1)
        raw["source_text"] = "tampered"
        self.save()
        self.assertEqual(self.result()["coverage"]["posts"], 1)

    def test_wrong_pool_or_missing_price_evidence_is_not_confirmed(self):
        h = self.report["examples"][0]["evidence_hash"]
        path = self.path / "evidence" / f"author-{h}.json"
        p = json.loads(path.read_text())
        p["token_side"] = "quote"
        self.assertIsNone(validated_proof(p, canonical_digest(p), NOW))
        path.write_text(json.dumps(p))
        self.assertEqual(self.result()["status"], "empty")

    def test_stale_and_unconfigured(self):
        self.assertTrue(self.result(now=NOW+DAY*2)["coverage"]["stale"])
        self.assertEqual(read_x_dossier(MINT, "", NOW)["status"], "unavailable")

    def test_symlink_traversal_and_fifo_rejected(self):
        s = Snapshot(str(self.path))
        try:
            self.assertEqual(s.read("../report.json"), {})
            self.assertEqual(s.read("author-"+"a"*64+".json", ".."), {})
        finally:
            s.close()
        (self.path / "report.json").rename(self.path / "hidden.json")
        (self.path / "report.json").symlink_to(self.path / "hidden.json")
        self.assertEqual(self.result()["status"], "unavailable")

    def test_thin_and_prior_no_overlap(self):
        post = (NOW // 300_000) * 300_000 - 4*DAY
        p = FIXTURE["proof"](MINT, post, thin=True)
        proof = validated_proof(p, canonical_digest(p), NOW)
        w = price_windows(proof, post, NOW)
        self.assertEqual(w[2]["status"], "thin")
        self.assertIsNone(w[2]["mfePct"])
        t = timing(proof, post+60_000, NOW, w)
        self.assertAlmostEqual(t["preHourPeakPct"], 2)

    def test_rating_min_token_and_day_count(self):
        rows = []
        for i in range(20):
            rows.append({
                "_at": NOW-(i+2)*DAY, "windows": [{
                    "label": "1h", "status": "measured", "netPct": 2, "grossPct": 4,
                    "mfePct": 5, "maePct": -1,
                }]
            })
        a = aggregate(rows, "1h", HOUR, NOW)
        self.assertTrue(a["qualified"])
        self.assertIsNotNone(a["confidence95"])
        self.assertFalse(aggregate(rows[:-1], "1h", HOUR, NOW)["qualified"])

    def test_report_context_is_not_literal_match(self):
        raw = self.report["examples"][0]
        raw["source_text"] = "no token here"
        raw["source_hash"] = hashlib.sha256(raw["source_text"].encode()).hexdigest()
        self.assertIsNone(verified_source(raw, NOW, first=True, archive_at=NOW, source="example"))


if __name__ == "__main__":
    unittest.main()
