import {parseArgs} from "node:util";
import {pathToFileURL} from "node:url";
import {setTimeout as sleep} from "node:timers/promises";
import Database from "better-sqlite3";
import {isSolanaPublicKey,isSolanaSignature} from "@claude-project/contracts";
import {fetchLaunches,fetchSwaps,positiveRawInteger,evaluate} from "./extract-backtest.mjs";
import {inspectLaunches} from "./extract-rpc.mjs";
import {socialSnapshots} from "./unified-rating.mjs";
import {walletSnapshot} from "./capture-smart-money.mjs";
import {localWalletReport} from "./wallet-report.mjs";

const entry=360;
const horizons={"15m":900,"1h":3600,"6h":21600,"24h":86400};
// The existing developer model also needs a quote exactly one hour after creation.
const offsets=[entry,3600,...Object.values(horizons).map(h=>entry+h)];
const seconds=()=>Math.floor(Date.now()/1000);

export function initialize(db){
  const existing=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
  if(existing.length && !existing.some(t=>t.name==="rating_freeze_v1"))throw Error("wrong_state_database");
  db.exec(`
    CREATE TABLE IF NOT EXISTS rating_freeze_v1(
      mint TEXT PRIMARY KEY,created INTEGER NOT NULL,captured INTEGER NOT NULL,
      score REAL,rating TEXT NOT NULL,context TEXT NOT NULL,
      CHECK(captured>=created+300 AND captured<created+360));
    CREATE INDEX IF NOT EXISTS rating_time ON rating_freeze_v1(created);
    CREATE TABLE IF NOT EXISTS rating_windows_v1(
      mint TEXT NOT NULL,offset_s INTEGER NOT NULL,due INTEGER NOT NULL,next_try INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,finished INTEGER,price REAL,observations INTEGER,context TEXT,
      PRIMARY KEY(mint,offset_s));
    CREATE INDEX IF NOT EXISTS rating_due ON rating_windows_v1(finished,next_try);
  `);
}

export function quote(rows){
  const seen=new Set();
  let tokens=0n,lamports=0n;
  for(const t of rows){
    const amount=positiveRawInteger(t.tokens),sol=positiveRawInteger(t.lamports);
    if(!amount || !sol || !isSolanaSignature(t.signature) || seen.has(t.signature))return null;
    seen.add(t.signature);
    tokens+=amount;lamports+=sol;
  }
  return tokens?Number(lamports)/Number(tokens):null;
}

function history(db,before){
  const prior=db.prepare(`SELECT f.context AS launch,b.context AS buy,e.context AS exit
    FROM rating_freeze_v1 f
    LEFT JOIN rating_windows_v1 b ON b.mint=f.mint AND b.offset_s=360 AND b.finished<=?
    LEFT JOIN rating_windows_v1 e ON e.mint=f.mint AND e.offset_s=3600 AND e.finished<=?
    WHERE f.captured<=? ORDER BY f.created DESC,f.mint LIMIT 590`).all(before,before,before);
  const launches=[],trades=[],audit=[];
  for(const row of prior){
    const item=JSON.parse(row.launch);
    const events=[...item.early,...JSON.parse(row.buy??"[]"),...JSON.parse(row.exit??"[]")];
    if(trades.length+events.length>60000)break;
    launches.push(item.launch);audit.push(item.identity);
    trades.push(...events);
  }
  return {launches,trades,audit};
}

export async function freeze(db,api,clock=seconds){
  const now=clock();
  const recent=await api.discover(now-340,now-299);
  const exists=db.prepare("SELECT 1 FROM rating_freeze_v1 WHERE mint=?");
  const batch=recent.filter(l=>l.created>=now-340 && l.created<=now-300 && !exists.get(l.mint)).slice(0,10);
  const status={selected:batch.length,saved:0,expired:0,unverified:0,limited:recent.length>10};
  if(!batch.length)return status;
  const from=Math.min(...batch.map(l=>l.created));
  const [audit,swaps,signals]=await Promise.all([
    api.inspect(batch),api.swaps(batch,from,now),api.signals(batch),
  ]);
  const previous=history(db,from);
  const items=[];
  for(const [i,l] of batch.entries()){
    const a=audit[i];
    if(!a?.creatorSigned || a.status!=="verified_instruction" || a.mint!==l.mint ||
       a.signature!==l.signature || a.slot!==Number(l.slot) || a.created!==l.created){
      status.unverified++;continue;
    }
    const launch={...l,creator:a.creator};
    const identity={mint:l.mint,signature:a.signature,created:a.created,slot:a.slot,creator:a.creator,
      creatorSigned:true,status:a.status};
    const early=swaps.filter(t=>t.mint===l.mint && Number(t.at)>=l.created && Number(t.at)<l.created+300);
    items.push({launch,identity,early});
  }
  if(!items.length)return status;
  const report=evaluate({launches:previous.launches.concat(items.map(i=>i.launch)),
    trades:previous.trades.concat(items.flatMap(i=>i.early))},signals,
    previous.audit.concat(items.map(i=>i.identity)));
  const byId=new Map(report.unifiedRating.tokens.map(t=>[t.tokenId,t]));
  const insert=db.prepare(`INSERT INTO rating_freeze_v1 VALUES(?,?,?,?,?,?) ON CONFLICT(mint) DO NOTHING`);
  const enqueue=db.prepare("INSERT INTO rating_windows_v1(mint,offset_s,due,next_try) VALUES(?,?,?,?)");
  db.transaction(()=>{
    for(const item of items){
      const {mint,created}=item.launch;
      const rating=byId.get("solana:"+mint);
      // Cross-sectional ranks are not stable across batches.
      const payload=JSON.stringify({...rating,rank:null,policy:report.unifiedRating.policy});
      const context=JSON.stringify(item);
      const captured=clock();
      if(captured<created+300 || captured>=created+entry){status.expired++;continue;}
      if(!insert.run(mint,created,captured,rating.score,payload,context).changes)continue;
      for(const offset of offsets){
        const due=created+offset+60;
        enqueue.run(mint,offset,due,due+60);
      }
      status.saved++;
    }
  })();
  return status;
}

