from __future__ import annotations

import json
import unittest
from datetime import UTC, datetime, timedelta

from app.services.telegram_dossier_model import (
    ALPHABET,
    build_dossier,
    verified_post,
)

NOW = datetime(2026, 12, 29, 12, tzinfo=UTC)
TARGET = "E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump"


def synthetic_mint(i: int) -> str:
    n = int.from_bytes(bytes([i]) + bytes(31), "big")
    out = ""
    while n:
        n, r = divmod(n, 58)
        out = ALPHABET[r] + out
    return out


def saved_post(
    mint: str = TARGET, *, handle: str = "publicalpha", post_id: int = 1,
    published: datetime = NOW, producer: str = "public_web",
    body: str = "AI technology innovation market protocol intelligence research",
    explicit: bool = True,
):
    return {
        "mint": mint, "url": f"https://t.me/{handle}/{post_id}", "handle": handle,
        "kind": "message", "channelId": 1, "channelType": "channel",
        "channelMeta": {"public_web": True}, "producer": producer,
        "messageMeta": {"forwarded_from": None},
        "publishedAt": published, "editedAt": None, "text": f"{mint} {body}",
        "explicit": explicit, "callExplicit": explicit, "callAt": published,
        "entryPrice": 10.0, "entryCap": 25_000,
    }


def measured(post, *, kind: str = "price", close: float = 20, peak: float = 2.5):
    at = post["publishedAt"]
    target = at + timedelta(hours=24)
    windows = {
        "24h": {
            "minutes": 1440, "complete": True, "target_at": target.isoformat(),
            "observed_at": target.isoformat(), "samples": 10,
            "baseline_kind": kind, "close_price_usd": close,
            "close_multiple": close / 10, "peak_multiple": peak,
        }
    }
    post["callMeta"] = {
        "outcome_windows_version": 2, "outcome_windows_updated_at": target.isoformat(),
        "outcome_windows": windows, "evaluation_window_hours": 72, "observed_hours": 72,
        "final_to_peak": .8, "loss_requires_full_horizon": True, "causal_call_baseline": True,
    }
    post["roi"] = 2.5
    post["outcome"] = "win"
    post["evaluatedAt"] = at + timedelta(hours=72)
    return post


