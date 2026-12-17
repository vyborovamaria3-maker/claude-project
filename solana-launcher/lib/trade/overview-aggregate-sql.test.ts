import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { MARKET_TRADE_AGGREGATE_SQL, SOCIAL_TOTALS_SQL } from "./overview-aggregate-sql";

describe("overview aggregate equivalence", () => {
  it("preserves historical migration membership, duplicate migrations, null mints and distinct traders", () => {
    const db = new Database(":memory:");
    try {
      db.exec("CREATE TABLE market_events(kind TEXT,mint TEXT,trader TEXT,amount_sol REAL,observed_at INTEGER)");
      const insert = db.prepare("INSERT INTO market_events VALUES (?,?,?,?,?)");
      for (const row of [
        ["migration","a",null,0,1], ["migration","a",null,0,2],
        ["migration",null,null,0,3], ["trade","a","u",2,100],
        ["trade","b","u",3,101], ["trade","b","u",4,102],
        ["trade",null,"v",5,103], ["trade","a",null,1,104],
        ["trade","b","old",100,1],
      ]) insert.run(...row);
      expect(db.prepare(MARKET_TRADE_AGGREGATE_SQL).get(100)).toEqual({
        totalVolumeSol:15,totalTraders:2,activeTokens:2,
        beforeMigrationVolumeSol:7,afterMigrationVolumeSol:3,
        beforeMigrationTraders:1,afterMigrationTraders:1,
      });
      expect(db.prepare(MARKET_TRADE_AGGREGATE_SQL).get(1000)).toEqual({
        totalVolumeSol:0,totalTraders:0,activeTokens:0,beforeMigrationVolumeSol:0,
        afterMigrationVolumeSol:0,beforeMigrationTraders:0,afterMigrationTraders:0,
      });
    } finally { db.close(); }
  });

  it("preserves independent social counts, null timestamps, empty contracts and duplicates", () => {
    const db = new Database(":memory:");
    try {
      db.exec("CREATE TABLE twitter_social_discoveries(subject_type TEXT,contract_address TEXT,is_memecoin INTEGER,mentions_pumpfun INTEGER,account_created_at INTEGER,discovered_at INTEGER)");
      const insert = db.prepare("INSERT INTO twitter_social_discoveries VALUES (?,?,?,?,?,?)");
      for (const row of [
        ["account","a",1,1,100,100],["account","a",0,1,80,100],
        ["community","b",1,0,null,80],["account","",1,0,20,20],
        ["account",null,0,0,null,100],
      ]) insert.run(...row);
      expect(db.prepare(SOCIAL_TOTALS_SQL).get(90,70,30,10,90,70)).toEqual({
        totalAccounts:4,totalCommunities:1,accountsWithContracts:2,memecoinAccounts:2,
        pumpfunMentions:2,contractsFound:2,createdToday:1,created7d:2,created30d:2,
        created365d:3,discoveredToday:3,discovered7d:4,
      });
      db.exec("DELETE FROM twitter_social_discoveries");
      expect(Object.values(db.prepare(SOCIAL_TOTALS_SQL).get(90,70,30,10,90,70) as object).every(value => value === 0)).toBe(true);
    } finally { db.close(); }
  });
});
