import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { syncMessageTokenCandidates } from "../src/analytics/token-intelligence.js";

async function record(message: string, removed: string[] = []) {
  const calls: { sql: string; args: unknown[] }[] = [];
  const tx = { async query(sql:string, args:unknown[]) {
    calls.push({sql, args});
    if (sql.includes("DELETE FROM tg_ticker_mentions") && /RETURNING ticker/.test(sql)) {
      return {rows: removed.map(ticker => ({ticker}))};
    }
    if (sql.includes("INSERT INTO tg_copy_clusters")) return {rows:[{id:"7"}]};
    return {rows:[]};
  }} as unknown as PoolClient;
  await syncMessageTokenCandidates(tx, "123", {id:456, message, date:1700000000}, []);
  return calls;
}

test("ticker writes are bounded per message and retain distinct cashtags", async () => {
  const text = " This fixed description is long enough to make this a copy cluster.";
  const small = await record("$AAA" + text);
  const tags = Array.from({length:50}, (_,i) => "T" + i);
  const big = await record(tags.map(tag => "$" + tag).join(" ") + " $t1" + text);
  assert.equal(big.length, small.length);
  for (const table of ["tg_token_candidates","tg_ticker_mentions","tg_ticker_registry","tg_message_similarity"]) {
    assert.equal(big.filter(c => c.sql.includes("INSERT INTO " + table)).length, 1, table);
  }
  const insert = big.find(c => c.sql.includes("INSERT INTO tg_ticker_mentions"));
  assert.deepEqual(insert?.args.find(Array.isArray), tags.sort());
});

test("an edit removing the last cashtag still refreshes its previous registry count", async () => {
  const calls = await record("plain", ["OLD"]);
  assert.ok(!calls.some(c => c.sql.includes("INSERT INTO tg_ticker_registry")));
  const update = calls.find(c => c.sql.includes("UPDATE tg_ticker_registry"));
  assert.ok(update);
  assert.ok(update.args.some(arg => Array.isArray(arg) && arg.includes("OLD")));
});

test("replacing cashtags refreshes both old and new counts in the same transaction", async () => {
  const calls = await record("$NEW $new", ["OLD"]);
  const updates = calls.filter(c => c.sql.includes("UPDATE tg_ticker_registry"));
  assert.equal(updates.length, 1);
  assert.ok(updates[0].args.some(arg => Array.isArray(arg) && arg.includes("OLD") && arg.includes("NEW")));
});
