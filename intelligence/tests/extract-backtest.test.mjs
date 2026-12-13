import {test} from "node:test";
import assert from "node:assert/strict";
import {evaluate,fetchSample,fetchSamples,parseSampleStarts} from "../scripts/extract-backtest.mjs";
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
  assert.equal(r.bands[3].positiveRate95CI,null);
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

test("sample starts must be ascending, non-overlapping UTC hours and stay within the batch cap",()=>{
  assert.deepEqual(parseSampleStarts(created+","+String(created+3600)),[created,created+3600]);
  assert.throws(()=>parseSampleStarts(created+","+(created+3599)),/overlapping_sample_windows/);
  assert.throws(()=>parseSampleStarts((created+3600)+","+created),/sample_starts_must_be_ascending/);
  assert.throws(()=>parseSampleStarts(Array.from({length:7},(_,i)=>created+i*3600).join(",")),
    /too_many_sample_windows/);
  assert.throws(()=>parseSampleStarts(created+",not-a-time"),/invalid_sample_start/);
});

test("multi-window collection is sequential and combines independent launch cohorts",async()=>{
  const second={mint:"1".repeat(31)+"C",creator:"1".repeat(31)+"D",created:created+3600};
  const key="exr_"+"a".repeat(32);
  let calls=0;
  const sample=await fetchSamples([created,created+3600],key,async(url,opts)=>{
    calls++;
    if(opts.body.includes("FROM pumpfun_token_creation"))
      return new Response(JSON.stringify(calls===1?launch:second));
    return new Response("");
  });
  assert.equal(calls,6);
  assert.deepEqual(sample.sampleStarts,[created,created+3600]);
  assert.deepEqual(sample.launches.map(row=>row.mint),[mint,second.mint]);
  assert.equal(sample.trades.length,0);
});

test("multi-window collection rejects a mint repeated in different cohorts",async()=>{
  const key="exr_"+"a".repeat(32);
  let calls=0;
  await assert.rejects(fetchSamples([created,created+3600],key,async(url,opts)=>{
    calls++;
    if(opts.body.includes("FROM pumpfun_token_creation"))
      return new Response(JSON.stringify({...launch,created:created+(calls===1?0:3600)}));
    return new Response("");
  }),/duplicate_launch_across_windows/);
});

test("summary reports Wilson uncertainty, quartiles and matched-only baseline",()=>{
  const suffixes=["A","C","D","E"],scores=[0,5,15,50],exitLamports=[10,20,30,40];
  const launches=suffixes.map((suffix,i)=>({
    mint:"1".repeat(31)+suffix,creator:"1".repeat(31)+suffix,created:created+i*10
  }));
  const trades=[];
  const reports=launches.map((row,i)=>{
    const signature=c=>"1".repeat(63)+c;
    trades.push(
      {mint:row.mint,at:row.created+360,signature:signature("2"),tokens:10,lamports:10},
      {mint:row.mint,at:row.created+419,signature:signature("3"),tokens:10,lamports:20},
      {mint:row.mint,at:row.created+3600,signature:signature("4"),tokens:10,lamports:exitLamports[i]}
    );
    return {
      tokenId:"solana:"+row.mint,creator:{address:row.creator},
      generatedAt:new Date((row.created+300)*1000).toISOString(),
      window:{start:row.created,anchor:"stored_creation",launchTimeConflict:false,earlyElapsed:true},
      smartMoney:{policy:"same-creator-closed-sample-v1",status:"observed",score:scores[i]}
    };
  });
  const r=evaluate({launches,trades,sampleStarts:[created,created+3600]},reports);
  assert.deepEqual(r.sampleStarts,[created,created+3600]);
  assert.equal(r.stats.sampleWindows,2);
  assert.equal(r.stats.paired,4);
  assert.equal(r.stats.matched,4);
  assert.equal(r.stats.matchedCoveragePct,100);
  assert.equal(r.pairedBaseline.positiveCount,3);
  assert.equal(r.pairedBaseline.positiveRate,0.75);
  assert.ok(r.pairedBaseline.positiveRate95CI.low<0.75);
  assert.ok(r.pairedBaseline.positiveRate95CI.high>0.75);
  assert.equal(r.signalMatchedBaseline.n,4);
  assert.deepEqual(r.bands.map(row=>row.n),[1,1,1,1]);
  assert.equal(r.bands[0].positiveRate,0);\n  assert.equal(r.bands[0].positiveRate95CI.low,0);\n  assert.ok(r.bands[0].positiveRate95CI.high>0.7);\n  assert.ok(r.bands[1].positiveRate95CI.low>0.20 && r.bands[1].positiveRate95CI.low<0.21);
  assert.equal(r.uncertainty.includes("do not correct selection bias"),true);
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
