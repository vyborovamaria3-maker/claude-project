import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {createRequire} from "node:module";
import {makeReadCache,localKolProjection,localKolUnavailable,boundedJson} from "../lib/trade/unified-x-kol-source.mjs";
import {MAX_ARCHIVE_ROWS,readXArchive} from "../lib/trade/x-archive-evidence.mjs";
const require=createRequire(import.meta.url);
const ts=require("typescript"), {PublicKey}=require("@solana/web3.js");
const mint="E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump", control="5dBB7trtJaHKrRhnDzPrbmZny3QJNeEGVMaBSBa8pump";
const noRows={mint,ownership_claim:false,status:"no_local_trade_history",historical_event_count:0,actors:[],windows:{}};
const yes={mint,event_source:"kol_trade_events",ownership_claim:false,status:"ok",actors:[{handle:"PublicAuthor",trades:2,verified:true,last_activity_at:"2026-12-27T12:00:00Z",wallets:["SHOULD_NEVER_LEAK"]}],windows:{"1h":{buyers:1,sellers:0,valuation_coverage:{buy_event_count:2,sell_event_count:0},handles:["private-unused"]}}};
function transpile(path,mocks,env={},extras={}){
 const code=fs.readFileSync(new URL("../"+path,import.meta.url),"utf8");
 const res=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
 assert.equal(res.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);
 const box={exports:{},require:k=>{if(k in mocks)return mocks[k];if(k==="server-only")return {};if(k.startsWith("node:"))return require(k);throw Error("unmocked:"+k);},process:{env},fetch:()=>{throw Error("unexpected network");},Response,Headers,ReadableStream,AbortSignal,URL,URLSearchParams,TextDecoder,TextEncoder,Date,Map,Promise,setTimeout,clearTimeout,...extras};
 vm.runInNewContext(res.outputText,box);return box.exports;
}
function harness({fetchCore=async()=>Response.json(noRows),env={},db,deny=null,rl=true,hasKey=false,gmgnSnap=null}={}){
 let dbCalls=0,coreCalls=0,gmgnCalls=0,loginChecks=0,auths=[];
 const mocks={"next/server":{NextResponse:Response},"@solana/web3.js":{PublicKey},
 "@/lib/routeAuth":{requireProdAuth:async()=>{loginChecks++;return deny;}},
 "@/lib/authProxy":{getBackendBaseUrl:()=>"http://core.test/"},
 "@/lib/trade/x-archive-evidence.mjs":{MAX_ARCHIVE_ROWS,readXArchive},
 "@/lib/trade/unified-x-kol-source.mjs":{makeReadCache,localKolProjection,localKolUnavailable,boundedJson},
 "@/lib/rateLimit":{checkRateLimit:()=>({success:rl,retryAfter:9}),getClientIp:()=>"local"},
 "@/lib/trade/gmgn-ai-source":{getSnapshot:async()=>{gmgnCalls++;return gmgnSnap;},peekGmgnSnapshot:()=>gmgnSnap,runtimeGmgnApiKey:()=>hasKey?"fixture":""},
 "pg":{Pool:class{on(){}async query(sql,ps){dbCalls++;return await db(sql,ps);}}}};
 const extra={fetch:async(url,opt)=>{coreCalls++;auths.push(opt.headers.Authorization);assert.equal(opt.redirect,"error");assert.equal(new URL(url).pathname,"/api/v1/kols/token/"+mint);return await fetchCore();}};
 const x=transpile("app/api/trade/x-archive-evidence/route.ts",mocks,env,extra);
 const k=transpile("app/api/trade/kols/route.ts",mocks,env,extra);
 const request=(m,token="fixture")=>({nextUrl:new URL("https://test.invalid/api?mint="+encodeURIComponent(m)),headers:new Headers(),cookies:{get:()=>token?{value:token}:null}});
 return {x,k,request,counts:()=>({dbCalls,coreCalls,gmgnCalls,loginChecks,auths})};
}
test("exact-mint projection only; point-in-time local KOL is not wallet ownership or realized PnL",()=>{
 const p=localKolProjection(yes,mint,42);assert.equal(p.actors[0].trades,2);assert.equal(p.windows["1h"].buy_event_count,2);assert.equal(p.fetchedAt,42);
 assert.equal(p.complete,false);assert.equal(p.live,false);assert.doesNotMatch(JSON.stringify(p),/SHOULD_NEVER_LEAK|private-unused|PnL/);
 assert.throws(()=>localKolProjection({...yes,mint:control},mint));assert.throws(()=>localKolProjection({...yes,actors:[{handle:"<script>",trades:12}]},mint));
});
test("empty, historical, unavailable are different; contradictory payload rejected",()=>{
 assert.equal(localKolProjection(noRows,mint).status,"empty");assert.equal(localKolProjection({...noRows,status:"no_recent_local_trade_history",historical_event_count:3},mint).status,"historical");
 assert.equal(localKolUnavailable().historicalEventCount,null);assert.throws(()=>localKolProjection({...noRows,status:"no_recent_local_trade_history"},mint));
});
test("cache single flight, key case, short negative expiry, bounded slots and no failure cache",async()=>{
 let time=0,n=0;const r=makeReadCache({maxEntries:2,maxPending:1,now:()=>time});let resolve;
 const a=r("X",()=>new Promise(x=>resolve=x),()=>10),b=r("X",async()=>99,()=>10);await Promise.resolve();await assert.rejects(r("x",async()=>99,()=>10),/capacity/);resolve(1);
 assert.equal((await a).value,1);assert.equal((await b).value,1);assert.equal((await r("X",async()=>9,()=>10)).cached,true);
 time=11;assert.equal((await r("X",async()=>++n+10,()=>10)).value,11);await assert.rejects(r("x",async()=>{throw Error("db");},()=>10));assert.equal((await r("x",async()=>7,()=>10)).value,7);
});
test("bounded upstream rejects oversized data with or without content length",async()=>{
 await assert.rejects(boundedJson(new Response("test",{headers:{"content-length":"123"}}),4));await assert.rejects(boundedJson(new Response("longer"),4));assert.deepEqual(await boundedJson(Response.json({a:1})),{a:1});
});
test("main-click route with GMGN key absent returns authenticated Core KOL, preserves disabled GMGN, never calls a provider",async()=>{
 const h=harness({fetchCore:async()=>Response.json(yes)});const a=await h.k.GET(h.request(mint)),o=await a.json();
 assert.equal(a.status,200);assert.equal(o.available,false);assert.equal(o.configured,false);assert.equal(o.gmgnStatus,"not_configured");assert.equal(o.localKol.status,"evidence");assert.equal(o.localKol.actors.length,1);assert.deepEqual(o.smartMoneyTrades,[]);
 const b=await (await h.k.GET(h.request(mint))).json();assert.equal(b.localKol.cached,true);
 await h.k.GET(h.request(mint,"fixture2"));assert.deepEqual(h.counts().auths,["Bearer fixture","Bearer fixture2"]);assert.equal(h.counts().gmgnCalls,0);assert.equal(h.counts().loginChecks,3);
});
test("mere presence of a GMGN key never spends; only fresh server cache considered",async()=>{
 const h=harness({hasKey:true});const o=await (await h.k.GET(h.request(mint))).json();assert.equal(o.gmgnStatus,"cache_miss");assert.equal(o.localKol.status,"empty");assert.equal(h.counts().gmgnCalls,0);
 const c=harness({hasKey:true,gmgnSnap:{kol:[{tokenAddress:mint},{tokenAddress:control}],smart:[],live:[],errors:[],stale:false,fetchedAt:123}});const k=await (await c.k.GET(c.request(mint))).json();assert.equal(k.kolTrades.length,1);assert.equal(k.gmgnStatus,"cached");assert.equal(k.liveCoverage,false);assert.equal(c.counts().gmgnCalls,0);
});
test("authorization and rate limit not converted to zero, malformed/unsubscribed cannot start providers",async()=>{
 for(const route of ["x","k"]){const h=harness({deny:new Response(null,{status:403})});assert.equal((await h[route].GET(h.request(mint))).status,403);assert.equal(h.counts().coreCalls,0);assert.equal(h.counts().dbCalls,0);}
 const h=harness();assert.equal((await h.k.GET(h.request(mint,null))).status,401);assert.equal((await h.k.GET(h.request("bad"))).status,400);
 const d=harness({fetchCore:async()=>new Response(null,{status:403})});assert.equal((await d.k.GET(d.request(mint))).status,403);assert.equal((await d.k.GET(d.request(mint))).status,403);assert.equal(d.counts().coreCalls,2);
 const r=harness({rl:false});const a=await r.k.GET(r.request(mint));assert.equal(a.status,429);assert.equal(a.headers.get("retry-after"),"9");
});
test("unavailable Core is not an empty archive, and is not cached",async()=>{
 const h=harness({fetchCore:async()=>new Response(null,{status:503})});for(let i=0;i<2;i++){const o=await (await h.k.GET(h.request(mint))).json();assert.equal(o.localKol.status,"unavailable");assert.equal(o.localKol.historicalEventCount,null);assert.equal(o.localKol.cached,false);}assert.equal(h.counts().coreCalls,2);
});
test("archive entry point: both mints, context-bound link distinct, no cross-mint leak, ordered SQL is parameterized",async()=>{
 const h=harness({env:{X_HISTORY_READ_DATABASE_URL:"fixture"},db:async(q,p)=>{assert.match(q,/WHERE l\.mint = \$1/);assert.equal(p[1],21);return {rows:p[0]===control?[{tweet_id:"42",handle:"account",match_method:"task_context",match_level:"probable"}]:[]};}});
 const [a,b]=await Promise.all([h.x.GET(h.request(control)),h.x.GET(h.request(control))]);const x=await a.json(),y=await b.json();assert.equal(x.sampleCount,1);assert.ok(x.cached||y.cached);assert.equal(x.records[0].matchLevel,"probable");assert.equal(x.live,false);assert.equal(x.complete,false);assert.equal(h.counts().dbCalls,1);
 const z=await (await h.x.GET(h.request(mint))).json();assert.equal(z.sampleCount,0);assert.equal(z.archiveStatus,"empty");assert.equal(z.liveStatus,"not_verified");assert.equal(h.counts().dbCalls,2);
});
test("archive fail-closed if DSN absent or DB throws, no results implied",async()=>{
 const a=harness();assert.equal((await a.x.GET(a.request(mint))).status,503);const b=harness({env:{X_HISTORY_READ_DATABASE_URL:"fixture"},db:async()=>{throw Error("no secret logs");}});
 for(let i=0;i<2;i++){const r=await b.x.GET(b.request(mint));const o=await r.json();assert.equal(r.status,503);assert.equal(o.error,"archive_unavailable");assert.equal(o.sampleCount,undefined);}assert.equal(b.counts().dbCalls,2);
});
test("GMGN malformed JSON shape/rate error never counts as a valid empty feed; subprocess not inherited unrelated secrets",async()=>{
 const {EventEmitter}=require("node:events"),{PassThrough}=require("node:stream");
 let runs=0;const outputs=[{data:[{base_address:mint,maker:"public",side:"buy"}]},{error:"limited"},{unexpected:true}],seen=[];
 const fake=(name,args,opts)=>{assert.equal(name,"gmgn-cli");assert.equal(opts.shell,false);assert.equal(opts.env.UNRELATED_KEY,undefined);assert.equal(opts.env.NODE_ENV,"production");assert.equal(opts.env.HELIUS_API_KEY,undefined);assert.equal(opts.env.DATABASE_URL,undefined);seen.push(args[1]);
   const p=new EventEmitter();p.stdout=new PassThrough();p.stderr=new PassThrough();p.kill=()=>{};const item=outputs[runs++];queueMicrotask(()=>{p.stdout.write(JSON.stringify(item));p.emit("close",0)});return p;};
 const mod=transpile("lib/trade/gmgn-ai-source.ts",{"node:child_process":{spawn:fake}},{NODE_ENV:"test",GMGN_API_KEY:"fixture",UNRELATED_KEY:"private",HELIUS_API_KEY:"private",DATABASE_URL:"private"});
 assert.equal(mod.peekGmgnSnapshot(),null);assert.equal(runs,0);
 const [s,t]=await Promise.all([mod.getSnapshot(),mod.getSnapshot()]);assert.equal(s,t);assert.equal(runs,3);assert.equal(s.kol.length,1);assert.equal(s.smart.length,0);assert.equal(s.errors.length,2);
 assert.equal(s.feedFetchedAt.smart,null);assert.equal(s.feedFetchedAt.live,null);assert.ok(s.feedFetchedAt.kol>0);assert.equal(mod.getCachedGmgnAiInput(mint,s.fetchedAt),null);assert.equal((await mod.getSnapshot()),s);assert.equal(runs,3);
});
test("private X onboarding is inert by default and does not import cookies/profile databases",()=>{
 const helper=fs.readFileSync(new URL("../ops/x-kol/open-private-x-reader.cjs",import.meta.url),"utf8");assert.match(helper,/process\.argv\[2\]!=="--open"/);assert.match(helper,/potapoff-direct-reader/);assert.match(helper,/\[alias,"collector"\]/);assert.ok(!/storageState\(|Cookies.sqlite|\.session_encrypted|select \*/i.test(helper));assert.match(helper,/default_transaction_read_only/);
});
