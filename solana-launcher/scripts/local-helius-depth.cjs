"use strict";
// This optional endpoint never runs from the primary Analyze click, tab changes, or a GET.
// A credit here is an estimate on our local budget, NOT the Helius account balance.
const path=require("node:path");
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const ADDRESS=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/,CURSOR=/^\d{1,20}:\d{1,9}$/;
const PAGE=100,ESTIMATE_PER_PAGE=10;
const err=(code,status)=>Object.assign(Error(code),{status,code});
function configuredInt(value,lower,upper){if(!/^\d+$/.test(String(value)))return null;const n=Number(value);return Number.isSafeInteger(n)&&n>=lower&&n<=upper?n:null;}
function depthConfig(env=process.env){
 if(env.LOCAL_ANALYSIS_DEPTH_ENABLED!=="1")return null;
 const maxPages=configuredInt(env.LOCAL_ANALYSIS_DEPTH_MAX_PAGES,2,10),userDaily=configuredInt(env.LOCAL_ANALYSIS_DEPTH_USER_DAILY_ESTIMATE,20,100);
 const ledger=env.LOCAL_ANALYSIS_DEPTH_LEDGER_PATH;
 if(!maxPages||!userDaily||maxPages*10>userDaily||typeof ledger!=="string"||!path.isAbsolute(ledger)||path.basename(ledger)!=="helius-depth-budget.sqlite")return null;
 return {maxPages,userDaily,ledger};
}
function depthInput(v,cfg){
 if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).sort().join()!=="creditLimit,mint,pages"||typeof v.mint!=="string"||!ADDRESS.test(v.mint)||
 !Number.isSafeInteger(v.pages)||v.pages<2||v.pages>cfg.maxPages||v.creditLimit!==v.pages*ESTIMATE_PER_PAGE)throw err("invalid_depth_or_credit_limit",400);
 return v;
}
// One new dedicated SQLite file on a trusted shared *local* volume. No schema writes to a users/trade DB.
// Reserve the entire upper estimate once, fail closed; an abandoned request does not re-spend its receipt.
// Config applies to this additional history feature only; the bridge's own persisted global daily budget still applies.
function reserveDepth({dbPath,principal,receipt,mint,pages,userDaily,open=null,now=Date.now()}){
 if(!UUID.test(principal)||!UUID.test(receipt)||!ADDRESS.test(mint)||!Number.isSafeInteger(pages)||pages<2||pages>10||
  !Number.isSafeInteger(userDaily)||userDaily<20||userDaily>100||pages*10>userDaily)throw err("invalid_budget_subject",400);
 let db,began=false;
 try{
  db=open?open(dbPath):new (require("better-sqlite3"))(dbPath);
  db.exec("PRAGMA busy_timeout=1000; CREATE TABLE IF NOT EXISTS helius_depth_v1 (principal TEXT NOT NULL, receipt TEXT NOT NULL, utc_day TEXT NOT NULL, mint TEXT NOT NULL, credits INTEGER NOT NULL CHECK(credits BETWEEN 20 AND 100), PRIMARY KEY(principal,receipt)); CREATE INDEX IF NOT EXISTS helius_depth_day ON helius_depth_v1(utc_day,principal);");
  db.exec("BEGIN IMMEDIATE");began=true;
  const day=new Date(now).toISOString().slice(0,10),keep=new Date(now-7*86400000).toISOString().slice(0,10);
  db.prepare("DELETE FROM helius_depth_v1 WHERE utc_day < ?").run(keep);
  if(db.prepare("SELECT 1 AS found FROM helius_depth_v1 WHERE principal=? AND receipt=?").get(principal,receipt))throw err("history_receipt_used_no_retry",409);
  const used=db.prepare("SELECT COALESCE(SUM(credits),0) AS used FROM helius_depth_v1 WHERE utc_day=? AND principal=?").get(day,principal).used;
  if(used+pages*10>userDaily)throw err("user_daily_history_budget_reached",429);
  db.prepare("INSERT INTO helius_depth_v1(principal,receipt,utc_day,mint,credits) VALUES (?,?,?,?,?)").run(principal,receipt,day,mint,pages*10);
  db.exec("COMMIT");began=false;return pages*10;
 }catch(e){if(began)try{db.exec("ROLLBACK")}catch{}if(e.status)throw e;throw err("history_budget_unavailable",503);}
 finally{if(db)try{db.close()}catch{}}
}
function stopReason(e,signal){
 if(signal?.aborted)return signal.reason?.name==="TimeoutError"?"deadline":"cancelled";
 const m=String(e?.message||"");
 if(/429|quota_or_rate|budget_or_rate/.test(m))return "rate_or_budget";
 if(/timeout|deadline/i.test(m)||e?.name==="TimeoutError")return "deadline";
 if(/invalid|cursor/i.test(m))return "invalid_provider_page";
 return "provider_unavailable";
}
async function readDepth({mint,pages,signal,readPage,onPage}){
 // Inputs must be operator-capped and pre-reserved by reserveDepth BEFORE starting.
 if(typeof mint!=="string"||!ADDRESS.test(mint)||!Number.isSafeInteger(pages)||pages<2||pages>10)throw err("invalid_history_range",400);
 const rows=new Map(),conflicts=new Set(),sigs=new Set(),cursors=new Set();let cursor=null,more=null,scanned=0,hits=0,accepted=0,reason="page_limit",attempts=0;
 for(let i=0;i<pages;i++){
  if(signal?.aborted){reason=stopReason(null,signal);break;}
  let page;try{attempts++;page=await readPage(mint,{limit:PAGE,cursor,signal});}catch(e){reason=stopReason(e,signal);break;}
  const c=page.payload?.previewCoverage;
  if(!c||!Array.isArray(c.confirmedSwaps)||!Array.isArray(c.observedTransactions)||c.pageLimit!==PAGE||page.payload.mint!==mint||
   !Number.isSafeInteger(c.recordsRead)||c.recordsRead<0||c.recordsRead>PAGE||c.confirmedSwaps.length!==c.verifiedSwapsTotal||c.verifiedSwapsTotal>c.recordsRead||
   c.observedTransactions.length>c.recordsRead||(page.nextCursor!==null&&!CURSOR.test(page.nextCursor))){reason="invalid_provider_page";break;}
  const prev=sigs.size;for(const x of c.observedTransactions)sigs.add(x.signature);
  for(const x of c.confirmedSwaps){
   if(conflicts.has(x.signature))continue;
   if(rows.has(x.signature)&&JSON.stringify(rows.get(x.signature))!==JSON.stringify(x)){rows.delete(x.signature);conflicts.add(x.signature);continue;}
   rows.set(x.signature,x);
  }
  accepted++;scanned+=c.recordsRead;if(page.cacheState==="hit"||page.cacheState==="joined")hits++;more=Boolean(page.nextCursor);
  if(onPage)onPage({pagesRead:accepted,recordsRead:scanned,confirmedUniqueSwaps:rows.size});
  if(!more){reason="provider_cursor_exhausted";break;}
  if(cursors.has(page.nextCursor)){reason="repeated_cursor";break;}
  if(i>0&&c.observedTransactions.length>0&&sigs.size===prev){reason="no_progress";break;}
  cursors.add(page.nextCursor);cursor=page.nextCursor;
 }
 return {mint,scope:"bounded_address_history_pump_settlement",status:accepted?"partial":"unavailable",historyComplete:false,
  requestedPages:pages,pagesRead:accepted,pageSize:PAGE,recordsRead:scanned,uniqueObservedTransactions:sigs.size,
  confirmedSwaps:[...rows.values()].sort((a,b)=>b.timestamp-a.timestamp||a.signature.localeCompare(b.signature)),conflictingProofs:conflicts.size,
  providerHasMore:more,stopReason:reason,estimatedCreditCeiling:pages*ESTIMATE_PER_PAGE,pageAttempts:attempts,cachedOrJoinedPages:hits};
}
module.exports={UUID,depthConfig,depthInput,reserveDepth,readDepth};
