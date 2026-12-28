"use strict";
// Compiles the real Next handler and executes it through Request/Response; transports for
// auth/provider and native DB binding are injected. No network, real credentials or paid calls.
const fs=require("node:fs"),path=require("node:path"),Module=require("node:module"),os=require("node:os");
const test=require("node:test"),assert=require("node:assert/strict"),ts=require("typescript");
const preview=require("./local-helius-preview.cjs"),evidence=require("./local-helius-evidence.cjs"),depth=require("./local-helius-depth.cjs"),stream=require("./local-helius-stream.cjs");
const fixture=require("./fixtures/alchemy-saved-swaps.json"),mint="DWvZqqQKR2GejFVoc2Vcywg2GKLkdTqpCzWhZ2sKpump";
const principal="10000000-0000-4000-8000-000000000001",rid="30000000-0000-4000-8000-000000000001",origin="https://localhost:28443";
const routePath=path.join(__dirname,"../app/api/trade/analyze-stream/route.ts");
const env={LOCAL_ANALYSIS_PREVIEW_ENABLED:"1",LOCAL_PROVIDER_BRIDGE_URL:"http://read-provider-bridge:28999/",LOCAL_PROVIDER_BRIDGE_TOKEN:"fixture-only",LOCAL_ANALYSIS_PREVIEW_LIMIT:"100"};
test("real analyze-stream GET / POST handlers: authenticated NDJSON, ten proofs once, disabled or denied depth cannot debit, shared first page, two-page dedup",async()=>{
 const savedFetch=global.fetch,oldEnv={};const dir=fs.mkdtempSync(path.join(os.tmpdir(),"helius-route-test-")),database=path.join(dir,"helius-depth-budget.sqlite");
 const config={...env,LOCAL_ANALYSIS_DEPTH_ENABLED:"1",LOCAL_ANALYSIS_DEPTH_MAX_PAGES:"10",LOCAL_ANALYSIS_DEPTH_USER_DAILY_ESTIMATE:"100",LOCAL_ANALYSIS_DEPTH_LEDGER_PATH:database,NODE_ENV:"production",LOCAL_ANALYSIS_PUBLIC_ORIGIN:origin};
 for(const [k,v] of Object.entries(config)){oldEnv[k]=process.env[k];process.env[k]=v;}
 try {
  const calls=[],cache=evidence.createPageCache();let me=0;
  global.fetch=async (url,opts)=>{
   if(String(url)==="http://internal.fixture/api/v1/users/me"){me++;assert.equal(opts.headers.Authorization,"Bearer only-for-fixture");return Response.json({id:principal});}
   throw Error("No nonfixture host allowed in test");
  };
  const fetchImpl=async (_,opt)=>{const req=JSON.parse(opt.body);assert.equal(req.method,"getTransactionsForAddress");assert.equal(req.params[0],mint);const c=req.params[1].paginationToken??null;calls.push(c);
   return Response.json({result:{data:fixture,paginationToken:c?null:"500:1"}});};
  const get=(r,n,o)=>r(n,{...o,fetchImpl,pageCache:cache});
  const table={
   "@/scripts/local-helius-preview.cjs":{...preview,fetchLocalHeliusPreview:(n,o)=>get(preview.fetchLocalHeliusPreview,n,o),fetchBoundedPage:(n,o)=>get(preview.fetchBoundedPage,n,o)},
   "@/scripts/local-helius-stream.cjs":stream,"@/scripts/local-helius-depth.cjs":{...depth,reserveDepth:o=>depth.reserveDepth({...o,open:p=>new (require("node:sqlite").DatabaseSync)(p)})},
   "@/lib/routeAuth":{requireProdAuth:async req=>req.headers.get("authorization")==="Bearer only-for-fixture"?null:Response.json({error:"unauthorized"},{status:401})},
   "@/lib/authProxy":{getBackendBaseUrl:()=>"http://internal.fixture"},
   "@/lib/trade/token-campaigns.mjs":{readTokenCampaigns:async()=>({available:false})},
   "@/lib/trade/helius":{},"@/lib/trade/trade-cache":{},"@/lib/trade/classify":{},"@/lib/trade/db":{}
  };
  const source=fs.readFileSync(routePath,"utf8");const compiled=ts.transpileModule(source,{reportDiagnostics:true,fileName:routePath,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  assert.equal(compiled.diagnostics?.length||0,0);
  const m=new Module(routePath);m.filename=routePath;m.require=id=>{if(!Object.hasOwn(table,id))throw Error("unexpected import "+id);return table[id];};m._compile(compiled.outputText,routePath);
  const url=origin+"/api/trade/analyze-stream?mint="+mint;
  function request(method,body,more={}){const r=new Request(url,{method,headers:{"authorization":"Bearer only-for-fixture",origin,"sec-fetch-site":"same-origin","content-type":"application/json","x-analysis-request-id":rid,...more},body:method==="POST"?JSON.stringify(body):undefined});r.nextUrl=new URL(url);r.cookies={get:()=>null};return r;}
  const normal=await m.exports.GET(request("GET"));let events=(await normal.text()).trim().split("\n").map(JSON.parse);assert.equal(events[0].type,"progress");assert.equal(events.at(-1).previewCoverage.verifiedSwapsTotal,10);assert.equal(events.at(-1).trades.length,9);assert.deepEqual(calls,[null]);
  await (await m.exports.GET(request("GET"))).text();assert.deepEqual(calls,[null]);
  const input={mint,pages:2,creditLimit:20};
  assert.equal((await m.exports.GET(request("GET",null,{authorization:"bad"}))).status,401);
  assert.equal((await m.exports.POST(request("POST",input,{origin:"https://other.invalid"}))).status,403);
  assert.equal((await m.exports.POST(request("POST",input,{authorization:"bad"}))).status,401);
  assert.equal((await m.exports.POST(request("POST",{...input,pages:100}))).status,400);
  assert.equal((await m.exports.POST(request("POST",{...input,creditLimit:1}))).status,400);
  process.env.LOCAL_ANALYSIS_DEPTH_ENABLED="0";assert.equal((await m.exports.POST(request("POST",input))).status,404);process.env.LOCAL_ANALYSIS_DEPTH_ENABLED="1";
  assert.equal(me,0);assert.deepEqual(calls,[null]);
  const deep=await m.exports.POST(request("POST",input));assert.equal(deep.status,200);events=(await deep.text()).trim().split("\n").map(JSON.parse);const final=events.at(-1);
  assert.equal(final.type,"depth_result");assert.equal(final.confirmedSwaps.length,10);assert.equal(final.historyComplete,false);assert.equal(final.cachedOrJoinedPages,1);assert.equal(final.estimatedCreditCeiling,20);assert.deepEqual(calls,[null,"500:1"]);assert.equal(me,1);
  assert.equal((await m.exports.POST(request("POST",input))).status,409);assert.deepEqual(calls,[null,"500:1"]);
 }finally{global.fetch=savedFetch;for(const [k,v] of Object.entries(oldEnv)){if(v===undefined)delete process.env[k];else process.env[k]=v;}if(fs.existsSync(database))fs.unlinkSync(database);fs.rmdirSync(dir);}
});

