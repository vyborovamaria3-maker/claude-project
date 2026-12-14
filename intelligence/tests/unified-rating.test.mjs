import test from "node:test";
import assert from "node:assert/strict";
import {evaluate} from "../scripts/extract-backtest.mjs";
import {socialSnapshots,ratingTable} from "../scripts/unified-rating.mjs";

const key=c=>"1".repeat(31)+c, sig=c=>"1".repeat(63)+c;
const creator=key("C");
function fixture(){
  const launches=[..."JKLM"].map((c,i)=>({mint:key(c),creator,created:1700000000+i*4000,
    signature:sig(c),slot:100+i*12000}));
  const audit=launches.map(l=>({...l,creatorSigned:true,status:"verified_instruction"}));
  const trades=[];
  for(const l of launches){
    for(const [index,c] of [..."23456789"].entries()){
      const age=index===6?360:index===7?3600:index+1;
      trades.push({mint:l.mint,baseAsset:l.mint,at:l.created+age,direction:"buy",
        signing_wallet:key(c),signature:sig(c),tokens:"10",lamports:index===7?"20":"10",
        slot:l.slot+age,tx_idx:1});
    }
  }
  const {created,mint}=launches[3],tokenId="solana:"+mint,start=created*1000;
  const smart={tokenId,creator:{address:creator},generatedAt:new Date(start+310000).toISOString(),
    window:{anchor:"stored_creation",earlyElapsed:true,launchTimeConflict:false,start:created},
    smartMoney:{status:"observed",policy:"same-creator-closed-sample-v1",score:40}};
  const [tg,x]=socialSnapshots([{timingPolicy:{version:"source-timing-v1"},recentMentions:[
    {source:"tg:source:-1001",mint,timingScore:80,published:start+1000,received:start+2000},
    {source:"x:account:123",mint,timingScore:60,published:start+2000,received:start+4000}
  ]}],start+10000,start+12000);
  const run=reports=>evaluate({launches,trades},reports,audit).unifiedRating;
  const token=reports=>run(reports).tokens.find(t=>t.tokenId===tokenId);
  return {launches,trades,audit,run,token,tg,x,smart,start};
}

test("full rating uses historical creator outcomes, early activity and timely archived observations",()=>{
  const {run,token,tg,x,smart,trades}=fixture();
  const rows=[smart,tg,x];
  const rated=token(rows);
  assert.equal(rated.rank,1);
  assert.equal(rated.score,77.5);
  assert.equal(rated.knownWeightPct,100);
  assert.deepEqual(rated.bounds,{low:77.5,high:77.5});
  assert.equal(rated.factors.developer.priorPairs,3);
  assert.equal(rated.factors.antiManipulation.riskScore,0);
  assert.deepEqual(rated.weaknesses,["smartMoney"]);
  assert.match(ratingTable(run(rows)),/77.50/);
  trades.pop(); // current 1h exit must not affect eligibility or points
  assert.deepEqual(token(rows),rated);
  trades.reverse();
  assert.deepEqual(token(rows.reverse()),rated);
});

test("social capture rejects late, pre-launch, impossible and incompatible observations",()=>{
  const {token,tg,x,smart,start}=fixture();
  for(const change of [{published:start-1},{received:tg.published-1},{asOf:tg.received-1},
    {capturedAt:start+360000},{published:start+300000,received:start+300000,
      asOf:start+310000,capturedAt:start+315000},
    {timingScore:101},{timingPolicy:"other"},{source:"tg:source:fake"},{tokenId:"solana:"+key("P")}]){
    const r=token([smart,x,{...tg,...change}]);
    assert.equal(r.score,null);
    assert.equal(r.rank,null);
    assert.deepEqual(r.missing,["tg"]);
    assert.equal(r.knownWeightPct,87.5);
    assert.deepEqual(r.bounds,{low:67.5,high:80});
  }
});

test("one vote per source, earliest state wins and tied conflicts are excluded",()=>{
  const {token,tg,x,smart}=fixture();
  const later={...tg,capturedAt:tg.capturedAt+1,timingScore:100};
  const extra={...tg,source:"tg:source:-1002",timingScore:40};
  const r=token([later,smart,x,tg,tg,extra]);
  assert.equal(r.factors.tg.score,60);
  assert.equal(r.factors.tg.observed,2);
  assert.equal(r.score,75);
  const conflict=token([smart,tg,x,{...tg,timingScore:10},later]);
  assert.equal(conflict.factors.tg.conflicts,1);
  assert.equal(conflict.score,null);
  assert.equal(token([smart,x,{...tg,timingScore:null},later]).score,null);
});

test("missing wallet and creator data keep their own weights and zero is a valid observation",()=>{
  const {token,smart,x,tg,audit}=fixture();
  const zero={...smart,smartMoney:{...smart.smartMoney,score:0}};
  assert.equal(token([tg,x,zero]).score,67.5);
  const conflict=token([tg,x,zero,smart]);
  assert.equal(conflict.score,null);
  assert.equal(conflict.factors.smartMoney.reason,"snapshot_conflict");
  assert.equal(token([{...smart,creator:{address:key("F")}},tg,x]).score,null);
  audit[3].creatorSigned=false;
  const unverified=token([tg,x,smart]);
  assert.equal(unverified.knownWeightPct,25);
  assert.deepEqual(unverified.bounds,{low:17.5,high:92.5});
  assert.equal(token([]).bounds,null);
});

test("sparse swaps and incomplete pair history cannot earn a clean risk score",()=>{
  const {token,tg,x,smart,trades,launches,audit}=fixture();
  trades.splice(24,3);
  const sparse=token([tg,x,smart]);
  assert.equal(sparse.score,null);
  assert.equal(sparse.factors.antiManipulation.score,null);
  assert.deepEqual(sparse.bounds,{low:52.5,high:77.5});
  assert.equal(evaluate({launches,trades},[tg,x,smart]).unifiedRating,undefined);
  assert.equal(audit.length,4);
});
