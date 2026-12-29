/*
 * Offline black-box canary for the newly built /app/server.js in production Docker.
 * Run with --network=none and mounts containing only this script and the public
 * alchemy-mbc-create-v2 fixture. Never point it at a running environment.
 */
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {createServer} from "node:http";
import {spawn} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {resolve,join} from "node:path";
import {createHash} from "node:crypto";
import {gzipSync} from "node:zlib";

const app=resolve(process.env.DEV_CANARY_APP_ROOT || "/app");
const fixtureFile=resolve(process.argv[2] || "/fixture/alchemy-mbc-create-v2.json");
const require=createRequire(join(app,"server.js"));
const Database=require("better-sqlite3");
const fixture=JSON.parse(readFileSync(fixtureFile,"utf8"));
const current="5dBB7trtJaHKrRhnDzPrbmZny3QJNeEGVMaBSBa8pump";
const creator="ioH8AXUJyzNKzJ9tYu93XpZDHTrkjogLcSxMFoofAWy";
const missing="2".repeat(44);
const older="3".repeat(44);
assert.equal(fixture.signature,"4ppszLJE2vihsaMm4PNY21MHqKxqjW9QGExjj54L8rsuco9nWRg6npbCfDSkXFsb6wHHWC9aKpkqf5JzFtzcwWNu");
assert.equal(fixture.raw.transaction.signatures[0],fixture.signature);
const dir=mkdtempSync(join(tmpdir(),"dev-standalone-")), file=join(dir,"trade.db");
const hash=(b)=>createHash("sha256").update(b).digest("hex");
const db=new Database(file);
let before;
const olderTime=fixture.timestamp-7*86400;
try{
  db.exec(`
    CREATE TABLE chain_seed_events(kind TEXT,address TEXT,signature TEXT,block_time INTEGER,slot INTEGER,payload_gzip BLOB,payload_bytes INTEGER,observed_at INTEGER,payload_hash TEXT,PRIMARY KEY(kind,address,signature));
    CREATE INDEX idx_chain_seed_events_latest ON chain_seed_events(kind,address,block_time DESC);
    CREATE TABLE chain_temporal_snapshots(mint TEXT,observed_at INTEGER,payload TEXT,PRIMARY KEY(mint,observed_at));
  `);
  const insert=db.prepare("INSERT INTO chain_seed_events VALUES(?,?,?,?,?,?,?,?,?)");
  const save=(kind,address,tx)=>{
    const bytes=Buffer.from(JSON.stringify(tx));
    insert.run(kind,address,tx.signature,tx.timestamp,tx.slot,gzipSync(bytes),bytes.length,tx.timestamp*1000+1000,hash(bytes));
  };
  // Actual repository raw create_v2, independent expectation above.
  save("token",current,fixture);
  // Clearly synthetic prior Helius creation/price observations for arithmetic and
  // same-creator selection. Never use these fixture numbers as a real report.
  const signature="2".repeat(88);
  save("creator",creator,{signature,timestamp:olderTime,slot:fixture.slot-12345,transactionError:null,source:"PUMP_FUN",type:"CREATE",
    instructions:[{programId:"6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",parsed:{type:"create",info:{mint:older,creator}}}]});
  const put=db.prepare("INSERT INTO chain_temporal_snapshots VALUES(?,?,?)");
  for(const [t,p] of [[0,1],[3600,.75],[86400,1.5]]){
    const ts=(olderTime+t)*1000;
    put.run(older,ts,JSON.stringify({schemaVersion:1,observedAt:ts,priceUsd:p,liquidityUsd:40,marketCapUsd:100*p}));
  }
}finally{db.close();}
before=hash(readFileSync(file));
if(process.argv.includes("--seed-only")){
  console.log("Native SQLite fixture seeded successfully; no app/network started.");
  rmSync(dir,{recursive:true,force:true});
  process.exit(0);
}

