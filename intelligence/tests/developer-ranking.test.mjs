import {test} from "node:test";
import assert from "node:assert/strict";
import {evaluate} from "../scripts/extract-backtest.mjs";
import {tokenSide} from "../scripts/developer-ranking.mjs";

const key=c=>"1".repeat(31)+c;
const sig=c=>"1".repeat(63)+c;
const creator=key("D"),wallet=key("E"),other=key("F");
const start=1700000000;
const cohort=(n,step=4000)=>{
  const launches=Array.from({length:n},(_,i)=>({creator,mint:key("GHJKL"[i]),slot:i+1,
    signature:sig("ABCDE"[i]),created:start+step*i}));
  const audit=launches.map(l=>({...l,creatorSigned:true,status:"verified_instruction"}));
  const trades=[];
  function add(i,age,c,who=other,side="buy",lamports=10){
    const l=launches[i];
    trades.push({mint:l.mint,at:l.created+age,signature:sig(c),tokens:10,lamports,
      signing_wallet:who,baseAsset:l.mint,direction:side});
  }
  for(let i=0;i<n;i++){
    add(i,30,"2");
    add(i,360,"3");
    add(i,3600,"4",other,"buy",i===2?5:15);
  }
  const run=()=>evaluate({launches,trades},[],audit).developerRanking;
  return {launches,trades,add,audit,run};
};

test("signed creator ranking counts overlapping exits once, with one vote per mint",()=>{
  const {run,add,trades}=cohort(4);
  add(0,5,"5",wallet);
  add(1,20,"5",wallet);
  add(1,90,"6",wallet,"sell");
  add(1,100,"7",creator,"sell",20);
  add(1,120,"8",creator,"sell",35);
  add(3,299,"9",wallet);
  add(3,299,"A",wallet,"sell");
  add(3,300,"B",creator,"sell");
  trades.reverse();
  const d=run().developers[0];
  assert.equal(d.earlyExitLaunches,1);
  assert.equal(d.creatorSaleLaunches,1);
  assert.equal(d.repeatSellerLaunches,1);
  assert.equal(d.launches[1].creatorSaleLamports,"55");
  assert.deepEqual(d.launches[1].repeatSellerExamples,[wallet]);
  assert.equal(d.earlyExitPct,25);
  assert.equal(d.paired,4);
  assert.equal(d.qualified,2);
  assert.equal(d.score,50);
  assert.equal(d.launches[3].beforeLaunch.score,100/3);
});

test("only elapsed windows enter history, same-time cohorts cannot label each other",()=>{
  const {run,add}=cohort(3,299);
  add(1,50,"5",other,"sell");
  const d=run().developers[0];
  assert.equal(d.launches[1].repeatBuyerCount,0);
  assert.equal(d.launches[1].beforeLaunch.earlyObserved,0);
  assert.equal(d.launches[2].beforeLaunch.earlyObserved,1);
  assert.equal(d.launches[2].beforeLaunch.paired,0);
  assert.equal(d.launches[2].repeatBuyerCount,1);
  assert.equal(cohort(2,0).run().developers[0].launches[1].repeatBuyerCount,0);
  const edge=cohort(2,3660);
  assert.equal(edge.run().developers[0].launches[1].beforeLaunch.paired,1);
});

test("unpriced launches retain early metrics and cannot grant a price score",()=>{
  const {run,trades}=cohort(3);
  trades.pop();
  const d=run().developers[0];
  assert.equal(d.earlyExitPct,0);
  assert.equal(d.paired,2);
  assert.equal(d.score,null);
  assert.equal(d.launches[2].changePct,null);
  trades.push({...trades[0]});
  assert.equal(run().developers[0].earlyExitPct,null);
  assert.equal(run().developers[0].launches[0].earlyStatus,"invalid");
});

test("creator evidence must bind the signature, slot, time, address and signer",()=>{
  const {run,audit,launches,trades}=cohort(5);
  audit[0].creatorSigned=false;
  audit[1].signature=sig("Z");
  audit[2].slot=10;
  audit[3].created+=1;
  audit[4].creator=wallet;
  assert.equal(run().excludedLaunches,5);
  assert.equal(run().developers.length,0);
  assert.equal(evaluate({launches,trades}).developerRanking,undefined);
  audit.push(audit[0]);
  assert.throws(run,/duplicate_creator_evidence/);
});

test("PumpSwap base WSOL reverses the side and bad side is not evidence of a clean launch",()=>{
  const sol="So11111111111111111111111111111111111111112";
  assert.equal(tokenSide({baseAsset:sol,mint:key("A"),direction:"B"}),"sell");
  assert.equal(tokenSide({baseAsset:sol,mint:key("A"),direction:"S"}),"buy");
  const {run,trades}=cohort(3);
  trades[0].direction="?";
  assert.equal(run().developers[0].launches[0].earlyExit,null);
  assert.equal(run().scoredCreators,0);
});

test("early review ordering is separate from performance and history is stable after later trades",()=>{
  const {run,launches,audit,trades,add}=cohort(4);
  const old=run().developers[0].launches[3].beforeLaunch;
  add(3,120,"9",creator,"sell");
  assert.deepEqual(run().developers[0].launches[3].beforeLaunch,old);
  const second=cohort(3);
  for(let i=0;i<3;i++){
    second.add(i,100,"5",wallet,"sell");
    const oldMint=second.launches[i].mint;
    const mint=key("MNP"[i]);
    for(const row of second.trades)if(row.mint===oldMint){row.mint=mint;row.baseAsset=mint;}
    const launch={...second.launches[i],mint,creator:wallet,signature:sig("XYZ"[i])};
    launches.push(launch);
    audit.push({...launch,creatorSigned:true,status:"verified_instruction"});
  }
  trades.push(...second.trades);
  const d=run();
  assert.equal(d.earlyReview[0].creator,wallet);
  assert.equal(d.earlyReview[0].earlyExitPct,100);
  assert.equal(d.developers[0].creator,creator);
  assert.equal(d.developers[1].score,0);
});
