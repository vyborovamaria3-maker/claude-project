import test from "node:test";
import assert from "node:assert/strict";
import {validMint,tickerProof,searchQuery,classifyCard,resultFromObservation,OnePublicSearch} from "./public-reader.mjs";
const mint="E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump",now=Date.parse("2026-12-30T00:00:00Z");
const base={visibility:"public_guest_verified",id:"123",handle:"fixture",time:"2026-12-29T23:59:00Z"};
test("canonical mint and ticker proof must be bound, fresh and trusted",()=>{
 assert.ok(validMint(mint));assert.equal(validMint(mint+"x"),false);
 assert.equal(tickerProof({mint,provenance:"chain_verified_token_metadata",symbol:"zc",observedAt:now-1000},mint,now),"ZC");
 assert.equal(tickerProof({mint,provenance:"user_supplied",symbol:"ZC",observedAt:now},mint,now),null);
 assert.equal(tickerProof({mint,provenance:"chain_verified_token_metadata",symbol:"ZC",observedAt:now-86400001},mint,now),null);
 assert.equal(searchQuery(mint,null),'"'+mint+'"');assert.equal(searchQuery(mint,"ZC"),'"'+mint+'" OR $ZC');
 assert.throws(()=>searchQuery(mint,'ZC OR from:foo'));
});
test("literal exact boundary, ticker-only contextual and malformed rows rejected",()=>{
 assert.equal(classifyCard({...base,text:"call "+mint},""+mint,"ZC").kind,"exact_mint");
 assert.equal(classifyCard({...base,text:"A"+mint+"Z"},""+mint,"ZC"),null);
 assert.equal(classifyCard({...base,text:"$ZC hype"},""+mint,"ZC").kind,"ticker_context");
 assert.equal(classifyCard({...base,text:"$ZCother"},""+mint,"ZC"),null);
 assert.equal(classifyCard({...base,text:"$ZC"},""+mint,null),null);
 assert.equal(classifyCard({...base,visibility:"unknown",text:mint},mint,"ZC"),null);
 assert.equal(classifyCard({...base,handle:"../../bad",text:mint},mint,"ZC"),null);
});
test("auth marker alone does not mean zero; only explicit terminal empty does",()=>{
 const a={auth:true,http:200,cards:[]};assert.equal(resultFromObservation(a,mint,null,now).status,"inconclusive");
 assert.equal(resultFromObservation({...a,explicitEmpty:true},mint,null,now).status,"empty");
 assert.equal(resultFromObservation({...a,challenge:true,explicitEmpty:true},mint,null,now).status,"challenge");
 assert.equal(resultFromObservation({...a,auth:false,explicitEmpty:true},mint,null,now).status,"session_not_authorized");
 assert.equal(resultFromObservation({...a,http:429,rateLimited:true},mint,null,now).status,"rate_limited");
});
test("duplicate IDs dedupe, don't publish text or unrelated cards",()=>{
 const r=resultFromObservation({auth:true,http:200,cards:[{...base,text:mint},{...base,text:mint},{...base,id:"124",text:"$ZC hi"},{...base,id:"125",text:"other"}]},mint,"ZC",now);
 assert.equal(r.status,"evidence");assert.equal(r.rows.length,2);assert.equal(r.rows[1].kind,"ticker_context");assert.equal(r.rows[0].text,undefined);assert.equal(r.complete,false);
});
test("strict global one search, cache and cooldown no automatic retries",async()=>{
 let time=now,calls=0;const limiter=new OnePublicSearch(async({mint})=>{calls++;return resultFromObservation({auth:true,http:200,cards:[],explicitEmpty:true},mint,null,time);},()=>time);
 assert.equal((await limiter.get(mint,null)).code,200);assert.equal((await limiter.get(mint,null)).body.fromCache,true);
 assert.equal((await limiter.get("11111111111111111111111111111111",null)).code,429);assert.equal(calls,1);
 time+=121000;assert.equal((await limiter.get(mint,null)).code,200);assert.equal(calls,2);
});
