import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {UnifiedSourceCoordinator,sourceStatusText} from "../lib/trade/unified-source-coordinator.ts";
import "./telegram-dossier-ui.test.mjs";
import "./x-dossier-ui.test.mjs";
import "./x-dossier-ssr.test.mjs";
import {xDossierFixture} from "./x-dossier-fixture.mjs";
import "./telegram-dossier-ssr.test.mjs";
import {telegramDossierFixture} from "./telegram-dossier-fixture.mjs";
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const mint="E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump",second="So11111111111111111111111111111111111111112";
const firstId="a0000000-0000-4000-8000-000000000001",nextId="a0000000-0000-4000-8000-000000000002",thirdId="a0000000-0000-4000-8000-000000000003";
const flush=()=>new Promise(resolve=>setImmediate(resolve));
let now=1000,updates=[],calls=[],pending=new Map();
const names=["telegramArchive","telegramDossier","telegramLive","twitter","twitterDossier","twitterLive","kol"];
const loaders=Object.fromEntries(names.map(name=>[name,ctx=>new Promise(resolve=>{
 calls.push({name,ctx});pending.set(ctx.requestId+":"+name,resolve);
})]));
const coordinator=new UnifiedSourceCoordinator(loaders,state=>updates.push(state),{ttlMs:10000,maxMints:3,timeoutMs:{},now:()=>now});
const phase=(name)=>updates.at(-1).slots[name].phase;
const resolve=(id,name,result)=>pending.get(id+":"+name)(result);
coordinator.start(mint,firstId);assert.equal(calls.length,7);assert.ok(names.every(name=>phase(name)==="loading"));
coordinator.start(mint,nextId);assert.equal(calls.length,7,"rapid same-mint click deduplicated");
resolve(firstId,"twitter",{phase:"partial",data:{sampleCount:1}});await flush();
assert.equal(phase("twitter"),"partial");assert.equal(phase("telegramLive"),"loading");
assert.equal(coordinator.cached(mint).slots.twitter.data.sampleCount,1,"first response cached before other sources settle");
resolve(firstId,"telegramArchive",{phase:"empty",data:{posts:[]}});await flush();
resolve(firstId,"telegramDossier",{phase:"partial",data:{posts:[]}});await flush();
resolve(firstId,"twitterDossier",{phase:"partial",data:{posts:[]}});await flush();
resolve(firstId,"twitterLive",{phase:"unavailable",data:null,reason:"unavailable"});await flush();
resolve(firstId,"kol",{phase:"unavailable",data:null,reason:"unavailable"});await flush();
resolve(firstId,"telegramLive",{phase:"busy",data:null,reason:"busy",retryAfterMs:5000});await flush();
assert.equal(phase("telegramArchive"),"empty");assert.equal(phase("kol"),"unavailable");assert.equal(phase("telegramLive"),"busy");
assert.ok(sourceStatusText(updates.at(-1).slots.telegramArchive).includes("не означает"));
assert.equal(coordinator.isPending(mint),false);
now+=500;
coordinator.start(mint,nextId,true);assert.equal(calls.filter(c=>c.ctx.requestId===nextId).length,6,"force respects 429 cooldown");
assert.equal(phase("telegramLive"),"busy");
coordinator.start(second,thirdId);assert.equal(calls.filter(c=>c.ctx.requestId===nextId).every(c=>c.ctx.signal.aborted),true);
assert.equal(updates.at(-1).mint,second);
resolve(nextId,"twitter",{phase:"ready",data:{sampleCount:99}});await flush();assert.equal(updates.at(-1).mint,second);
assert.notEqual(coordinator.cached(mint).slots.twitter.data?.sampleCount,99,"late abandoned result not cached");
coordinator.cancel();assert.ok(calls.filter(c=>c.ctx.requestId===thirdId).every(c=>c.ctx.signal.aborted));
assert.equal(phase("telegramArchive"),"cancelled");

// A deliberately hung source must not keep the whole UI waiting.
let timed;
const short=new UnifiedSourceCoordinator({slow:()=>new Promise(()=>{})},x=>timed=x,{ttlMs:1000,maxMints:1,timeoutMs:{slow:10}});
short.start(mint,firstId);await new Promise(r=>setTimeout(r,25));
assert.equal(timed.slots.slow.reason,"timeout");assert.equal(timed.slots.slow.phase,"unavailable");

