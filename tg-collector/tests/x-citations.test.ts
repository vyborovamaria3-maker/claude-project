import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { linkedStatuses, queryTelegramCitations } from "../src/analytics/x-citations.js";

test("visible X URLs only, deduped within a message", () => {
  assert.deepEqual(linkedStatuses("https://x.com/user/status/9007199254740993?s=1 " +
    "(https://twitter.com/i/web/status/9007199254740993) https://mobile.twitter.com/a/status/23/photo/1"),
    ["9007199254740993","23"]);
  assert.deepEqual(linkedStatuses("https://x.com.evil/a/status/123 https://x.com/a/status/99oops " +
    "https://example.com/?url=https://x.com/a/status/9 @name https://x.com/a/status/0"), []);
});

test("citation export limits the sample and emits no raw message bodies", async () => {
  const mint = "11111111111111111111111111111111";
  const client = {async query(sql:string, params:unknown[]) {
    assert.equal(params[1],mint);
    assert.match(sql,/m.deleted_at IS NULL/);
    assert.match(sql,/tm.resolution_status='confirmed'/);
    return {rows:[{text:"private https://x.com/u/status/42"}, ...Array(999).fill({text:null}),
      {text:"https://x.com/u/status/44"}]};
  }} as unknown as Pick<PoolClient,"query">;
  const result=await queryTelegramCitations(client,"1",mint);
  assert.equal(result.truncated,true);
  assert.equal(result.sampledMessages,1000);
  assert.deepEqual(result.links,[["42"]]);
  assert.ok(!JSON.stringify(result).includes("private"));
  await assert.rejects(queryTelegramCitations(client,"1","bad"),/Invalid Solana/);
});
