
"use strict";
// Actual compiled Next route, synthetic loopback TEST API only; no live token/DB.
const fs=require("node:fs"),path=require("node:path"),http=require("node:http"),crypto=require("node:crypto");
const {spawn}=require("node:child_process"),assert=require("node:assert/strict");
const stage=path.resolve(process.argv[2]);assert(process.platform==="win32"&&process.arch==="x64"&&process.version==="v24.18.0");
const manifest=JSON.parse(fs.readFileSync(path.join(stage,"source-manifest.json"),"utf8"));
assert.equal(manifest.base_checkout_sha256,"da528245418cfc4f6c42271bffc888d9d0841ed07f691ab4d7781314e9440aca");
const bot="123456:"+crypto.randomBytes(32).toString("hex"),internal=crypto.randomBytes(32).toString("hex"),front=crypto.randomBytes(32).toString("hex");
let backend,ui,enabled=false,failSync=false,order=null;const calls={create:0,complete:0,sync:0};
function signed(){
 const u={auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id:987651234,username:"Fixture_Name"})};
 const k=crypto.createHmac("sha256","WebAppData").update(bot).digest();
 u.hash=crypto.createHmac("sha256",k).update(Object.entries(u).sort(([a],[b])=>a.localeCompare(b)).map(([a,b])=>a+"="+b).join("\n")).digest("hex");
 return new URLSearchParams(u).toString();
}
const server=http.createServer((q,s)=>{
 let chunks=[];q.on("data",b=>chunks.push(b));q.on("end",()=>{
  const out=(code,v)=>{s.writeHead(code,{"Content-Type":"application/json","Cache-Control":"no-store"});s.end(JSON.stringify(v));};
  if(q.url==="/api/v1/subscriptions/settings"&&q.method==="GET"&&q.headers["x-api-key"]===internal)return out(200,{free_demo_enabled:true,demo_days:7,monthly_price_sol:"0",monthly_price_usdt:"0"});
  let b;try{b=JSON.parse(Buffer.concat(chunks).toString())}catch{return out(400,{})}
  if(q.url==="/api/v1/subscriptions/orders"&&q.headers["x-api-key"]===internal){
    calls.create++;if(b.currency!=="DEMO"||b.total_amount!==0||b.access_days!==7||order)return out(409,{});
    order={payload:b.payload,login:b.login,currency:"DEMO",total_amount:0,access_days:7,status:"pending",password:null,subscription_expires_at:"2027-01-06T00:00:00Z"};
    return out(200,order);
  }
  if(order&&q.url==="/api/v1/subscriptions/orders/"+order.payload+"/complete"&&q.headers["x-api-key"]===internal){
    calls.complete++;assert.equal(order.status,"pending");order.status="paid";order.password=b.password;return out(200,{...order,password:enabled?null:order.password});
  }
  if(q.url==="/api/v1/test-admin/core-credential-sync"&&q.headers["x-test-credential-sync-front-key"]===front){
    calls.sync++;
    if(!order||order.status!=="paid")return out(404,{error:"NO_PAID_TEST_GRANT"});
    if(b.login!==order.login)return out(409,{error:"TEST_CORE_SYNC_DENIED"});
    if(failSync)return out(503,{error:"TEST_CORE_SYNC_PENDING"});
    if(order.delivered)return out(409,{error:"TEST_CORE_SYNC_DENIED"});
    order.delivered=true;return out(200,{mode:"DEMO",status:"paid",payload:order.payload,login:order.login,password:order.password,subscriptionExpiresAt:order.subscription_expires_at,websiteReady:true,handoffAvailable:false});
  }
  return out(403,{});
 });
});
const listen=(s,p)=>new Promise((r,j)=>{s.once("error",j);s.listen(p,"127.0.0.1",r)});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function stop(){if(ui&&ui.exitCode===null){ui.kill();await new Promise(r=>{const t=setTimeout(r,5000);ui.once("exit",()=>{clearTimeout(t);r()})})}ui=null}
const keep=new Set(["PATH","SYSTEMROOT","WINDIR","TEMP","TMP","COMSPEC","PATHEXT","USERPROFILE","APPDATA","LOCALAPPDATA","HOME","SYSTEMDRIVE","NUMBER_OF_PROCESSORS","PROCESSOR_ARCHITECTURE"]);
async function start(sync){
 enabled=sync;const reservation=http.createServer();await listen(reservation,3311);await new Promise(r=>reservation.close(r));
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>keep.has(k.toUpperCase())));
 Object.assign(env,{NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1",HOSTNAME:"127.0.0.1",PORT:"3311",POTAPOFF_MINIAPP_TEST_PROFILE:"1",BACKEND_URL:"http://127.0.0.1:8311",TELEGRAM_BOT_TOKEN:bot,SUBSCRIPTION_INTERNAL_KEY:internal,POTAPOFF_TEST_CORE_SYNC_ENABLED:sync?"1":"0",POTAPOFF_TEST_SYNC_FRONT_KEY:front});
 const standalone=path.join(stage,".next","standalone");ui=spawn(process.execPath,[path.join(standalone,"server.js")],{cwd:standalone,env,stdio:["ignore","ignore","ignore"],windowsHide:true});
 for(let i=0;i<60;i++){if(ui.exitCode!==null)throw Error("checkout fixture exited");try{if((await fetch("http://127.0.0.1:3311/",{signal:AbortSignal.timeout(1000)})).ok)return}catch{}await delay(400)}
 throw Error("checkout fixture startup timeout");
}
async function issue(login,raw=signed()){
 const r=await fetch("http://127.0.0.1:3311/api/miniapp/create-invoice",{method:"POST",headers:{"Content-Type":"application/json","Origin":"http://127.0.0.1:3311"},body:JSON.stringify({initData:raw,login,method:"DEMO"}),signal:AbortSignal.timeout(20000)});
 return [r.status,await r.json(),r.headers.get("cache-control")];
}
(async()=>{
 try{
  await listen(server,8311);
  await start(false);
  let [status,b,cache]=await issue("fixture_default");assert.equal(status,200);assert.equal(b.websiteReady,false);assert.match(b.password,/^[A-Z0-9]{32}$/);assert.equal(cache,"no-store");assert.deepEqual(calls,{create:1,complete:1,sync:0});
  await stop();order=null;calls.create=calls.complete=calls.sync=0;failSync=true;await start(true);
  [status,b]=await issue("fixture_sync",signed().replace("Fixture_Name","Tampered_Name"));assert.equal(status,401);assert.deepEqual(calls,{create:0,complete:0,sync:0});
  [status,b]=await issue("fixture_sync");assert.equal(status,503);assert.equal(b.error,"TEST_CORE_SYNC_PENDING");assert.equal("password" in b,false);assert.deepEqual(calls,{create:1,complete:1,sync:2});
  failSync=false;[status,b]=await issue("fixture_sync");assert.equal(status,200);assert.equal(b.websiteReady,true);assert.equal(b.password,order.password);assert.deepEqual(calls,{create:1,complete:1,sync:3});
  [status,b]=await issue("fixture_sync");assert.equal(status,409);assert.equal("password" in b,false);assert.deepEqual(calls,{create:1,complete:1,sync:4});
  fs.writeFileSync(path.join(stage,"checkout-fixture-verified.json"),JSON.stringify({verified:true,fixtureOnly:true,sourceSha:manifest.base_checkout_sha256,defaultOff:true,pendingNoPassword:true,exactRetryNoNewGrant:true,oneDelivery:true,signedTamperDenied:true,calls},null,2));
  console.log("PASS actual compiled Next checkout fixture: default-off, signed tamper, pending redaction, exact retry and once-only delivery");
 }finally{await stop();server.closeAllConnections();await new Promise(r=>server.close(r))}
})().catch(e=>{console.error(e.message);process.exitCode=1});