// Exercise real local HTTP adapters with mock Response objects only.
const require=createRequire(import.meta.url),modules=process.env.TEST_NODE_MODULES||path.join(root,"node_modules");
const ts=require(path.join(modules,"typescript"));
const base=process.env.TEST_SOURCE_BASE||root;
function source(file){const local=path.join(root,file);return fs.existsSync(local)?local:path.join(base,file);}
function loadTs(file,dependencies={}){const compiled=ts.transpileModule(fs.readFileSync(source(file),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const mod={exports:{}};new Function("require","module","exports",compiled)(name=>{if(name in dependencies)return dependencies[name];throw Error("unexpected import "+name);},mod,mod.exports);return mod.exports;}
const receipts=[],optIns=[];
const archive=loadTs("lib/trade/telegram-archive-read.ts");
const dossierView=loadTs("lib/trade/telegram-dossier-view.ts",{"./telegram-archive-read.ts":archive});
const xDossierView=loadTs("lib/trade/x-dossier-view.ts");
const {makeUnifiedLoaders}=loadTs("lib/trade/unified-source-loaders.ts",{
 "./telegram-dossier-view":dossierView,
 "./x-dossier-view":xDossierView,
 "./x-live-view":loadTs("lib/trade/x-live-view.ts"),
 "./telegram-live-extensions":loadTs("lib/trade/telegram-live-extensions.ts",{"./telegram-archive-read.ts":archive}),
 "./telegram-archive-read":archive,
 "./tg-observed-opt-in.mjs":{forgetTgGraphReceipt:m=>receipts.push(["forget",m]),rememberTgGraphReceipt:(m,v)=>receipts.push(["remember",m,!!v])},
 "./x-archive-opt-in.mjs":{setXArchiveOptIn:(m,v)=>optIns.push([m,v])},
});
let mockedCalls=[];
const mocked=async(url,init)=>{
 mockedCalls.push({url,method:init.method,headers:init.headers});
 const body=url.startsWith("/api/trade/social-token")?{mint_address:mint,mentions:0,timeline:[],meta:{telegramCollector:{configured:false,running:false}}}:
 url.startsWith("/api/trade/telegram-dossier")?telegramDossierFixture(mint):
 url.startsWith("/api/trade/telegram-public-query")?{mint,status:"checked_configured_subset",checked_at:"2026-12-28T19:00:00Z",verified_session:true,from_cache:false,full_telegram_coverage:false,archive_saved:false,sources:[{channel:"@public_test_channel",status:"checked_bounded",checked:5,matching:0}],rows:[]}:
 url.startsWith("/api/trade/x-archive-evidence")?{version:1,mint,provenance:"local_x_collector_archive",live:false,complete:false,riskClassificationAvailable:false,sampleCount:0,uniqueHandlesInSample:0,truncated:false,newestObservedAt:null,records:[]}:
 url.startsWith("/api/trade/x-dossier")?xDossierFixture(mint):
 url.startsWith("/api/trade/x-live")?{version:1,mint,checkedAt:"2026-12-30T00:00:00Z",scope:"bounded_public_web_search",complete:false,archiveSaved:false,verifiedSession:true,ticker:null,tickerVerified:false,fromCache:false,status:"inconclusive",rows:[]}:
 url.startsWith("/api/trade/kols")?{mint,available:false,configured:false,kolTrades:[],smartMoneyTrades:[],liveSignals:[],gmgnStatus:"not_configured",liveCoverage:false,localKol:{status:"evidence",source:"kol_trade_events",complete:false,actors:[{handle:"public_actor",trades:2,verified:true,lastActivityAt:"2026-12-28T18:00:00Z"}],historicalEventCount:2,windows:{"1h":{buyers:null,sellers:null,buy_event_count:null,sell_event_count:null}}}}:null;
 assert.ok(body,"no unexpected outbound API");
 const headers={"Content-Type":"application/json","X-Potapoff-TG-Observation":"fixture-receipt"};
 return new Response(JSON.stringify(body),{status:200,headers});
};
const realAdapters=makeUnifiedLoaders(mocked),controller=new AbortController(),ctx={mint,requestId:firstId,signal:controller.signal};
const results={};
for(const name of names)results[name]=await realAdapters[name](ctx);
assert.equal(mockedCalls.length,7);
assert.ok(mockedCalls.every(c=>c.headers["x-analysis-request-id"]===firstId));
assert.deepEqual(mockedCalls.map(c=>c.method),["GET","GET","POST","GET","GET","POST","GET"]);
assert.ok(mockedCalls.every(c=>!/social-ai|dev-twitter/.test(c.url)));
assert.equal(results.telegramDossier.phase,"partial");assert.equal(results.telegramDossier.data.channels[0].history.uniqueMints,12);
assert.equal(results.twitterDossier.phase,"partial");assert.equal(results.twitterDossier.data.authors[0].history.uniqueMints,20);
assert.equal(results.telegramLive.phase,"empty");assert.equal(results.telegramLive.data.verified_session,true);assert.equal(results.twitter.phase,"empty");
assert.equal(results.twitterLive.phase,"unavailable");assert.equal(results.twitterLive.data.status,"inconclusive");
assert.equal(results.kol.phase,"partial");assert.equal(results.kol.data.localKol.actors[0].trades,2);assert.equal(results.kol.data.gmgnStatus,"not_configured");
assert.deepEqual(receipts.map(r=>r[0]),["forget","remember"]);
assert.deepEqual(optIns,[[mint,false]]);
const busy=makeUnifiedLoaders(async()=>new Response('{"retry_after_seconds":12}',{status:429}));
assert.equal((await busy.telegramLive(ctx)).retryAfterMs,12000);
const bad=makeUnifiedLoaders(async()=>new Response('{"mint":"wrong"}',{status:200}));
assert.equal((await bad.twitter(ctx)).reason,"invalid_response");
assert.equal((await bad.twitterDossier(ctx)).reason,"invalid_response");
assert.equal((await bad.telegramDossier(ctx)).reason,"invalid_response");
console.log("PASS independent completion/cache, dedupe, cancellation, cooldown, timeout, exact bounded TG/X/KOL API adapters and no paid AI.");

import {isUsableAnalysisFinal} from "../lib/trade/analysis-client-state.ts";
const quoteMint="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const wallet="2".repeat(32),solMint="So11111111111111111111111111111111111111112";
const solRow={status:"verified_sol_swap",signature:"3".repeat(88),trader:wallet,timestamp:1000,slot:1,side:"buy",baseMint:mint,baseAmount:1,baseAmountRaw:"1000000",baseDecimals:6,quoteMint:solMint,quoteAmount:1,quoteAmountRaw:"1000000000",quoteDecimals:9,priceInQuote:1,source:"pump_amm_exact_event_settlement"};
const otherRow={...solRow,status:"verified_other_quote_swap",signature:"4".repeat(88),quoteMint,quoteAmount:3,quoteAmountRaw:"3000000",quoteDecimals:6,priceInQuote:3};
const bounded={mint,summary:{totalVolumeSol:1,totalTrades:1,uniqueWallets:1},wallets:[],bundles:[],timeline:[],trades:[{w:wallet,t:0,ts:1000,s:1,n:1,p:1}],truncated:true,fetchedAt:Date.now(),
 previewCoverage:{provider:"helius-getTransactionsForAddress",mode:"single-page-pump-proof-preview",status:"partial",pageLimit:100,recordsRead:2,version1Rows:0,verifiedPumpAmmSwaps:2,verifiedSolSwaps:1,verifiedOtherQuoteSwaps:1,unsupportedRows:0,malformedRows:0,hasMore:true,observedTransactions:[{signature:solRow.signature,timestamp:1000,slot:1,version:0,status:solRow.status},{signature:otherRow.signature,timestamp:1000,slot:1,version:0,status:otherRow.status}],confirmedSwaps:[solRow,otherRow],verifiedSwapsTotal:2,cacheState:"hit",evidenceScope:"mint_address_activity_not_all_token_trades"}};
assert.equal(isUsableAnalysisFinal(bounded,mint),true);
assert.equal(bounded.summary.totalTrades,1,"legacy SOL-only summary must stay separate");
for(const invalid of [{...otherRow,baseMint:wallet},{...otherRow,status:"verified_sol_swap"},{...otherRow,quoteAmountRaw:"99"},{...otherRow,priceInQuote:1}]){
 const value=structuredClone(bounded);value.previewCoverage.confirmedSwaps[1]=invalid;
 assert.equal(isUsableAnalysisFinal(value,mint),false);
}
const legacy=structuredClone(bounded);delete legacy.previewCoverage.confirmedSwaps;delete legacy.previewCoverage.verifiedSwapsTotal;
assert.equal(isUsableAnalysisFinal(legacy,mint),true);
console.log("PASS Helius additive confirmed swaps actual quote, raw-unit consistency, unrelated mint rejection, legacy SOL compatibility.");
