// Operator-only. Never start automatically or in CI. Uses the project's existing auth UI.
// Does not inspect, export or print credentials, session state, profile names or proxies.
"use strict";
const path=require("node:path"),fs=require("node:fs"),https=require("node:https"),{fork}=require("node:child_process"),{createRequire}=require("node:module"), readline=require("node:readline/promises");
const alias="potapoff-direct-reader";
async function routeCheck(){
 return await new Promise(resolve=>{
    let done=false;const close=x=>{if(!done){done=true;clearTimeout(timer);resolve(x)}};
    const req=https.request("https://x.com/robots.txt",{method:"HEAD",agent:new https.Agent({keepAlive:false}),timeout:5000},res=>{
      res.resume(); const code=res.statusCode||0;close(code>=200&&code<400);
    });const timer=setTimeout(()=>{req.destroy();close(false)},5500);req.on("timeout",()=>{req.destroy();close(false)});req.on("error",()=>close(false));req.end();});
}
async function main(){
 if(process.argv.length!==4||process.argv[2]!=="--open"||!process.stdin.isTTY||!process.stdout.isTTY){console.log("Owner-operated only: node open-private-x-reader.cjs --open <path-to-x-collector>");return;}
 const dir=path.resolve(process.argv[3]),script=path.join(dir,"scripts/x-login-web.cjs");
 const rq=createRequire(path.join(dir,"package.json"));
 if(!fs.existsSync(script)){console.log("Project login UI not found. Stopped.");return;}
 if(!await routeCheck()){console.log("A direct HTTPS response from x.com was not verified. Nothing started or changed.");return;}
 const local=rq("dotenv").parse(fs.readFileSync(path.join(dir,".env")));
 if(!local.DATABASE_URL||!local.MASTER_KEY){console.log("Private local collector configuration missing. No login started.");return;}
 const {Client}=rq("pg");const c=new Client({connectionString:local.DATABASE_URL,connectionTimeoutMillis:1500,statement_timeout:2000,options:"-c default_transaction_read_only=on"});
 try{await c.connect();
 const r=await c.query("select exists(select 1 from public.x_accounts where name=$1) as used,exists(select 1 from information_schema.columns where table_schema='public' and table_name='x_accounts' and column_name='role') as roles",[alias]);
 if(r.rows[0].used||!r.rows[0].roles){console.log("New dedicated name unavailable or collector roles unsupported. No changes; do not cycle accounts.");return;}
 }finally{await c.end().catch(()=>{});}
 const terminal=readline.createInterface({input:process.stdin,output:process.stdout});
 try{
 if((await terminal.question("Open a new private login for YOUR ONE authorized X account (role: collector only)? Type OPEN: ")).trim()!=="OPEN"){console.log("Cancelled.");return;}
 console.log("Use ONLY the application's new window to log in. Do not copy cookies, passwords or codes here. Never use a second X account to bypass a restriction.");
 const env={...process.env,X_COLLECTOR_ENV:path.join(dir,".env")};
 const child=fork(script,[alias,"collector"],{cwd:dir,env,stdio:["ignore","ignore","ignore","ipc"]});
 let ready=false,saving=false;
 const timer=setTimeout(()=>child.kill(),5*60*1000);timer.unref();
 const closed=new Promise(resolve=>{
 child.on("error",()=>{console.log("Login helper unavailable.");resolve()});
 child.on("message",async m=>{if(!m||typeof m!=="object")return;
 // Never print the helper's payload. Only pre-defined outcomes are exposed.
 if(m.status==="done"){console.log("Collector-only session saved in the project. Local worker is not enabled by this helper.");return;}
 if(m.status==="failed"){console.log("Login did not complete. No additional attempt was started.");return;}
 if(m.status==="waiting"&&!ready){ready=true;
  const answer=await terminal.question("When X login is complete in the window, type SAVE to store it encrypted locally, or CANCEL: ").catch(()=>"CANCEL");
  if(answer.trim()!=="SAVE"){child.kill();return;}
  if(child.connected&&!saving){saving=true;child.send({action:"finish"});}
 }else if(m.status==="waiting"&&saving){console.log("Could not verify this login. Closing without retry.");child.kill();}
 });child.once("exit",()=>resolve());});
 try{await closed;}finally{clearTimeout(timer);if(child.connected)child.kill();}
 }finally{terminal.close();}
}
if(require.main===module)main().catch(()=>{console.error("Local preflight/login unavailable. No credentials were printed.");process.exitCode=1;});
