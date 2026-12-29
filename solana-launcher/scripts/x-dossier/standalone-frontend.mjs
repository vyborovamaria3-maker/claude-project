// Actual compiled Next route -> actual installed FastAPI -> read-only X archive.
// All accounts, tokens, evidence and prices are synthetic; network is internal only.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createHmac} from "node:crypto";
import {normalizeXLive} from "./x-live-view.ts";
import {normalizeXDossier} from "./x-dossier-view.ts";
const TARGET="E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump";
const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const mint=i=>{let n=BigInt(i)<<248n,out="";while(n){out=alphabet[Number(n%58n)]+out;n/=58n;}return out;};
const EMPTY=mint(22);
const backend="http://x-dossier-backend:8000";
const key=process.env.X_DOSSIER_CANARY_KEY;
assert.ok(typeof key==="string"&&key.length>=32);
const jwt=(sub,generation)=>{
  const head=Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url");
  const body=Buffer.from(JSON.stringify({sub,...(generation===undefined?{}:{auth_generation:generation})})).toString("base64url");
  const sig=createHmac("sha256",key).update(head+"."+body).digest("base64url");
  return head+"."+body+"."+sig;
};
const activeId="00000000-0000-4000-8000-000000000201";
const active=jwt(activeId,1);
const stale=jwt(activeId,0);
const legacy=jwt(activeId,undefined);
const expired=jwt("00000000-0000-4000-8000-000000000202",1);
const disabled=jwt("00000000-0000-4000-8000-000000000203",1);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function ready(url,status){
  for(let n=0;n<80;n++){
    try {const r=await fetch(url,{signal:AbortSignal.timeout(1000)});await r.arrayBuffer();if(r.status===status)return;}
    catch{}await wait(250);
  }
  throw Error("offline fixture not ready");
}
await ready(backend+"/health",200);
let child,output="",count=0;
try{
  child=spawn(process.execPath,["/app/server.js"],{cwd:"/app",env:{
    NODE_ENV:"production",HOME:"/tmp",PATH:process.env.PATH||"/usr/bin:/usr/local/bin",
    NEXT_TELEMETRY_DISABLED:"1",PORT:"3000",HOSTNAME:"127.0.0.1",BACKEND_URL:backend,X_PUBLIC_SEARCH_ENABLED:"1",
  },stdio:["ignore","pipe","pipe"]});
  for(const s of [child.stdout,child.stderr])s.on("data",b=>{output=(output+b.toString()).slice(-4000);});
  const base="http://127.0.0.1:3000",route=t=>base+"/api/trade/x-dossier?mint="+encodeURIComponent(t);
  await ready(route(TARGET),401);
  async function check(label,url,status,token=null,extra={},bodyCheck=null){
    const headers={...(token?{authorization:"Bearer "+token}:{}),...extra};
    const r=await fetch(url,{headers,signal:AbortSignal.timeout(12000),redirect:"manual"});
    assert.equal(r.status,status,label);
    assert.match(r.headers.get("content-type")||"",/^application\/json/i,label);
    const d=await r.json();bodyCheck?.(d,r);count++;
  }
  const id=n=>({"x-real-ip":"192.0.2."+n,"sec-fetch-site":"same-origin"});
  await check("no subscriber",route(TARGET),401);
  await check("expired entitlement",route(TARGET),403,expired,id(2));
  await check("disabled user",route(TARGET),401,disabled,id(3));
  await check("stale generation",route(TARGET),401,stale,id(4));
  await check("missing generation cannot revive transitioned account",route(TARGET),401,legacy,id(5));
  await check("invalid mint",route("invalid"),400,active,id(6));
  await check("unexpected query",route(TARGET)+"&refresh=1",400,active,id(7));
  await check("cross-site denied",route(TARGET),403,active,{origin:"https://another.invalid","sec-fetch-site":"cross-site"});
  await check("active cookie; actual archived X evidence",route(TARGET),200,null,{
      ...id(8),cookie:"potapoff_access_token="+active
    },(raw,r)=>{
    assert.match(r.headers.get("cache-control")||"",/no-store/);
    assert.equal(r.headers.get("set-cookie"),null);
    const d=normalizeXDossier(raw,TARGET);
    assert.equal(d.status,"evidence");assert.equal(d.complete,false);assert.equal(d.live,false);
    assert.equal(d.posts.length,2);assert.equal(d.authors.length,2);assert.equal(d.token.firstAuthor,"fixturealpha");
    const alpha=d.authors.find(a=>a.handle==="fixturealpha");assert.ok(alpha?.history);
    assert.equal(alpha.history.uniqueMints,1);assert.equal(alpha.history.measured,1);
    assert.ok(alpha.history.windows.every(w=>!w.qualified));
    const post=d.posts.find(p=>p.handle==="fixturealpha");assert.ok(post);
    const oneHour=post.windows.find(w=>w.label==="1h");assert.equal(oneHour?.status,"measured");
    assert.ok(Math.abs((oneHour?.netPct??0)-17.6237623762)<1e-3);
    assert.ok(d.posts.every(p=>/^https:\/\/x\.com\/i\/web\/status\/\d+$/.test(p.url)));
    assert.ok(d.authors.every(a=>a.evidence.every(p=>p.handle===a.handle)));
    assert.equal(d.token.coordinationRisk,null);
    assert.equal(d.token.independentEstimate,null);
  });
  await check("valid empty archive",route(EMPTY),200,active,id(9),(raw,r)=>{
    const d=normalizeXDossier(raw,EMPTY);
    assert.equal(d.status,"empty");assert.equal(d.posts.length,0);
    assert.equal(d.token.coordinationRisk,null);assert.match(r.headers.get("cache-control"),/no-store/);
  });
  await check("auth protected after prior success",route(TARGET),401);
  await check("stale generation still rejected after success",route(TARGET),401,stale,id(10));
  const xlive=base+"/api/trade/x-live?mint="+TARGET,tglive=base+"/api/trade/telegram-public-query?mint="+TARGET;
  async function liveCheck(url,status,token,ip,bodyCheck,site="same-origin"){
    const r=await fetch(url,{method:"POST",headers:{...(token?{authorization:"Bearer "+token}:{}),origin:base,"sec-fetch-site":site,"x-real-ip":"192.0.2."+ip},signal:AbortSignal.timeout(45000)});
    const body=await r.json();const reason=typeof body?.error==="string"&&/^[a-z_]{1,60}$/.test(body.error)?body.error:"fixture_status";
    assert.equal(r.status,status,url+" "+reason);bodyCheck?.(body);count++;
  }
  await liveCheck(xlive,401,null,11);await liveCheck(xlive,403,expired,12);
  await liveCheck(xlive,401,stale,13);await liveCheck(xlive,403,active,14,null,"cross-site");
  const bodyDenied=await fetch(xlive,{method:"POST",body:"{}",headers:{authorization:"Bearer "+active,origin:base,"sec-fetch-site":"same-origin","x-real-ip":"192.0.2.19"}});
  assert.equal(bodyDenied.status,400,"X live rejects nonempty request body");count++;
  await liveCheck(xlive,200,active,15,raw=>{const d=normalizeXLive(raw,TARGET);assert.equal(d.status,"evidence");assert.equal(d.rows[0].kind,"exact_mint");assert.equal(d.complete,false);});
  await liveCheck(tglive,401,null,16);await liveCheck(tglive,401,stale,17);
  await liveCheck(tglive,200,active,18,d=>{assert.equal(d.rows.length,0);assert.equal(d.global_public.rows.length,1);assert.equal(d.full_telegram_coverage,false);assert.equal(d.archive_saved,false);});
  console.log("PASS "+count+" real compiled Next -> installed FastAPI -> immutable X archive -> UI normalizer HTTP cases");
}catch(err){console.error("X dossier canary failed:",err.message);console.error(output);process.exitCode=1;}
finally{if(child&&child.exitCode==null){child.kill("SIGTERM");await Promise.race([new Promise(r=>child.once("exit",r)),wait(500)]);if(child.exitCode==null)child.kill("SIGKILL");}}
