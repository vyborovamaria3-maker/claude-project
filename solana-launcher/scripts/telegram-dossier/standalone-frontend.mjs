// Execute the actual compiled Next route against the actual installed backend image.
// Docker runs both on an internal network; all data and auth are synthetic fixtures.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createHmac} from "node:crypto";
import {normalizeTelegramDossier} from "./telegram-dossier-view.ts";
const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const mint=i=>{
  let n=BigInt(i)<<248n,out="";
  while(n){out=alphabet[Number(n%58n)]+out;n/=58n;}
  return out;
};
const target=mint(21),empty=mint(22),backend="http://tg-dossier-backend:8000";
const key=process.env.TG_DOSSIER_CANARY_KEY;
assert.ok(typeof key==="string"&&key.length>=32);
const jwt=sub=>{
  const head=Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url");
  const body=Buffer.from(JSON.stringify({sub})).toString("base64url");
  const sig=createHmac("sha256",key).update(head+"."+body).digest("base64url");
  return head+"."+body+"."+sig;
};
const active=jwt("00000000-0000-4000-8000-000000000101");
const expired=jwt("00000000-0000-4000-8000-000000000102");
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
    NEXT_TELEMETRY_DISABLED:"1",PORT:"3000",HOSTNAME:"127.0.0.1",BACKEND_URL:backend,
  },stdio:["ignore","pipe","pipe"]});
  for(const s of [child.stdout,child.stderr])s.on("data",b=>{output=(output+b.toString()).slice(-4000);});
  const origin="http://127.0.0.1:3000",route=t=>origin+"/api/trade/telegram-dossier?mint="+encodeURIComponent(t);
  await ready(route(target),401);
  async function check(label,url,status,token=null,extra={},bodyCheck=null){
    const headers={...(token?{authorization:"Bearer "+token}:{}),...extra};
    const r=await fetch(url,{headers,signal:AbortSignal.timeout(12000),redirect:"manual"});
    assert.equal(r.status,status,label);
    assert.match(r.headers.get("content-type")||"",/^application\/json/i,label);
    const d=await r.json();bodyCheck?.(d,r);count++;
  }
  const id=n=>({"x-real-ip":"192.0.2."+n,"sec-fetch-site":"same-origin"});
  await check("no subscriber",route(target),401);
  await check("expired entitlement",route(target),403,expired,id(2));
  await check("invalid mint",route("invalid"),400,active,id(3));
  await check("unexpected query",route(target)+"&refresh=1",400,active,id(4));
  await check("cross-site denied",route(target),403,active,{origin:"https://another.invalid","sec-fetch-site":"cross-site"});
  await check("active cookie; real public archive & prior measured evidence",route(target),200,null,{
      ...id(5),cookie:"potapoff_access_token="+active
    },(raw,r)=>{
    assert.equal(r.headers.get("cache-control"),"private, no-store, max-age=0");
    assert.equal(r.headers.get("set-cookie"),null);
    assert.equal(raw.status,"evidence");assert.equal(raw.complete,false);
    assert.equal(raw.coverage.channels,2);
    assert.ok(!JSON.stringify(raw).includes("fixtureprivate"));
    const d=normalizeTelegramDossier(raw,target);
    const h=d.channels.find(c=>c.handle==="@fixturealpha")?.history;
    assert.ok(h);assert.equal(h.uniqueMints,6);assert.equal(h.evaluated,6);
    const w=h.windows.find(w=>w.label==="24h");
    assert.equal(w.samples,6);assert.equal(w.medianReturnPct,100);assert.equal(w.medianDrawdownPct,-20);
    assert.equal(d.channels.find(c=>c.handle==="@fixtureevent")?.history,null,"handle reuse forbidden");
  });
  await check("valid empty archive",route(empty),200,active,id(6),(raw,r)=>{
    const d=normalizeTelegramDossier(raw,empty);assert.equal(d.status,"empty");assert.equal(d.posts.length,0);
    assert.equal(d.token.coordinationRisk,null);assert.match(r.headers.get("cache-control"),/no-store/);
  });
  await check("auth remains protected after prior success",route(target),401);
  await check("expired remains protected after prior success",route(target),403,expired,id(7));
  console.log("PASS "+count+" real compiled Next → installed FastAPI → read-only SQLite → UI normalizer HTTP cases");
}catch(err){console.error("Telegram dossier canary failed:",err.message);console.error(output);process.exitCode=1;}
finally{if(child&&child.exitCode==null){child.kill("SIGTERM");await Promise.race([new Promise(r=>child.once("exit",r)),wait(500)]);if(child.exitCode==null)child.kill("SIGKILL");}}