const authCalls=[];
const auth=createServer((req,res)=>{
  assert.equal(req.method,"GET");
  const ok=req.url==="/api/v1/users/access";
  authCalls.push({path:req.url,method:req.method});
  const token=req.headers.authorization;
  const code=!ok?404:token==="Bearer fixture-active"||token==="Bearer fixture-false"||token==="Bearer fixture-html"?200:token==="Bearer fixture-expired"?403:401;
  res.writeHead(code,{"Content-Type":token==="Bearer fixture-html"?"text/html":"application/json"});
  res.end(token==="Bearer fixture-html"?"<html>invalid authentication response</html>":JSON.stringify(code===200?{active:token!=="Bearer fixture-false"}:{error:"denied"}));
});
const wait=(ms)=>new Promise(resolve=>setTimeout(resolve,ms));
let processHandle,output="";
try{
  await new Promise((ok,fail)=>{auth.once("error",fail);auth.listen(0,"127.0.0.1",ok);});
  const backend=`http://127.0.0.1:${auth.address().port}`;
  // Don't inherit secrets, proxy settings, API keys, or optional archive DSNs.
  processHandle=spawn(process.execPath,[join(app,"server.js")],{cwd:app,env:{
    PATH:process.env.PATH || "/usr/bin:/usr/local/bin",HOME:dir,NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1",
    PORT:"3000",HOSTNAME:"127.0.0.1",BACKEND_URL:backend,SOLANA_TRADE_DB_PATH:file,DEV_DOSSIER_CHAIN_DB_PATH:file,
  },stdio:["ignore","pipe","pipe"]});
  for(const stream of [processHandle.stdout,processHandle.stderr])stream.on("data",b=>{output=(output+b.toString()).slice(-4000);});
  const origin="http://127.0.0.1:3000";
  const url=(mint)=>origin+"/api/trade/dev-history?view=dossier&mint="+mint;
  let ready=false;
  for(let n=0;n<40&&!ready;n++){
    if(processHandle.exitCode!=null)throw Error("Standalone exited during startup");
    try{const r=await fetch(url(missing),{signal:AbortSignal.timeout(800),redirect:"manual"});ready=r.status===401;await r.arrayBuffer();}
    catch{} if(!ready)await wait(250);
  }
  assert.ok(ready,"Standalone not ready");
  let count=0;
  async function check(label,target,status,credential=null,extra={},bodyCheck=null){
    const headers={...(credential?{authorization:"Bearer "+credential}:{}),...extra};
    const r=await fetch(target,{headers,signal:AbortSignal.timeout(5000),redirect:"manual"});
    assert.equal(r.status,status,label);
    const data=await r.json();bodyCheck?.(data,r);count++;
  }
  const id=(n)=>({"x-real-ip":"192.0.2."+n,"sec-fetch-site":"same-origin"});
  await check("missing token",url(missing),401);
  await check("expired subscription",url(missing),403,"fixture-expired",id(2));
  await check("200 active=false never authorizes",url(missing),403,"fixture-false",id(3));
  await check("proxy HTML 200 never authorizes",url(missing),503,"fixture-html",id(4));
  await check("cross-site denied",url(missing),403,"fixture-active",{"sec-fetch-site":"cross-site",origin:"https://another.invalid"});
  await check("invalid mint",url("1".repeat(33)),400,"fixture-active",id(6));
  await check("unexpected refresh parameter",url(missing)+"&refresh=1",400,"fixture-active",id(7));
  await check("wrong view must not hit legacy path",url(missing).replace("view=dossier","view=live"),400,"fixture-active",id(8));
  await check("authorized no evidence",url(missing),200,null,{...id(9),cookie:"potapoff_access_token=fixture-active"},(d,r)=>{
    assert.equal(d.status,"unavailable");assert.equal(d.mint,missing);assert.equal(d.creator.address,null);
    assert.equal(r.headers.get("cache-control"),"private, no-store, max-age=0");
  });
  await check("compiled route decodes genuine saved create_v2 and reads synthetic prior outcomes",url(current),200,"fixture-active",id(10),(d,r)=>{
    assert.equal(d.version,1);assert.equal(d.status,"partial");assert.equal(d.creator.evidence,"verified");
    assert.equal(d.creator.address,creator);assert.equal(d.creator.reference,fixture.signature);
    assert.equal(d.coverage.verified,1);assert.equal(d.launches[0].mint,older);
    assert.equal(d.launches[0].return1hPct,-25);assert.equal(d.launches[0].return24hPct,50);
    assert.equal(d.coverage.known24h,1);assert.equal(d.baseline.returns24h.median,null);
    assert.match(r.headers.get("cache-control"),/no-store/);
  });
  await check("cached result still denies absent auth",url(current),401);
  await check("cached result still denies expired auth",url(current),403,"fixture-expired",id(11));
  // Bound window crossing: begin repeated calls just after the current minute if
  // near rollover, to avoid a rare false failure of the fixed-window limiter.
  const remain=60_000-Date.now()%60_000;if(remain<5000)await wait(remain+100);
  for(let i=0;i<6;i++)await check("rate allowance "+(i+1),url(current),200,"fixture-active",id(12));
  await check("seventh same-IP request limited",url(current),429,"fixture-active",id(12));
  assert.equal(hash(readFileSync(file)),before,"archive bytes changed");
  assert.ok(authCalls.length>0&&authCalls.every(x=>x.path==="/api/v1/users/access"&&x.method==="GET"),"Unexpected backend path");
  console.log(`PASS: ${count} real built-server HTTP scenarios. Genuine prior raw fixture and synthetic price observations verified; DB SHA unchanged.`);
}catch(err){
  console.error("Offline standalone canary failed:",err.message);
  console.error(output);
  process.exitCode=1;
}finally{
  if(processHandle?.exitCode==null&&processHandle){processHandle.kill("SIGTERM");await Promise.race([new Promise(r=>processHandle.once("exit",r)),wait(500)]);if(processHandle.exitCode==null)processHandle.kill("SIGKILL");}
  await new Promise(resolve=>{auth.close(resolve);auth.closeAllConnections();});
  rmSync(dir,{recursive:true,force:true});
}
