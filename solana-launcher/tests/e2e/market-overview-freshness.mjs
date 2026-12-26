import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE_URL = process.env.BASE_URL || "http://127.0.0.1:3000";
const initialTime = Date.now();

function marketFixture(timestamp) {
  const point = { timestamp, value: 4 };
  return {
    launched: { total: 4, trend: [point] },
    migrated: { total: 2, share: 50, trend: [point] },
    volume: { totalSol: 12, beforeMigration: 5, afterMigration: 7, trend: [point] },
    traders: { total: 8, beforeMigration: 3, afterMigration: 5, trend: [point] },
    newWallets: { total: 2, trend: [point] },
    botFees: { totalSol: 0, beforeMigration: 0, afterMigration: 0, trend: [point] },
    marketCap: { avgUsd: 0, avgSol: 0, trend: [point] },
    activeTokens: { total: 4, trend: [point] },
    twitterSocial: {
      totalAccounts: 0,
      totalCommunities: 0,
      accountsWithContracts: 0,
      memecoinAccounts: 0,
      pumpfunMentions: 0,
      contractsFound: 0,
      createdToday: 0,
      created7d: 0,
      created30d: 0,
      created365d: 0,
      discoveredToday: 0,
      discovered7d: 0,
      discoveryVelocity7d: 0,
      topContracts: [],
      recentDiscoveries: [],
      series: [],
    },
    meta: {
      source: "sqlite",
      fallback: false,
      reason: null,
      updatedAt: timestamp,
      solPriceUsd: 150,
      solPriceUpdatedAt: timestamp,
      sampledMarketCaps: 0,
      bitqueryConfigured: false,
      collectorConfigured: false,
    },
  };
}

const trendsFixture = {
  updatedAt: initialTime,
  categories: { world: [], crypto: [], solana: [] },
  hotKeywords: [],
  hotTickers: [],
  memecoins: {
    topGainers: [],
    topVolume: [],
    solanaMemes: [],
    narratives: [],
    fearGreed: null,
    totalMemeVolume24h: 0,
    dominantNarrative: null,
    momentumShift: "neutral",
  },
};

const browser = await chromium.launch({ headless: true });
try {
  // Service Worker fetches bypass page.route and can replace our quote fixtures
  // with real fallback data. Keep this mocked API scenario isolated, as in the
  // checkout and SearchBar browser tests.
  const page = await browser.newPage({ serviceWorkers: "block" });
  await page.clock.install({ time: new Date(initialTime) });
  let marketRequests = 0;
  let releaseSecondResponse;
  let notifySecondRequest;
  const secondResponseGate = new Promise(resolve => { releaseSecondResponse = resolve; });
  const secondRequestSeen = new Promise(resolve => { notifySecondRequest = resolve; });

  await page.route(url => url.pathname === "/api/market-overview", async route => {
    marketRequests += 1;
    const timestamp = marketRequests === 1 ? initialTime : initialTime + 31_000;
    if (marketRequests === 2) {
      notifySecondRequest();
      await secondResponseGate;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "Cache-Control": "no-store" },
      body: JSON.stringify(marketFixture(timestamp)),
    });
  });
  await page.route(url => url.pathname === "/api/x-analysis/trends", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(trendsFixture),
  }));

  await page.goto(BASE_URL + "/market-overview", { waitUntil: "domcontentloaded" });
  await page.getByText("Обзор рынка", { exact: true }).waitFor({ state: "visible" });
  await page.getByText("local", { exact: true }).waitFor({ state: "visible" });
  await page.getByText("Курс SOL устарел — конвертация приблизительная")
    .waitFor({ state: "hidden" });
  assert.equal(marketRequests, 1, "Initial market snapshot should be fetched once");

  await page.clock.fastForward(31_000);
  await Promise.race([
    secondRequestSeen,
    new Promise((_, reject) => setTimeout(() => reject(new Error("Market quote did not trigger a refresh")), 10_000)),
  ]);
  await page.getByText("Курс SOL устарел — конвертация приблизительная")
    .waitFor({ state: "visible" });
  assert.equal(marketRequests, 2, "An expired SOL quote must trigger a browser refresh");

  releaseSecondResponse();
  await page.getByText("Курс SOL устарел — конвертация приблизительная")
    .waitFor({ state: "hidden" });
  assert.equal(marketRequests, 2, "A fresh quote must stop unnecessary refreshes");

  await page.close();
  console.log("Market Overview quote freshness browser regression passed");
} finally {
  await browser.close();
}
