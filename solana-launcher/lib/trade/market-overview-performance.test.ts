import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { shouldRefreshMarketOverview, solQuoteCacheControl, solQuoteStatus } from "../market-quote";

type TradeDb = ReturnType<typeof import("./db")["getDb"]>;

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "potapoff-market-overview-"));
const previousDbPath = process.env.SOLANA_TRADE_DB_PATH;

let db: TradeDb;
let getMarketOverviewAggregate: typeof import("./db")["getMarketOverviewAggregate"];
let getMarketEventSeries: typeof import("./db")["getMarketEventSeries"];
let getNewWalletSeries: typeof import("./db")["getNewWalletSeries"];
let hasMarketEvents: typeof import("./db")["hasMarketEvents"];
let getTwitterSocialStats: typeof import("../twitterSocialStats")["getTwitterSocialStats"];
let getTokenTwitterSocialStats: typeof import("../twitterSocialStats")["getTokenTwitterSocialStats"];

beforeAll(async () => {
  process.env.SOLANA_TRADE_DB_PATH = path.join(tempDir, "trade.db");
  const tradeDb = await import("./db");
  const socialStats = await import("../twitterSocialStats");

  db = tradeDb.getDb();
  getMarketOverviewAggregate = tradeDb.getMarketOverviewAggregate;
  getMarketEventSeries = tradeDb.getMarketEventSeries;
  getNewWalletSeries = tradeDb.getNewWalletSeries;
  hasMarketEvents = tradeDb.hasMarketEvents;
  getTwitterSocialStats = socialStats.getTwitterSocialStats;
  getTokenTwitterSocialStats = socialStats.getTokenTwitterSocialStats;
});

afterAll(() => {
  const handles = globalThis as typeof globalThis & {
    __TRADE_DB__?: { open: boolean; close: () => void };
    __TRADE_DB_READONLY__?: { open: boolean; close: () => void };
  };
  if (handles.__TRADE_DB_READONLY__?.open) handles.__TRADE_DB_READONLY__.close();
  if (handles.__TRADE_DB__?.open) handles.__TRADE_DB__.close();
  delete handles.__TRADE_DB_READONLY__;
  delete handles.__TRADE_DB__;

  if (previousDbPath === undefined) delete process.env.SOLANA_TRADE_DB_PATH;
  else process.env.SOLANA_TRADE_DB_PATH = previousDbPath;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("market overview database performance", () => {
  it("calculates market metrics from one aggregate without changing migration attribution", () => {
    const now = Date.now();
    const insertEvent = db.prepare(
      `INSERT INTO market_events
        (event_id, kind, mint, trader, amount_sol, market_cap_sol, source, observed_at)
       VALUES (?, ?, ?, ?, ?, ?, 'test', ?)`
    );

    insertEvent.run("launch-1", "launch", "mint-1", null, 0, null, now - 5_000);
    insertEvent.run("migration-1", "migration", "mint-1", null, 0, null, now - 4_000);
    insertEvent.run("trade-migrated", "trade", "mint-1", "wallet-1", 5, 2, now - 3_000);
    insertEvent.run("trade-pre", "trade", "mint-2", "wallet-2", 3, 1, now - 2_000);
    insertEvent.run("trade-no-mint", "trade", null, "wallet-3", 7, 3, now - 1_000);

    const insertWallet = db.prepare(
      `INSERT INTO wallet_stats(address, first_seen, last_updated_at)
       VALUES (?, ?, ?)`
    );
    insertWallet.run("wallet-1", now - 5_000, now);
    insertWallet.run("wallet-2", now - 2_000, now);

    expect(hasMarketEvents()).toBe(true);
    expect(getMarketOverviewAggregate(now - 60_000)).toMatchObject({
      launched: 1,
      migrated: 1,
      totalVolumeSol: 15,
      beforeMigrationVolumeSol: 3,
      afterMigrationVolumeSol: 5,
      totalTraders: 3,
      beforeMigrationTraders: 1,
      afterMigrationTraders: 1,
      newWallets: 2,
      activeTokens: 2,
      avgMarketCapSol: 2,
      sampledMarketCaps: 3,
    });

    expect(getMarketEventSeries(now - 60_000, 60_000).length).toBeGreaterThan(0);
    expect(getNewWalletSeries(now - 60_000, 60_000).reduce((sum, point) => sum + point.wallets, 0)).toBe(2);
  });

  it("uses indexed recency paths and returns the documented Twitter series timestamp", () => {
    const now = Date.now();
    const insertDiscovery = db.prepare(
      `INSERT INTO twitter_social_discoveries
        (subject_type, handle, contract_address, source_query, discovered_at,
         account_created_at, is_memecoin, mentions_pumpfun)
       VALUES (?, ?, ?, 'test', ?, ?, ?, ?)`
    );

    insertDiscovery.run("account", "alpha", "mint-social", now - 30_000, now - 30_000, 1, 1);
    insertDiscovery.run("account", "beta", "mint-social", now - 20_000, now - 20_000, 0, 0);
    insertDiscovery.run("community", "group", null, now - 10_000, null, 0, 0);

    const stats = getTwitterSocialStats(now - 60_000, 60_000);
    expect(stats.totalAccounts).toBe(2);
    expect(stats.totalCommunities).toBe(1);
    expect(stats.accountsWithContracts).toBe(2);
    expect(stats.memecoinAccounts).toBe(1);
    expect(stats.pumpfunMentions).toBe(1);
    expect(stats.contractsFound).toBe(1);
    expect(stats.created7d).toBe(2);
    expect(stats.discovered7d).toBe(3);
    expect(stats.topContracts[0]?.accounts).toBe(2);
    expect(stats.recentDiscoveries).toHaveLength(3);
    expect(typeof stats.series[0]?.timestamp).toBe("number");
    expect("bucket" in (stats.series[0] ?? {})).toBe(false);

    expect(getTokenTwitterSocialStats("mint-social")).toMatchObject({
      mentions: 2,
      accounts: 2,
      memecoinAccounts: 1,
    });
  });

  it("creates the range and recency indexes used by the dashboard queries", () => {
    const names = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>)
        .map((row) => row.name)
    );

    expect(names.has("idx_market_events_observed_at")).toBe(true);
    expect(names.has("idx_market_events_migration_mint")).toBe(true);
    expect(names.has("idx_wallet_stats_first_seen")).toBe(true);
    expect(names.has("idx_twitter_social_discovered")).toBe(true);
    expect(names.has("idx_twitter_social_timeline")).toBe(true);
  });
});


