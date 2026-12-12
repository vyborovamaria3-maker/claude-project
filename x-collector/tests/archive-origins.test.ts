import { test } from "node:test";
import assert from "node:assert/strict";
import { originQuery, summarizeOrigins } from "../lib/archive/origins";

test("only explicit reposts share targets, preserving large decimal IDs", () => {
  assert.match(originQuery, /e.kind IN \('retweeted','reposted'\)/);
  const a = "9007199254740992", b = "9007199254740993";
  const r = summarizeOrigins([{ id:"1",targets:[a] }, { id:"2",targets:[a] },
    { id:"3",targets:[b] }, { id:a,targets:[] }]);
  assert.equal(r.explicitReposts, 3);
  assert.equal(r.distinctTargets, 2);
  assert.equal(r.repeatedReposts, 1);
  assert.equal(r.largestRepostGroup, 2);
  assert.equal(r.unknownOriginPosts, 1);
  assert.equal(r.independentConfirmations, null);
});

test("conflicting, malformed and self references stay unknown", () => {
  const r = summarizeOrigins([{id:"1",targets:["2","3"]},{id:"2",targets:["2"]},
    {id:"3",targets:["bad"]},{id:"4",targets:[]}]);
  assert.equal(r.invalidOrAmbiguousReferences, 3);
  assert.equal(r.unknownOriginPosts, 4);
  assert.equal(r.largestRepostGroup, null);
});

test("the extra row only indicates truncation", () => {
  const rows = Array.from({length:1000}, (_,i) => ({id:String(i+1),targets:[] as string[]}));
  assert.equal(summarizeOrigins(rows).truncated, false);
  const r = summarizeOrigins([...rows,{id:"1001",targets:["1"]}]);
  assert.equal(r.truncated, true);
  assert.equal(r.explicitReposts, 0);
});
