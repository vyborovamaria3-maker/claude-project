import {manipulationRisk,riskTable} from "../scripts/manipulation-risk.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {evaluate} from "../scripts/extract-backtest.mjs";

const key=c=>"1".repeat(31)+c;
const sig=c=>"1".repeat(63)+c;
function fixture(){
  const launches=["A","B"].map((c,i)=>({mint:key(c),creator:key("C"),created:1700000000+i*600,
    signature:sig(c),slot:100+i*500}));
  const audit=launches.map(l=>({...l,creatorSigned:true,status:"verified_instruction"}));
  const trades=[];
  function add(n,w,i,side="buy",amount=100,slot=1){
    const l=launches[n];
    trades.push({mint:l.mint,baseAsset:l.mint,signing_wallet:key(w),signature:sig("23456789ABCDEFGH"[i]),
      at:l.created+i,slot:String(l.slot+slot),tx_idx:i,direction:side,tokens:String(amount),lamports:"10"});
  }
  return {launches,trades,add,audit,read:()=>evaluate({launches,trades},[],audit).launchReview};
}

test("three adjacent cycles count only matched turnover, ordered by chain position",()=>{
  const {read,add,trades}=fixture();
  for(let i=0;i<6;i++)add(0,"D",i,i%2?"sell":"buy",i%2?95:100);
  add(0,"E",6);
  trades.reverse();
  const r=read();
  assert.equal(r.excluded.missing,1);
  assert.equal(r.launches[0].cycles,3);
  assert.equal(r.launches[0].cycleLamports,"60");
  assert.equal(r.launches[0].grossLamports,"70");
  assert.equal(r.launches[0].cycleExamples[0].transactions[0].buy,sig("2"));
  trades[1].tokens="94";
  assert.equal(read().launchesWithCycles,0);
});

test("same pair in distinct groups with different third buyers; creator and repeat fills excluded",()=>{
  const {read,add,trades,audit}=fixture();
  for(let i=0;i<2;i++){
    add(i,"D",0);add(i,"E",1);add(i,"C",2);add(i,"D",3);
    add(i,i?"F":"G",4);
  }
  const r=read();
  assert.equal(r.launchesWithGroups,2);
  assert.equal(r.recurringPairCount,1);
  assert.deepEqual(r.recurringPairs[0].wallets,[key("D"),key("E")]);
  assert.deepEqual(r.recurringPairs[0].examples.map(x=>x.slot),[101,601]);
  trades.reverse();
  assert.deepEqual(read(),r);
  trades[0].slot=602;
  assert.equal(read().recurringPairCount,0);
  audit[1].creatorSigned=false;
  assert.equal(read().excluded.unverified,1);
});

test("ambiguous positions, repeated signatures and late fills cannot fabricate evidence",()=>{
  const {read,add,trades}=fixture();
  add(0,"D",0);add(0,"E",1);add(0,"F",2);
  trades[2].at+=298;
  assert.equal(read().launchesWithGroups,0);
  trades[1].tx_idx=0;
  assert.equal(read().excluded.invalid,1);
  trades[1].tx_idx=1;
  trades.push({...trades[1]});
  assert.equal(read().evaluated,0);
});

test("round trips respect seconds, exact token units and never reuse one buy",()=>{
  const {read,add,trades}=fixture();
  for(let i=0;i<6;i++)add(0,"D",i,i%2?"sell":"buy","1000000000000000000");
  trades[5].tokens="1050000000000000001";
  assert.equal(read().launchesWithCycles,0);
  trades[5].tokens="1050000000000000000";
  trades[5].at+=59;
  assert.equal(read().launchesWithCycles,1);
  trades[5].at++;
  assert.equal(read().launchesWithCycles,0);
});

test("overlap requires the same signer in both patterns",()=>{
  const {read,add,trades}=fixture();
  for(let i=0;i<6;i++)add(0,"D",i,i%2?"sell":"buy");
  add(0,"E",6);add(0,"F",7);add(0,"G",8);
  assert.equal(read().launchesWithGroupedCycles,1);
  for(const row of trades.slice(6))row.slot=102;
  assert.equal(read().launchesWithGroupedCycles,0);
  assert.equal(read().launchesWithGroups,1);
  assert.equal(read().launchesWithCycles,1);
});

