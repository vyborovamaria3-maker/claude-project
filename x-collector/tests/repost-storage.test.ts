import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { storePage } from "../lib/archive/store";

test("archive keeps references from both dialects even with duplicate included posts", async () => {
  const post = {id:"101",text:"example",created_at:"2026-01-01T00:00:00Z"};
  const captured: unknown[] = [];
  const client = {async query(sql:string,args:unknown[]) {
    if (sql.includes("INSERT INTO archive_edges")) captured.push(...JSON.parse(String(args[0])));
    return {rows:[]};
  }} as unknown as PoolClient;
  const count = await storePage(client,"source",{
    data:[{...post,referenced_posts:[],referenced_tweets:[{type:"retweeted",id:"99"}]}],
    includes:{posts:[{...post,referenced_posts:[{type:"reposted",id:"98"}]}]},
  },{hash:"fixture",path:"fixture"},new Date("2026-01-02T00:00:00Z"),null);
  assert.equal(count,1);
  assert.deepEqual(captured,[
    {id:"101",target:"99",kind:"retweeted"},
    {id:"101",target:"98",kind:"reposted"},
  ]);
});