// A quote spans exactly one minute. A failed HTTP request never becomes a missing price.
export async function settle(db,api,clock=seconds){
  const status={settled:0,missing:0,retry:0};
  for(const offset of offsets){
    const jobs=db.prepare(`SELECT mint,due-60 AS start,attempts FROM rating_windows_v1
      WHERE finished IS NULL AND offset_s=? AND next_try<=? ORDER BY next_try,mint LIMIT 50`).all(offset,clock());
    if(!jobs.length)continue;
    const start=jobs[0].start;
    const group=jobs[0].attempts?[jobs[0]]:jobs.filter(j=>j.start>=start && j.start<start+300 && !j.attempts);
    let swaps;
    try{
      swaps=await api.swaps(group,start,Math.max(...group.map(j=>j.start))+60);
    }catch(error){
      if(/^extract_http_40[13]$/.test(error.message))throw error;
      const retry=db.prepare(`UPDATE rating_windows_v1 SET attempts=attempts+1,next_try=?
        WHERE mint=? AND offset_s=? AND finished IS NULL`);
      for(const j of group)retry.run(clock()+300,j.mint,offset);
      status.retry+=group.length;
      continue;
    }
    const save=db.prepare(`UPDATE rating_windows_v1 SET finished=?,price=?,observations=?,context=?
      WHERE mint=? AND offset_s=? AND finished IS NULL`);
    db.transaction(()=>{
      for(const job of group){
        const rows=swaps.filter(t=>t.mint===job.mint && Number(t.at)>=job.start && Number(t.at)<job.start+60);
        const price=quote(rows);
        const context=(offset===entry || offset===3600) && price!==null?JSON.stringify(rows):null;
        if(save.run(clock(),price,rows.length,context,job.mint,offset).changes){
          status.settled++;
          if(price===null)status.missing++;
        }
      }
    })();
  }
  return status;
}

function metrics(rows){
  const evaluated=rows.filter(r=>r.status==="observed");
  const values=evaluated.map(r=>r.changePct);
  return {total:rows.length,evaluated:values.length,
    missing:rows.filter(r=>r.status==="missing").length,
    pending:rows.filter(r=>r.status==="pending").length,
    winRate:values.length?values.filter(x=>x>0).length/values.length:null,
    meanReturnPct:values.length?values.reduce((a,b)=>a+b,0)/values.length:null};
}

export function detail(db,mint){
  if(!isSolanaPublicKey(mint))throw Error("invalid_mint");
  const row=db.prepare("SELECT created,captured,rating FROM rating_freeze_v1 WHERE mint=?").get(mint);
  if(!row)throw Error("unknown_mint");
  const windows=db.prepare(`SELECT offset_s,due-60 AS start,finished,attempts,price,observations,next_try
    FROM rating_windows_v1 WHERE mint=?`).all(mint);
  const describe=offset=>{
    const {start,finished,attempts,price,observations,next_try}=windows.find(w=>w.offset_s===offset);
    return {start,endExclusive:start+60,finished,attempts,price,observations,
      nextTry:finished===null?next_try:null,status:finished===null?"pending":price===null?"missing":"observed"};
  };
  const base=describe(entry);
  const outcomes={};
  for(const [name,delay] of Object.entries(horizons)){
    const exit=describe(entry+delay);
    outcomes[name]={...exit,changePct:base.price && exit.price?100*(exit.price/base.price-1):null};
  }
  return {mint,created:row.created,captured:row.captured,rating:JSON.parse(row.rating),entry:base,outcomes};
}

