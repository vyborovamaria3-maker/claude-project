import "./command-center.test.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ANALYSIS_TABS, normalizeAnalysisTab, unifiedAnalysisTarget, shouldAutoAnalyze, isValidAnalysisMint, summarizeKolRows } from "../lib/trade/unified-analysis-state.ts";
import { beginAnalysisRequest } from "../lib/trade/analysis-client-state.ts";
const mint = "So11111111111111111111111111111111111111112";
const other = "GZLedPsSecb4Jgxy1V7qPP6FQLioRr7VXS3Fd2bbpump";
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("exact restored six internal modes and stable URL with mint + tab", () => {
  assert.deepEqual(ANALYSIS_TABS.map(t => [t.id,t.label]), [
    ["overview","Обзор"], ["blockchain","Блокчейн"], ["telegram","Telegram"],
    ["twitter","X / Twitter"], ["kols","KOLs / Smart Money"], ["ai","AI / EE"],
  ]);
  assert.equal(normalizeAnalysisTab("unexpected"),"overview");
  for (const { id } of ANALYSIS_TABS) {
    const url = new URL(unifiedAnalysisTarget(mint,id,"?tab=overview&source=test&mint=old"), "https://local.invalid");
    assert.equal(url.pathname,"/trade/analysis");
    assert.equal(url.searchParams.get("mint"),mint);
    assert.deepEqual(url.searchParams.getAll("tab"),[id]);
    assert.equal(url.searchParams.get("source"),"test");
  }
  assert.equal(new URL(unifiedAnalysisTarget(" ", "ai", "mint=old"), "https://local.invalid").searchParams.has("mint"), false);
  assert.ok(isValidAnalysisMint(mint));
  assert.equal(isValidAnalysisMint("invalid"), false);
});
test("switching tabs creates no new request ownership; only a new mint supersedes", () => {
  const request = beginAnalysisRequest(null,mint);
  assert.ok(request);
  for (const {id} of ANALYSIS_TABS) {
    const url = unifiedAnalysisTarget(mint,id);
    assert.match(url, /tab=/);
    assert.equal(beginAnalysisRequest(request,mint),null);
    assert.equal(request.controller.signal.aborted,false);
  }
  assert.ok(beginAnalysisRequest(request,other));
  assert.equal(request.controller.signal.aborted,true);
  assert.equal(shouldAutoAnalyze("telegram"),false);
  assert.equal(shouldAutoAnalyze("twitter"),false);
  assert.equal(shouldAutoAnalyze("ai"),false);
  assert.equal(shouldAutoAnalyze("kols"),false);
  assert.equal(shouldAutoAnalyze("overview"),true);
  assert.equal(shouldAutoAnalyze("blockchain"),true);
});
test("GMGN absent or partial coverage never implies zero or known net", () => {
  assert.deepEqual(summarizeKolRows([],false),{count:null,wallets:null,net:null});
  assert.deepEqual(summarizeKolRows([],true),{count:0,wallets:0,net:0});
  assert.deepEqual(summarizeKolRows([{maker:"a",side:"buy",amountUsd:5}],false),{count:1,wallets:null,net:null});
  assert.deepEqual(summarizeKolRows([{maker:"unknown",side:"buy",amountUsd:null}],true),{count:1,wallets:null,net:null});
  assert.deepEqual(summarizeKolRows([{maker:"a",side:"buy",amountUsd:5},{maker:"a",side:"sell",amountUsd:2}],true),{count:2,wallets:1,net:3});
});
test("entry source maintains one search/stream, shallow tab mutation and mint-scoped persistent panels", () => {
  const page = read("app/trade/analysis/page.tsx");
  const parts = read("app/trade/analysis/UnifiedAnalysisPanels.tsx");
  const nav = page.slice(page.indexOf("const changeTab ="),page.indexOf("// Handle explicit links"));
  assert.equal((page.match(/<SearchBar\b/g)||[]).length,1);
  assert.equal((page.match(/\/api\/trade\/analyze-stream\?/g)||[]).length,1);
  assert.match(nav,/window\.history\.replaceState/);
  assert.doesNotMatch(nav,/runAnalysis|fetch\(|router\./);
  assert.doesNotMatch(page,/router\.replace|key=\{activeTab/);
  assert.match(page,/key=\{mint\}\s+mint=\{mint\}\s+activeTab=\{activeTab\}/);
  assert.match(parts,/showBottomTabs=\{false\}/);
  assert.equal((parts.match(/<SocialIntelligencePanel\b/g)||[]).length,1);
  assert.match(parts,/embedded=\{\{ mint, view: "ai", chain: data\?\.previewCoverage \? null : data, chainPreview: data\?\.previewCoverage \? \{ mint: data\.mint, coverage: data\.previewCoverage, summary: data\.summary, fetchedAt: data\.fetchedAt \} : null, chainLoading: analysisLoading \}\}/);
  assert.match(parts,/sourceOverride=\{kol\.data\}/);
  assert.match(parts,/shared=\{kol\}/);
  assert.match(parts,/activeTab==="ai" && <section/);
  assert.match(parts,/requestOnly=\{true\}/);
  assert.match(page,/if \(explicit && sourceCoordinator\.isPending\(m\)\)/);
  assert.match(page,/if \(explicit\) sourceCoordinator\.start\(m,requestId,refresh\)/);
  assert.doesNotMatch(parts,/fetch\(/);
  assert.equal((parts.match(/<XIntelligencePanel\b/g)||[]).length,1);
  assert.match(parts,/archive=\{sources\.slots\.twitter\} dossier=\{sources\.slots\.twitterDossier\}/);
  assert.match(parts,/archive=\{sources\.slots\.telegramArchive\} live=\{sources\.slots\.telegramLive\}/);
  assert.match(parts,/preferInitialData/);
  assert.match(parts,/DevForensicsTab mint=\{mint\}/);
  assert.match(parts,/RequestPanel title="AI-анализ блокчейна"/);
});
test("on-demand security flag, legacy endpoints and verified evidence are preserved", () => {
  const panel = read("components/trade/SocialIntelligencePanel.tsx");
  const layout = read("app/trade/analysis/layout.tsx");
  const social = read("app/trade/analysis/social/page.tsx");
  const evidence = read("components/trade/ForensicEvidencePanel.tsx");
  assert.doesNotMatch(layout,/tabsShared\.listClassName|On-chain · оценка/);
  assert.match(layout,/INTELLIGENCE_AI_ON_DEMAND_ENABLED === "true"/);
  assert.match(social,/requestOnly=\{process\.env\.INTELLIGENCE_AI_ON_DEMAND_ENABLED === "true"\}/);
  assert.doesNotMatch(panel,/if \(!requestOnly && initialMint|void run\(initialMint\)/);
  assert.match(panel,/embeddedMint \? Promise\.resolve\(embeddedChain\) : readChainStream/);
  assert.match(panel,/!embeddedMint && <Field label="Solana mint \/ CA"/);
  assert.match(panel,/if \(!embeddedMint\) \{/);
  assert.doesNotMatch(panel,/router\.replace/);
  assert.match(panel,/if\(requestOnly\)\{[\s\S]*?body:JSON\.stringify\(\{mint:contract\}\)[\s\S]*?return;/);
  assert.match(evidence,/\/api\/blockchain\/evidence\?/);
  assert.match(evidence,/p\.status==="verified"&&p\.coverageComplete\?display\(p\.totalRealizedPnlSol\):"Неизвестно"/);
  assert.match(read("app/trade/analysis/evidence/page.tsx"),/<ForensicEvidencePanel \/>/);
});
