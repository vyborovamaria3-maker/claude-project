import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { replaceCurrentTweetEntities } from "../src/intelligence/entities/processor";

function recorder() {
  const calls: { sql: string; params: unknown[] }[] = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      calls.push({ sql, params });
      return { rows: [], rowCount: 0 };
    },
  } as unknown as PoolClient;
  return { client, calls };
}

test("replayed and rejected revisions never touch the current entity set", async () => {
  const { client, calls } = recorder();
  const tweets = [{ id: "1", text: "$STALE" }, { id: "2", text: null }];
  await replaceCurrentTweetEntities(client, tweets, new Set());
  assert.equal(calls.length, 0);
  await replaceCurrentTweetEntities(client, tweets, new Set(["2"]));
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /DELETE FROM tweet_entities/);
  assert.deepEqual(calls[0].params, [["2"]]);
});

test("one entity replacement per accepted chunk, with exact string IDs and positions", async () => {
  const { client, calls } = recorder();
  const tweets = Array.from({length:200}, (_, i) => ({
    id: String(1800000000000000000n + BigInt(i)), text: "$SOL @alice $SOL",
  }));
  const accepted = tweets.slice(1).map(t => t.id);
  await replaceCurrentTweetEntities(client, tweets, new Set(accepted));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].params, [accepted]);
  assert.match(calls[1].sql, /INSERT INTO tweet_entities/);
  const rows = JSON.parse(String(calls[1].params[0]));
  assert.equal(rows.length, 398);
  assert.deepEqual(rows.slice(0, 2), [
    { tweet_id:accepted[0], entity_type:"TOKEN", value:"SOL", pos:0, confidence:0.95 },
    { tweet_id:accepted[0], entity_type:"MENTION", value:"alice", pos:5, confidence:0.9 },
  ]);
  assert.equal(rows.at(-1).tweet_id, accepted.at(-1));
});

test("entity insertion failure reaches the caller for transaction rollback", async () => {
  const client = { async query(sql:string) {
    if (sql.includes("INSERT")) throw new Error("fixture insert error");
    return { rows:[], rowCount:0 };
  }} as unknown as PoolClient;
  await assert.rejects(replaceCurrentTweetEntities(client, [{id:"1",text:"$SOL"}], new Set(["1"])),
    /fixture insert error/);
});
