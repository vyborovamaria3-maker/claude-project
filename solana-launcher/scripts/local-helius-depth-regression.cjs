"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const {createPageCache,confirmedSwap}=require("./local-helius-evidence.cjs");
const {decodePreview,fetchBoundedPage,fetchLocalHeliusPreview}=require("./local-helius-preview.cjs");
const {depthConfig,depthInput,reserveDepth,readDepth}=require("./local-helius-depth.cjs");
const {singlePageStream}=require("./local-helius-stream.cjs");
const fixture=require("./fixtures/alchemy-saved-swaps.json");
const mint="DWvZqqQKR2GejFVoc2Vcywg2GKLkdTqpCzWhZ2sKpump",sol="So11111111111111111111111111111111111111112";
const env={LOCAL_ANALYSIS_PREVIEW_ENABLED:"1",LOCAL_PROVIDER_BRIDGE_URL:"http://read-provider-bridge:28999/",LOCAL_PROVIDER_BRIDGE_TOKEN:"fixture-only"};
const sample=(data=fixture,cursor=null)=>decodePreview({data,paginationToken:cursor},mint,100);
const nextTick=()=>new Promise(r=>setImmediate(r));
test("on saved chain transactions all proven settlements survive, with quote raw units, time, signature and no fake SOL or market price",()=>{
 const data=sample(),c=data.previewCoverage,seen=c.confirmedSwaps;
 assert.equal(c.verifiedSwapsTotal,10);assert.equal(seen.length,10);assert.equal(data.summary.totalTrades,9);assert.equal(data.trades.length,9);
 assert.equal(data.summary.uniqueWallets,new Set(seen.map(x=>x.trader)).size);assert.equal(data.summary.uniqueSolWallets,new Set(seen.filter(x=>x.quoteMint===sol).map(x=>x.trader)).size);
 assert.equal(new Set(seen.map(x=>x.signature)).size,10);assert.ok(seen.every((x,i)=>!i||seen[i-1].timestamp>=x.timestamp));
 const [other]=seen.filter(t=>t.status==="verified_other_quote_swap");
 assert.deepEqual([other.baseMint,other.quoteMint,other.side,other.baseAmountRaw,other.baseDecimals,other.quoteAmountRaw,other.quoteDecimals],
 [mint,"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v","sell","1042112752812",6,"25421658",6]);
 assert.equal(other.quoteAmount,25.421658);assert.equal(other.priceInQuote,other.quoteAmount/other.baseAmount);assert.ok(!("amountSol" in other)&&!("usd" in other));
 const onlyOther=sample(fixture.filter(t=>t.transaction?.signatures?.[0]===other.signature));assert.equal(onlyOther.summary.totalTrades,0);assert.equal(onlyOther.summary.uniqueSolWallets,0);assert.equal(onlyOther.summary.uniqueWallets,1);
 assert.ok(c.observedTransactions.some(x=>x.signature===other.signature&&x.status===other.status));assert.ok(!data.trades.some(x=>x.sig===other.signature));
 assert.ok(seen.filter(x=>x.quoteMint===sol).every(x=>x.status==="verified_sol_swap"));assert.equal(data.summary.totalVolumeUsd,null);assert.deepEqual(data.wallets,[]);assert.ok(data.truncated);
});
test("no rows invented for spoofed event, malformed or duplicate transactions",()=>{
 const spoof=structuredClone(fixture[0]);spoof.meta.logMessages=[];
 const c=sample([spoof,spoof,{}]).previewCoverage;assert.equal(c.confirmedSwaps.length,0);assert.equal(c.verifiedSwapsTotal,0);assert.equal(c.malformedRows,2);assert.equal(c.unsupportedRows,1);
});
test("canonical explicit public settlement validation rejects mismatched signer, missing raw units & wrong scale",()=>{
 const x=sample().previewCoverage.confirmedSwaps[0],tx={signature:x.signature,timestamp:x.timestamp,slot:x.slot};
 const t={...x,type:x.side,amountTokens:x.baseAmount,quoteAmount:x.quoteAmount,source:"alchemy",amountSol:x.quoteMint===sol?x.quoteAmount:0,priceSol:x.quoteMint===sol?x.priceInQuote:0};
 assert.ok(confirmedSwap(t,tx,mint));for(const bad of [{signature:"x"},{trader:"not-address"},{quoteAmountRaw:"0"},{quoteDecimals:-1},{baseAmountRaw:"garbage"},{quoteAmount:NaN},{quoteMint:mint}])assert.equal(confirmedSwap({...t,...bad},tx,mint),null);
});
test("cache single flight, isolated cancelled subscriber, per-mint separation, TTL and no failure cache",async()=>{
 let time=0,count=0,resolve;const cache=createPageCache({clock:()=>time,ttlMs:20});const first=new AbortController(),second=new AbortController();
 const loader=s=>{count++;assert.equal(s.aborted,false);return new Promise(r=>resolve=r)};
 const a=cache.read("A",loader,first.signal),b=cache.read("A",loader,second.signal);await nextTick();first.abort();await assert.rejects(a);
 resolve(123);assert.deepEqual(await b,{value:123,state:"joined"});assert.deepEqual(await cache.read("A",()=>999),{value:123,state:"hit"});
 assert.deepEqual(await cache.read("B",()=>77),{value:77,state:"miss"});assert.equal(count,1);
 time=21;await assert.rejects(cache.read("A",()=>{throw Error("broken")}));assert.deepEqual(await cache.read("A",()=>42),{value:42,state:"miss"});
});
test("cancelling the final subscriber aborts the upstream, cannot warm stale data or displace newer inflight",async()=>{
 let sig,finish;const cache=createPageCache();const a=new AbortController();
 const out=cache.read("A",s=>{sig=s;return new Promise(r=>finish=r)},a.signal);await nextTick();a.abort();await assert.rejects(out);assert.ok(sig.aborted);
 assert.equal((await cache.read("A",()=>2)).value,2);finish(1);await nextTick();assert.equal((await cache.read("A",()=>3)).value,2);
});
test("one explicit cursor request; no retry/more pages as a side effect of the ordinary first page; exact cursor and fixed limit",async()=>{
 const bodies=[];const opts={env,limit:100,pageCache:createPageCache(),fetchImpl:async(_url,init)=>{const b=JSON.parse(init.body);bodies.push(b);return {ok:true,json:async()=>({result:{data:fixture,paginationToken:bodies.length===1?"456:7":null}})}}};
 const x=await fetchLocalHeliusPreview(mint,opts);const y=await fetchLocalHeliusPreview(mint,opts);assert.equal(bodies.length,1);assert.equal(x.previewCoverage.cacheState,"miss");assert.equal(y.previewCoverage.cacheState,"hit");
 await fetchBoundedPage(mint,{...opts,cursor:"456:7"});assert.equal(bodies.length,2);assert.equal(bodies[1].params[1].limit,100);assert.equal(bodies[1].params[1].paginationToken,"456:7");
 await assert.rejects(fetchBoundedPage(mint,{...opts,cursor:"bad"}),/cursor/);assert.equal(bodies.length,2);
});
test("deep mode disabled without explicit operator cap and user credit ceiling; no outbound calls",()=>{
 const p=path.join(os.tmpdir(),"helius-depth-budget.sqlite"),safe={LOCAL_ANALYSIS_DEPTH_ENABLED:"1",LOCAL_ANALYSIS_DEPTH_MAX_PAGES:"10",LOCAL_ANALYSIS_DEPTH_USER_DAILY_ESTIMATE:"100",LOCAL_ANALYSIS_DEPTH_LEDGER_PATH:p};
 assert.equal(depthConfig({}),null);assert.equal(depthConfig({...safe,LOCAL_ANALYSIS_DEPTH_MAX_PAGES:"11"}),null);
 assert.equal(depthConfig({...safe,LOCAL_ANALYSIS_DEPTH_LEDGER_PATH:"token.db"}),null);const cfg=depthConfig(safe);
 for(const v of [{mint,pages:11,creditLimit:110},{mint,pages:10,creditLimit:9},{mint,pages:10,creditLimit:100,endpoint:"extra"}])assert.throws(()=>depthInput(v,cfg));
 assert.equal(depthInput({mint,pages:10,creditLimit:100},cfg).creditLimit,100);
});
test("SQLite receipt and account budget persist across connections; across fresh tokens the same canonical principal cannot spend more; prior-day rollover",()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"helius-depth-test-")),dbPath=path.join(dir,"helius-depth-budget.sqlite");
 const open=p=>new (require("node:sqlite").DatabaseSync)(p);
 const principal="10000000-0000-4000-8000-000000000001",now=Date.UTC(2026,1,1);
 const a={dbPath,principal,now,receipt:"20000000-0000-4000-8000-000000000001",mint,pages:10,userDaily:100,open};
 try{assert.equal(reserveDepth(a),100);assert.throws(()=>reserveDepth(a),e=>e.status===409);assert.throws(()=>reserveDepth({...a,receipt:"20000000-0000-4000-8000-000000000002"}),e=>e.status===429);
 assert.equal(reserveDepth({...a,now:now+86400000,receipt:"20000000-0000-4000-8000-000000000003"}),100);
 assert.throws(()=>reserveDepth({...a,open:()=>{throw Error("no volume")}}),e=>e.status===503);}finally{if(fs.existsSync(dbPath))fs.unlinkSync(dbPath);fs.rmdirSync(dir);}
});
test("overlap de-duplicated, baseline row retained; exhaustive address cursor never implies complete token history; receipt <= 100 estimated credits",async()=>{
 const pack=(n,data,next)=>({payload:sample(data,next),nextCursor:next,cacheState:n===1?"hit":"miss"});const q=[];
 const r=await readDepth({mint,pages:10,readPage:async(_m,{cursor})=>{q.push(cursor);return q.length===1?pack(1,fixture.slice(0,6),"20:1"):pack(2,fixture.slice(5),null)}});
 assert.equal(q.length,2);assert.equal(r.recordsRead,11);assert.equal(r.uniqueObservedTransactions,10);assert.equal(r.confirmedSwaps.length,10);assert.equal(r.historyComplete,false);assert.equal(r.stopReason,"provider_cursor_exhausted");assert.equal(r.cachedOrJoinedPages,1);
});
test("retains first page on rate/budget denial, repeated cursor, timeout or cancellation; never retries or scans past budget",async()=>{
 const page=(i,next,data=fixture)=>({payload:sample(data,next),nextCursor:next,cacheState:"miss"});let n=0;
 const r=await readDepth({mint,pages:3,readPage:async()=>{if(++n===1)return page(1,"20:1");throw Error("Helius preview HTTP 429")}});
 assert.equal(r.pagesRead,1);assert.equal(r.confirmedSwaps.length,10);assert.equal(r.stopReason,"rate_or_budget");assert.equal(n,2);
 const same=await readDepth({mint,pages:3,readPage:async()=>page(1,"20:1")});assert.equal(same.stopReason,"repeated_cursor");
 const abort=new AbortController();let calls=0;const stopped=await readDepth({mint,pages:2,signal:abort.signal,readPage:async()=>{calls++;abort.abort();return page(1,"20:1")}});
 assert.equal(calls,1);assert.equal(stopped.stopReason,"cancelled");assert.equal(stopped.pagesRead,1);
 let pages=0;const capped=await readDepth({mint,pages:2,readPage:async()=>page(++pages,pages+":1",[fixture[pages-1]])});assert.equal(capped.pagesRead,2);assert.equal(capped.stopReason,"page_limit");assert.ok(capped.providerHasMore);
});
test("HTTP NDJSON first progress arrives before delayed evidence; campaign work bounded; sensitive upstream errors are not reflected",async()=>{
 let finish;const parsed=s=>JSON.parse(new TextDecoder().decode(s));
 const stream=singlePageStream(mint,{readCampaigns:()=>new Promise(()=>{}),campaignMs:2,load:()=>new Promise(r=>finish=r)});
 const rr=stream.body.getReader(),ev=await rr.read();assert.equal(parsed(ev.value).type,"progress");finish(sample());
 const final=parsed((await rr.read()).value);assert.equal(final.type,"final");assert.equal(final.previewCoverage.verifiedSwapsTotal,10);assert.equal(final.campaignAssessment.available,false);assert.ok((await rr.read()).done);
 const bad=await singlePageStream(mint,{readCampaigns:()=>null,load:async()=>{throw Error("https://example.invalid/?api-key=fake-secret")}}).text();
 assert.ok(!bad.includes("fake-secret")&&bad.includes("preview unavailable"));
});

