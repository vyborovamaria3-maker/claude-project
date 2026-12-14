import {test} from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {initialize,freeze,settle,tick,summary,detail,quote} from "../scripts/rating-monitor.mjs";

const start=1700000000;
const key=c=>"1".repeat(31)+c;
const sig=c=>"1".repeat(63)+c;
const creator=key("C");
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),"monitor-"));
  const file=join(dir,"state.sqlite");
  let db=new Database(file);
  initialize(db);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const all=[..."JKLM"].map((c,i)=>({mint:key(c),creator,created:start+i*5000,slot:100+i*10000,signature:sig(c)}));
  const clocks={now:start+301};
  const clock=()=>clocks.now;
  const api={
    discover:(from,to)=>all.filter(l=>l.created>=from && l.created<to),
    inspect:batch=>batch.map(l=>({...l,creatorSigned:true,status:"verified_instruction"})),
    swaps:(batch,from,to)=>batch.flatMap(l=>{
      const row=all.find(x=>x.mint===l.mint);
      return [1,2,3,4,5,6,360,1260,3600,3960,21960,86760].map((age,i)=>({
        mint:l.mint,signing_wallet:key("23456789ABDE"[i]),signature:sig("23456789ABDE"[i]),
        at:row.created+age,slot:row.slot+age,tx_idx:1,baseAsset:l.mint,direction:"buy",
        tokens:"10",lamports:age===1260?"5":age>360?"20":"10",
      })).filter(r=>r.at>=from && r.at<to);
    }),
    signals:batch=>batch.flatMap(l=>{
      const tokenId="solana:"+l.mint,at=l.created*1000;
      return [{tokenId,generatedAt:new Date(at+301000).toISOString(),creator:{address:creator},
        window:{anchor:"stored_creation",start:l.created,earlyElapsed:true,launchTimeConflict:false},
        smartMoney:{policy:"same-creator-closed-sample-v1",status:"observed",score:40}},
        ...["tg:source:-1001","x:account:11"].map(source=>({
          kind:"source-mention-v1",tokenId,source,published:at,received:at+1000,asOf:at+2000,
          capturedAt:at+3000,timingPolicy:"source-timing-v1",timingScore:70,
        }))];
    }),
  };
  return {api,db,clocks,clock,all,reopen(){db.close();db=new Database(file);initialize(db);return db;}};
}

test("freeze once, restart and settle fixed horizons without changing the forecast",async t=>{
  const {db,api,clock,clocks,reopen}=fixture(t);
  assert.equal((await tick(db,api,clock)).capture.saved,1);
  const original=db.prepare("SELECT rating FROM rating_freeze_v1").get().rating;
  const next=reopen();
  assert.equal((await freeze(next,api,clock)).saved,0);
  clocks.now=start+479;
  assert.equal((await settle(next,api,clock)).settled,0);
  clocks.now=start+480;
  assert.equal((await settle(next,api,clock)).settled,1);
  clocks.now=start+1380;
  await settle(next,api,clock);
  assert.equal(summary(next)["15m"].all.meanReturnPct,-50);
  const token=detail(next,key("J"));
  assert.equal(token.entry.start,start+360);
  assert.equal(token.outcomes["15m"].changePct,-50);
  assert.equal(token.outcomes["1h"].status,"pending");
  assert.equal(token.outcomes["1h"].changePct,null);
  assert.throws(()=>detail(next,key("Q")),/unknown_mint/);
  assert.equal(summary(next)["1h"].all.pending,1);
  clocks.now=start+87000;
  assert.equal((await settle(next,api,clock)).settled,4);
  assert.equal((await settle(next,api,clock)).settled,0);
  assert.equal(next.prepare("SELECT rating FROM rating_freeze_v1").get().rating,original);
  for(const h of ["1h","6h","24h"]){
    assert.equal(summary(next)[h].all.meanReturnPct,100);
    assert.equal(summary(next)[h].rated.winRate,null);
  }
});

test("the first three completed launches supply the fourth rating, with no target leakage",async t=>{
  const {db,api,clock,clocks,all}=fixture(t);
  for(const l of all){
    clocks.now=l.created+301;
    await freeze(db,api,clock);
    clocks.now=l.created+4200;
    await settle(db,api,clock);
  }
  const rated=db.prepare("SELECT mint,score FROM rating_freeze_v1 WHERE score IS NOT NULL").all();
  assert.equal(rated.length,1);
  assert.equal(rated[0].mint,all[3].mint);
  assert.equal(rated[0].score,77.5);
  const r=summary(db);
  assert.equal(r["15m"].bands[3].winRate,0);
  assert.equal(r["1h"].rated.winRate,1);
  assert.equal(r["24h"].rated.pending,1);
});

test("network errors retry, empty windows remain missing and boundaries exclude later trades",async t=>{
  const {db,api,clock,clocks}=fixture(t);
  await freeze(db,api,clock);
  clocks.now=start+480;
  assert.equal((await settle(db,{...api,swaps:()=>{throw Error("timeout");}},clock)).retry,1);
  clocks.now+=300;
  assert.equal((await settle(db,api,clock)).settled,1);
  clocks.now=start+1380;
  const onlyLate={...api,swaps:([l],from,to)=>[{mint:l.mint,at:to,signature:sig("A"),tokens:1,lamports:1}]};
  assert.equal((await settle(db,onlyLate,clock)).missing,1);
  assert.equal(summary(db)["15m"].all.missing,1);
  assert.equal((await settle(db,api,clock)).settled,0);
});

test("deadline and identity mismatch prevent retrospective freezes",async t=>{
  const {db,api,clock,clocks}=fixture(t);
  const bad={...api,inspect:b=>api.inspect(b).map(r=>({...r,slot:999}))};
  assert.equal((await freeze(db,bad,clock)).unverified,1);
  const slow={...api,signals:()=>{clocks.now=start+360;return [];}};
  assert.equal((await freeze(db,slow,clock)).expired,1);
  assert.equal(summary(db)["15m"].all.total,0);
});

test("quote uses aggregate raw amounts and rejects duplicate fills and unsafe integers",()=>{
  const row={signature:sig("A"),tokens:"9007199254740993",lamports:"18014398509481986"};
  assert.equal(quote([row]),2);
  assert.equal(quote([row,row]),null);
  assert.equal(quote([{...row,tokens:Number.MAX_SAFE_INTEGER+1}]),null);
  assert.equal(quote([]),null);
});

test("due windows still settle when discovery fails and repeated writes are blocked",async t=>{
  const {db,api,clock,clocks}=fixture(t);
  const calls=await Promise.all([freeze(db,api,clock),freeze(db,api,clock)]);
  assert.equal(calls[0].saved+calls[1].saved,1);
  clocks.now=start+480;
  await assert.rejects(tick(db,{...api,discover:()=>{throw Error("offline");}},clock),/offline/);
  assert.equal(detail(db,key("J")).entry.status,"observed");
  assert.equal(summary(db).recent.length,1);
});

test("an unrelated SQLite database cannot be used for monitor state",()=>{
  const db=new Database(":memory:");
  try{
    db.exec("CREATE TABLE token_trades (mint TEXT)");
    assert.throws(()=>initialize(db),/wrong_state_database/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").get().n,1);
  }finally{db.close();}
});
