import assert from "node:assert/strict";
import { test } from "node:test";
import { readXArchive, X_ARCHIVE_SQL } from "../lib/trade/x-archive-evidence.mjs";
const mint = "GZLedPsSecb4Jgxy1V7qPP6FQLioRr7VXS3Fd2bbpump";
const row = { tweet_id:"123456789", handle:"public_author", posted_at:"1700000000000", first_seen_at:"1700000010000", linked_at:"1700000020000", views:"42", likes:"0", retweets:null, replies:"3", match_method:"exact_mint", match_level:"exact", confidence:"1", text:"must not be exposed", evidence:{secret:"never exposed"}, cookie:"never exposed" };
test("exact bound query and historical provenance", async () => {
  const db={query:async(sql,params)=>{assert.equal(sql,X_ARCHIVE_SQL);assert.deepEqual(params,[mint,2]);assert.match(sql,/WHERE l\.mint = \$1/);assert.match(sql,/LIMIT \$2/);assert.doesNotMatch(sql,/\btext\b|\bevidence\b|cookie|session|INSERT|UPDATE|DELETE|SELECT \*/i);return {rows:[row,{...row,tweet_id:"123456790"}]};}};
  const r=await readXArchive(db,mint,1);
  assert.equal(r.sampleCount,1);assert.equal(r.truncated,true);assert.equal(r.live,false);assert.equal(r.riskClassificationAvailable,false);assert.equal(r.complete,false);
  assert.equal(r.records[0].views,42);assert.equal(r.records[0].likes,0);assert.equal(r.records[0].reposts,null);assert.equal(r.records[0].publicUrl,"https://x.com/i/web/status/123456789");
  assert.doesNotMatch(JSON.stringify(r),/must not be exposed|never exposed|auth_token/i);
});
test("no rows is partial archive observation, not live absence",async()=>{const r=await readXArchive({query:async()=>({rows:[]})},mint);assert.deepEqual(r.records,[]);assert.equal(r.newestObservedAt,null);assert.equal(r.complete,false);assert.equal(r.live,false);});
test("invalid inputs rejected before query",async()=>{const db={query:async()=>{throw new Error("must not query")}};await assert.rejects(readXArchive(db,"bad",1),/invalid_mint/);for(const n of [0,21,1.5,NaN])await assert.rejects(readXArchive(db,mint,n),/invalid_limit/);});
test("invalid row / unbounded response fails closed",async()=>{await assert.rejects(readXArchive({query:async()=>({rows:[{...row,tweet_id:"<script>"}]})},mint),/invalid_archive_row/);await assert.rejects(readXArchive({query:async()=>({rows:[row,row,row]})},mint,1),/invalid_archive_response/);});
test("missing metrics and timestamps are null, not zero or current",async()=>{const r=await readXArchive({query:async()=>({rows:[{tweet_id:"52",handle:"<bad>",views:null,likes:"9007199254740992",retweets:"-1",replies:undefined,posted_at:null,first_seen_at:0,confidence:2}]})},mint);const e=r.records[0];assert.equal(e.handle,null);assert.equal(e.postedAt,null);assert.equal(e.firstSeenAt,null);assert.equal(e.views,null);assert.equal(e.likes,null);assert.equal(e.reposts,null);assert.equal(e.replies,null);assert.equal(e.confidence,null);});
