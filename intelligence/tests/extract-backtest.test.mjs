import {test} from "node:test";
import assert from "node:assert/strict";
import {evaluate,fetchSample} from "../scripts/extract-backtest.mjs";
import {resolveCreator} from "../dist/wallet-research.js";

const mint="1".repeat(31)+"A", creator="1".repeat(31)+"B", created=1700000000;
const launch={mint,creator,created};
const trade=(delta,c,lamports=10)=>({mint,at:created+delta,signature:"1".repeat(63)+c,tokens:10,lamports});
const data={launches:[launch],trades:[trade(360,"2"),trade(419,"3",30),trade(3600,"4",40)]};
const report=(age,score)=>({
  tokenId:"solana:"+mint,creator:{address:creator},generatedAt:new Date((created+age)*1000).toISOString(),
  window:{start:created,anchor:"stored_creation",launchTimeConflict:false,earlyElapsed:true},
  smartMoney:{policy:"same-creator-closed-sample-v1",status:"observed",score}
});

test("earliest frozen snapshot, volume weighted outcomes and exclusive windows",()=>{
  const r=evaluate({...data,trades:[...data.trades,trade(420,"5"),trade(3660,"6")]},
    [report(350,90),report(300,10),report(299,20)]);
  assert.equal(r.stats.matched,1);
  assert.equal(r.bands[1].meanChangePct,100);
  assert.equal(r.bands[3].positiveRate,null);
  assert.equal(evaluate(data,[report(300,0)]).bands[0].n,1);
  assert.equal(evaluate(data,[report(360,20),report(300,null)]).stats.matched,0);
  assert.equal(evaluate(data,[report(300,10),report(300,20)]).stats.matched,0);
});

test("program identities cannot join creator cohorts or score a launch",()=>{
  const program="TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  const l={...launch,creator:program};
  assert.equal(resolveCreator([l],created+1).address,null);
  const r=evaluate({...data,launches:[l]},[{...report(300,50),creator:{address:program}}]);
  assert.equal(r.stats.invalidCreators,1);
  assert.equal(r.stats.withSignal,0);
  assert.equal(r.stats.paired,1);
});

test("no synthetic losses on missing exits or ambiguous signatures",()=>{
  const r=evaluate({...data,trades:[...data.trades,data.trades[2]]},[report(310,10)]);
  assert.equal(r.stats.rejectedTrades,2);
  assert.equal(r.stats.withSignal,1);
  assert.equal(r.stats.paired,0);
  assert.equal(r.pairedBaseline.positiveRate,null);
  assert.throws(()=>evaluate({...data,launches:[launch,launch]}),/ambiguous_launch/);
});

test("raw UInt64 amounts serialized as decimal strings remain exact and usable",()=>{
  const stringAmounts={...data,trades:[
    {...data.trades[0],tokens:"9007199254740993",lamports:"9007199254740993"},
    {...data.trades[1],tokens:"9007199254740993",lamports:"27021597764222979"},
    {...data.trades[2],tokens:"9007199254740993",lamports:"36028797018963972"}
  ]};
  const r=evaluate(stringAmounts,[report(300,10)]);
  assert.equal(r.stats.matched,1);
  assert.equal(r.pairedBaseline.meanChangePct,100);
});

test("invalid raw amounts are rejected instead of rounded or coerced",()=>{
  const invalid={...data,trades:[
    {...data.trades[0],tokens:"18446744073709551616"},
    {...data.trades[1],lamports:"-1"},
    {...data.trades[2],tokens:"0"}
  ]};
  const r=evaluate(invalid,[report(300,10)]);
  assert.equal(r.stats.rejectedTrades,3);
  assert.equal(r.stats.paired,0);
});

test("bounded Extract queries normalize both PumpSwap pair orientations",async()=>{
  const key="exr_"+"a".repeat(32);
  const calls=[];
  const sample=await fetchSample(created,key,async(url,opts)=>{
    assert.equal(url,"https://extract.cash/market-sql");
    assert.equal(opts.redirect,"error");
    assert.equal(opts.headers["X-API-Key"],key);
    assert.ok(!opts.body.includes(key));
    calls.push(opts.body);
    return new Response(calls.length===1?JSON.stringify({...launch,created:String(created)}):"");
  });
  assert.equal(sample.trades.length,0);
  assert.equal(sample.launches[0].created,created);
  assert.match(calls[1],/failed=0/);
  assert.match(calls[2],/if\(base_token = 'So11111111111111111111111111111111111111112', quote_token, base_token\) AS mint/);
  assert.match(calls[2],/base_token = 'So11111111111111111111111111111111111111112' AND quote_token IN/);
  assert.match(calls[2],/quote_token = 'So11111111111111111111111111111111111111112' AND base_token IN/);
  assert.match(calls[2],/if\(base_token = 'So11111111111111111111111111111111111111112', quote_token_amount, base_token_amount\) AS tokens/);
  await assert.rejects(fetchSample(created,key,async()=>new Response("private",{status:403})),
    {message:"extract_http_403"});
  await assert.rejects(fetchSample(created,key,async()=>new Response(JSON.stringify({...launch,mint:"'"}))),
    /invalid_launch_sample/);
});