function group(f,n){
  for(const [i,w] of ["D","E","F","D","E","F"].entries())f.add(n,w,i);
}

test("future co-buyers do not upgrade the first launch, and pair membership is counted once",()=>{
  const f=fixture();
  group(f,0);
  const first=f.read().launches[0].manipulationRisk;
  assert.equal(first.score,null);
  assert.deepEqual(first.bounds,{low:15,high:40});
  assert.deepEqual(first.blockers,["no_completed_prior_launch"]);
  group(f,1);
  const r=f.read();
  assert.deepEqual(r.launches[0].manipulationRisk,first);
  const second=r.launches[1].manipulationRisk;
  assert.equal(second.score,40);
  assert.equal(second.priorPairCount,3);
  assert.equal(second.recurringBuyerCount,3);
  assert.equal(second.factors.groupedBuyers.points,0);
  assert.equal(second.priorPairExamples[0].prior.mint,key("A"));
  assert.deepEqual(r.riskSummary.ranked,[{mint:key("B"),score:40}]);
});

test("only completed prior cohorts count, including the exact five minute boundary",()=>{
  for(const gap of [0,299,300]){
    const f=fixture();
    f.launches[1].created=f.audit[1].created=f.launches[0].created+gap;
    group(f,0);group(f,1);
    const second=f.read().launches[1].manipulationRisk;
    assert.equal(second.completedPriorLaunches,gap===300?1:0);
    assert.equal(second.score,gap===300?40:null);
  }
});

test("grouped turnover replaces the standalone factor instead of receiving both weights",()=>{
  const f=fixture();
  group(f,0);
  for(let i=0;i<6;i++)f.add(1,"D",i,i%2?"sell":"buy");
  f.add(1,"E",6);f.add(1,"G",7);
  const r=f.read().launches[1].manipulationRisk;
  assert.equal(r.factors.cycles.points,0);
  assert.equal(r.factors.groupedCycles.points,45);
  assert.equal(r.factors.groupedBuyers.points,5);
  assert.equal(r.recurringBuyerCount,2);
  assert.equal(r.score,76.67);
  assert.deepEqual(r.bounds,{low:r.score,high:r.score});
});

test("zero evidence in a usable launch differs from sparse or excluded launches",()=>{
  const f=fixture();
  for(let i=0;i<6;i++)f.add(0,"DEFGHJ"[i],i,"buy",100,i+1);
  f.add(1,"D",0);
  const r=f.read();
  assert.equal(r.launches[0].manipulationRisk.score,0);
  assert.equal(r.launches[1].manipulationRisk.bounds,null);
  assert.equal(r.riskSummary.unscored,1);
  f.audit[1].creatorSigned=false;
  assert.deepEqual(f.read().riskSummary.excludedLaunches,[{mint:key("B"),score:null,reason:"unverified"}]);
});

test("maximum risk is bounded even with all grouped wallets cycling",()=>{
  const f=fixture();
  group(f,0);
  for(let i=0;i<18;i++){
    f.add(1,"DEF"[i%3],i,Math.floor(i/3)%2?"sell":"buy");
    f.trades.at(-1).signature=sig("23456789ABCDEFGHJKLMN"[i]);
  }
  assert.equal(f.read().launches[1].manipulationRisk.score,100);
});

test("pair search truncation cannot give an exact score to a partially scanned group",()=>{
  const f=fixture();
  group(f,0);group(f,1);
  const r=f.read();
  const incomplete=manipulationRisk(r.launches[1],{
    closed:1,truncated:true,count:1,wallets:new Set([key("D"),key("E")]),examples:[]});
  assert.equal(incomplete.score,null);
  assert.deepEqual(incomplete.bounds,{low:31.67,high:40});
  assert.deepEqual(incomplete.blockers,["pair_search_truncated"]);
  const output=riskTable(r);
  assert.match(output,/нет предыдущих окон/);
  assert.match(output,/15–40/);
  assert.ok(output.indexOf(key("B"))<output.indexOf(key("A")));
});