describe("SOL quote provenance", () => {
  it("does not advertise estimated or stale conversions as publicly cacheable", () => {
    const now = 100_000;
    expect(solQuoteStatus(null, now)).toBe("estimated");
    expect(solQuoteStatus(101_000, now)).toBe("estimated");
    expect(solQuoteStatus(70_000, now)).toBe("stale");
    expect(solQuoteCacheControl(false, null, now)).toBe("no-store");
    expect(solQuoteCacheControl(false, 70_000, now)).toBe("no-store");
    expect(solQuoteCacheControl(false, 90_000, now)).toBe("public, max-age=20");
    expect(solQuoteCacheControl(true, 90_000, now)).toBe("no-store");
  });

  it("refreshes only visible, idle dashboards when quote or snapshot data expires", () => {
    const now = 100_000;
    const fresh = { meta: { updatedAt: 95_000, solPriceUpdatedAt: 90_000 } };

    expect(shouldRefreshMarketOverview(null, false, now, true)).toBe(true);
    expect(shouldRefreshMarketOverview(fresh, false, now, true)).toBe(false);
    expect(shouldRefreshMarketOverview(
      { meta: { updatedAt: 95_000 } }, false, now, true,
    )).toBe(true);
    expect(shouldRefreshMarketOverview(
      { meta: { updatedAt: 95_000, solPriceUpdatedAt: 69_999 } }, false, now, true,
    )).toBe(true);
    expect(shouldRefreshMarketOverview(
      { meta: { updatedAt: 70_000, solPriceUpdatedAt: 90_000 } }, false, now, true,
    )).toBe(true);
    expect(shouldRefreshMarketOverview(
      { meta: { updatedAt: 100_001, solPriceUpdatedAt: 90_000 } }, false, now, true,
    )).toBe(true);
    expect(shouldRefreshMarketOverview(fresh, true, now, true)).toBe(false);
    expect(shouldRefreshMarketOverview(
      { meta: { updatedAt: 70_000, solPriceUpdatedAt: 69_999 } }, false, now, false,
    )).toBe(false);
  });

});