class DossierTests(unittest.TestCase):
    def test_empty_is_not_no_interest(self):
        report = build_dossier(TARGET, [], {}, [], NOW)
        self.assertEqual(report["status"], "empty")
        self.assertFalse(report["complete"])
        self.assertIsNone(report["asOf"])
        self.assertIsNone(report["token"]["coordinationRisk"])
        self.assertEqual(report["channels"], [])
        self.assertIn("не нулевой интерес", report["token"]["summary"][0])

    def test_private_import_and_wrong_mint_rejected(self):
        private = saved_post()
        private["channelType"] = "group"
        imported = saved_post(producer="dataset_import", post_id=2)
        generic = saved_post(producer="mtproto", post_id=3)
        wrong = saved_post(post_id=4)
        wrong["text"] = f"{synthetic_mint(3)} call"
        wrong_url = saved_post(post_id=5)
        wrong_url["url"] = "https://t.me/otherpublic/5"
        invalid = saved_post(post_id=6)
        invalid["url"] = "https://t.me/+PrivateInvite"
        self.assertEqual(build_dossier(
            TARGET, [private, imported, generic, wrong, wrong_url, invalid], {}, [], NOW
        )["posts"], [])

    def test_verified_event_marker_and_no_sender_leak(self):
        event = saved_post()
        event.update({"kind": "event", "producer":"bounded_public_mtproto_verified",
                      "text": TARGET + " secret: abc", "explicit": None})
        report = build_dossier(TARGET, [event], {}, [], NOW)
        self.assertEqual(report["status"], "evidence")
        self.assertIsNone(report["posts"][0]["excerpt"])
        self.assertIsNone(report["channels"][0]["history"])
        self.assertNotIn("abc", json.dumps(report))
        self.assertNotIn("messageMeta", json.dumps(report))

    def test_edited_and_multi_mint_not_bullish(self):
        edited = saved_post(published=NOW-timedelta(days=1))
        edited["editedAt"] = NOW
        multi = saved_post(post_id=2)
        multi["text"] += " " + synthetic_mint(9)
        report = build_dossier(TARGET, [edited, multi], {}, [], NOW)
        self.assertEqual(report["asOf"], NOW.isoformat())
        self.assertEqual(report["coverage"]["explicitCalls"], 0)
        self.assertEqual(report["channels"][0]["role"], "mention_only")
        self.assertIsNone(report["posts"][1]["excerpt"])

    def test_cyrillic_sourced_similarity_and_no_causality(self):
        body = "нейросеть инновации технология модели вычисления исследование"
        earlier = saved_post(published=NOW-timedelta(minutes=2), body=body)
        later = saved_post(handle="publicbeta", post_id=2, body=body)
        report = build_dossier(TARGET, [later, earlier], {}, [], NOW)
        self.assertEqual(report["token"]["firstChannel"], "publicalpha")
        self.assertEqual(report["edges"][0]["kind"], "text_similarity")
        self.assertEqual(report["edges"][0]["evidence"], [earlier["url"], later["url"]])
        self.assertIsNone(report["token"]["independentEstimate"])
        self.assertIsNone(report["token"]["coordinationRisk"])
        self.assertEqual(report["token"]["narratives"][0]["label"], "AI / технология")

    def test_historical_dedupe_prior_asof_peers_and_price(self):
        current = saved_post()
        history = []
        peers = []
        for i in range(1,7):
            at = NOW - timedelta(days=i+5)
            mint = synthetic_mint(i)
            p = measured(saved_post(mint, post_id=100+i, published=at))
            history.append(p)
            peers.append(saved_post(mint, handle="publicbeta", post_id=200+i,
                                   published=at+timedelta(minutes=17)))
        duplicate = measured(saved_post(synthetic_mint(1), post_id=902,
                                       published=history[0]["publishedAt"]+timedelta(hours=1)),
                             close=100, peak=15)
        current_mint_old = measured(saved_post(TARGET, post_id=904, published=NOW-timedelta(
            days=8)))
        future = measured(saved_post(synthetic_mint(10), post_id=905, published=NOW+timedelta(
            days=1)))
        report = build_dossier(TARGET, [current], {"publicalpha": history+[duplicate,
            current_mint_old,future]}, peers, NOW)
        h = report["channels"][0]["history"]
        self.assertEqual(h["uniqueMints"], 6)
        self.assertEqual(len(h["calls"]), 6)
        self.assertFalse(h["callsTruncated"])
        self.assertEqual(h["calls"][0]["return24hPct"], 100)
        self.assertEqual(h["evaluated"], 6)
        self.assertEqual(h["pending"], 0)
        self.assertEqual(h["wins"], 6)
        self.assertEqual(h["winRate"], 1)
        self.assertEqual(h["first"], 6)
        self.assertEqual(h["top3"], 6)
        self.assertEqual(h["medianLeadMinutes"], 17)
        w = next(w for w in h["windows"] if w["label"]=="24h")
        self.assertEqual(w["samples"], 6)
        self.assertEqual(w["medianReturnPct"], 100)
        self.assertEqual(w["medianPeakPct"], 150)
        self.assertEqual(w["medianDrawdownPct"], -20)
        self.assertEqual(w["twoXRate"], 1)
        self.assertEqual(w["fiveXRate"], 0)
        self.assertGreater(w["confidence95"][0], .6)
        self.assertEqual(h["entry"]["marketCapMedianUsd"], 25_000)
        self.assertEqual(h["alpha"]["status"], "unavailable")
        self.assertIsNone(h["entry"]["liquidityMedianUsd"])
        self.assertEqual(next(w for w in h["windows"] if w["label"]=="72h")["samples"], 0)
        self.assertIn("period", {c["dimension"] for c in h["cohorts"]})
        self.assertIn("narrative", {c["dimension"] for c in h["cohorts"]})
        self.assertFalse(report["coverage"]["historyTruncated"])

    def test_legacy_market_cap_peak_never_price_and_future_metadata(self):
        history = [measured(saved_post(synthetic_mint(i), post_id=i+100,
                                      published=NOW-timedelta(days=9)), kind="market_cap")
                   for i in range(1,7)]
        future = measured(saved_post(synthetic_mint(8), post_id=108,
                                    published=NOW-timedelta(days=9)))
        future["callMeta"]["outcome_windows_updated_at"] = (NOW+timedelta(hours=1)).isoformat()
        future["evaluatedAt"] = NOW+timedelta(hours=1)
        history.append(future)
        report = build_dossier(TARGET, [saved_post()], {"publicalpha":history}, [], NOW)
        h = report["channels"][0]["history"]
        w = next(w for w in h["windows"] if w["label"]=="24h")
        self.assertEqual(w["eligible"], 7)
        self.assertEqual(w["samples"], 6)
        self.assertEqual(w["medianReturnPct"], 100)
        self.assertIsNone(w["medianPeakPct"])
        self.assertIsNone(w["medianDrawdownPct"])
        self.assertIsNone(w["twoXRate"])
        self.assertEqual(h["evaluated"], 6)
        self.assertIsNone(h["first"])

    def test_small_sample_and_truncated_peer_no_ranking(self):
        hist = measured(saved_post(synthetic_mint(1), post_id=100,published=NOW-timedelta(days=5)))
        peer = saved_post(synthetic_mint(1),handle="publicbeta",post_id=200,
                          published=NOW-timedelta(days=5)+timedelta(minutes=5))
        report = build_dossier(TARGET,[saved_post()],{"publicalpha":[hist]},[peer],NOW,
                               history_truncated={"publicalpha"},peers_truncated=True)
        h = report["channels"][0]["history"]
        self.assertTrue(report["coverage"]["historyTruncated"])
        self.assertEqual(h["evaluated"],1)
        self.assertIsNone(h["winRate"])
        self.assertIsNone(h["first"])
        w = next(w for w in h["windows"] if w["label"]=="24h")
        self.assertEqual(w["samples"],1)
        self.assertIsNone(w["positiveRate"])
        self.assertIsNone(w["medianReturnPct"])
        self.assertIsNone(w["confidence95"])

    def test_same_url_dedup_and_forward_caption_not_handle(self):
        post = saved_post()
        duplicate = saved_post()
        duplicate["messageMeta"]["forwarded_from"] = "Different Display Name"
        other = saved_post(handle="publicbeta",post_id=2,published=NOW)
        other["messageMeta"]["forwarded_from"] = "publicalpha"
        p = verified_post(other,TARGET,NOW)
        self.assertIsNone(p["forwardedFrom"])
        report = build_dossier(TARGET,[post,duplicate,other],{},[],NOW)
        self.assertEqual(report["coverage"]["posts"],2)
        self.assertEqual(report["edges"],[])
        self.assertIsNone(report["token"]["firstChannel"])

    def test_no_future_edit_and_horizon_cutoff(self):
        current = saved_post()
        hist = measured(saved_post(synthetic_mint(1),post_id=103,published=NOW-timedelta(days=2)))
        edited = measured(saved_post(synthetic_mint(2),post_id=104,published=NOW-timedelta(days=8)))
        edited["editedAt"] = NOW+timedelta(seconds=1)
        report=build_dossier(TARGET,[current],{"publicalpha":[hist,edited]},[],NOW)
        h=report["channels"][0]["history"]
        self.assertEqual(h["uniqueMints"],1)
        self.assertEqual(h["evaluated"],0)
        self.assertEqual(h["pending"],1)

    def test_observed_forward_exact_handle(self):
        earlier=saved_post(published=NOW-timedelta(minutes=20),body="unique technology story")
        later=saved_post(handle="publicbeta",post_id=2,body="new independent words")
        later["messageMeta"]["forwarded_from"]="@publicalpha"
        report=build_dossier(TARGET,[earlier,later],{},[],NOW)
        self.assertEqual(report["edges"][0]["kind"],"forward_observed")
        self.assertIsNone(report["edges"][0]["similarity"])


if __name__ == "__main__":
    unittest.main()