export function summary(db){
  const result={};
  for(const [name,delay] of Object.entries(horizons)){
    const rows=db.prepare(`SELECT f.score,b.price AS entry,e.price AS exit,b.finished AS b,e.finished AS e
      FROM rating_freeze_v1 f JOIN rating_windows_v1 b ON b.mint=f.mint AND b.offset_s=360
      JOIN rating_windows_v1 e ON e.mint=f.mint AND e.offset_s=?`).all(entry+delay)
      .map(r=>({...r,status:r.b===null || r.e===null?"pending":
        r.entry===null || r.exit===null?"missing":"observed",
        changePct:r.entry && r.exit?100*(r.exit/r.entry-1):null}));
    const rated=rows.filter(r=>r.score!==null);
    result[name]={all:metrics(rows),rated:metrics(rated),
      bands:[0,25,50,75].map(low=>({low,...metrics(rated.filter(r=>r.score>=low && (low===75 || r.score<low+25)))}))};
  }
  const recent=db.prepare("SELECT mint,created,captured,score FROM rating_freeze_v1 ORDER BY created DESC,mint LIMIT 20").all();
  return {...result,recent};
}

async function currentSocial(env){
  if(!env.TG_SOURCE_DATABASE_URL)return [];
  const [{default:pg},{postgresSourcePoolOptions},{sourceReport}]=await Promise.all([
    import("pg"),import("./etl-connections.mjs"),import("./source-ranking-report.mjs")]);
  const clients=[];
  async function reader(platform){
    const c=new pg.Client(postgresSourcePoolOptions(platform,false,env));
    clients.push(c);
    await c.connect();
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    return c;
  }
  try{
    const asOf=Date.now(),tg=await reader("tg");
    const reports=[await sourceReport("tg",tg,tg,asOf,new Map(),true)];
    if(env.X_SOURCE_DATABASE_URL)
      reports.push(await sourceReport("x",await reader("x"),tg,asOf,new Map(),true));
    return socialSnapshots(reports,asOf,Date.now());
  }finally{await Promise.allSettled(clients.map(c=>c.end()));}
}

function providers(env){
  const key=env.EXTRACT_API_KEY;
  if(!/^exr_[a-f0-9]{32}$/.test(key))throw Error("invalid_extract_key");
  return {
    discover:(start,end)=>fetchLaunches(start,end,11,key),
    inspect:batch=>inspectLaunches(batch,key),
    swaps:(batch,start,end)=>fetchSwaps(batch,start,end,key),
    async signals(batch){
      const social=currentSocial(env).catch(()=>{console.error("social_capture_failed");return [];});
      const wallets=[];
      if(env.SOLANA_TRADE_DB_PATH){
        for(const {mint} of batch){
          try{wallets.push(walletSnapshot(localWalletReport({mint,limit:1},env)));}
          catch{console.error("wallet_capture_unavailable");}
        }
      }
      return wallets.concat(await social);
    },
  };
}

export async function tick(db,api,clock=seconds){
  const [capture,results]=await Promise.allSettled([freeze(db,api,clock),settle(db,api,clock)]);
  if(capture.status==="rejected")throw capture.reason;
  if(results.status==="rejected")throw results.reason;
  return {capture:capture.value,results:results.value};
}

async function main(){
  const {values}=parseArgs({options:{state:{type:"string"},mint:{type:"string"},"settle-only":{type:"boolean"},watch:{type:"boolean"},report:{type:"boolean"}}});
  if(!values.state || values.state===":memory:" || (values.watch && values.report) || (values.mint && !values.report) || (values["settle-only"] && (values.report || values.watch)))throw Error("invalid_options");
  process.umask(0o077);
  const db=new Database(values.state,{readonly:!!values.report,timeout:5000});
  try{
    if(values.report){
      console.log(JSON.stringify(db.transaction(()=>values.mint?detail(db,values.mint):summary(db))(),null,2));
      return;
    }
    const api=providers(process.env);
    initialize(db);
    if(values["settle-only"]){
      const result=await settle(db,api);
      console.log(JSON.stringify(result));
      if(result.retry)process.exitCode=1;
      return;
    }
    console.log(JSON.stringify({sources:{market:true,tg:!!process.env.TG_SOURCE_DATABASE_URL,
      x:!!process.env.TG_SOURCE_DATABASE_URL && !!process.env.X_SOURCE_DATABASE_URL,
      wallet:!!process.env.SOLANA_TRADE_DB_PATH}}));
    let stop=false;
    const abort=new AbortController();
    const finish=()=>{stop=true;abort.abort();};
    process.once("SIGTERM",finish);process.once("SIGINT",finish);
    do{
      try{
        const result=await tick(db,api);
        console.log(JSON.stringify({at:new Date(),...result}));
        if(result.results.retry && !values.watch)process.exitCode=1;
      }catch(error){
        if(!values.watch || /^extract_http_40[13]$/.test(error.message))throw error;
        console.error("monitor_cycle_failed");
      }
      if(values.watch && !stop)await sleep(15000,null,{signal:abort.signal}).catch(()=>{});
    }while(values.watch && !stop);
  }finally{db.close();}
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  main().catch(error=>{
    console.error(/^(invalid_options|invalid_mint|unknown_mint|invalid_extract_key|wrong_state_database|extract_http_\d{3})$/.test(error.message)?
      error.message:"monitor_failed");process.exitCode=1;
  });
}
