import test from "node:test";
import assert from "node:assert/strict";
import { beginAnalysisRequest, analysisTarget, formatAnalysisFailure, isUsableAnalysisFinal } from "../lib/trade/analysis-client-state.ts";

const mint = "GZLedPsSecb4Jgxy1V7qPP6FQLioRr7VXS3Fd2bbpump";
const other = "So11111111111111111111111111111111111111112";
const empty = { mint, summary: { totalVolumeSol: 0, totalVolumeUsd: null, totalTrades: 0, uniqueWallets: 0 }, wallets: [], bundles: [], timeline: [], trades: [] };

test("paste plus immediate Analyze cannot own two simultaneous same-mint requests", () => {
  const first = beginAnalysisRequest(null, mint);
  assert.ok(first);
  assert.equal(beginAnalysisRequest(first, mint), null);
  const replace = beginAnalysisRequest(first, other);
  assert.ok(replace);
  assert.equal(first.controller.signal.aborted, true);
  assert.equal(replace.controller.signal.aborted, false);
});
test("a completed or manually aborted request may be retried", () => {
  const first = beginAnalysisRequest(null, mint);
  first.controller.abort();
  assert.ok(beginAnalysisRequest(first, mint));
  assert.ok(beginAnalysisRequest(null, mint));
});
test("a shallow query has the canonical exact mint URL", () => {
  assert.equal(analysisTarget(mint), "/trade/analysis?mint=" + mint);
});
test("empty local history is a valid result, malformed cached data and foreign mints are not", () => {
  assert.equal(isUsableAnalysisFinal(empty, mint), true);
  assert.equal(isUsableAnalysisFinal(empty, other), false);
  assert.equal(isUsableAnalysisFinal({...empty, summary: {...empty.summary, totalVolumeSol: null}}, mint), false);
  assert.equal(isUsableAnalysisFinal({...empty, wallets: undefined}, mint), false);
  assert.equal(isUsableAnalysisFinal({...empty, wallets: [{address: mint, volumeSol: null}]}, mint), false);
});
test("missing provider data is an actionable failure, not fake success or a secret-bearing URL", () => {
  assert.match(formatAnalysisFailure(new Error("Helius API key not configured (set HELIUS_API_KEY or HELIUS_API_KEYS)")), /не настроен/);
  assert.match(formatAnalysisFailure(new Error("fetch failed")), /Не удалось получить историю/);
  const privateMessage = formatAnalysisFailure(new Error("upstream https://example.invalid/?api-key=fixturepass"));
  assert.doesNotMatch(privateMessage, /fixturepass|example\.invalid/);
});
