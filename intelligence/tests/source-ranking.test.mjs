import test from "node:test";
import assert from "node:assert/strict";
import { rankSources, telegramAudience, policy } from "../dist/source-ranking.js";
import { sourceReport,xAudience } from "../scripts/source-ranking-report.mjs";

const now=Date.parse("2026-12-10T00:00:00Z"), hour=3600000;
const a="tg:source:-10010", b="tg:source:-10020";
const posts=Array.from({length:10},()=>({views:1000,forwards:10}));
const audiences=new Map([[a,telegramAudience(posts)],[b,telegramAudience(posts)]]);
function calls(source=a,size=20,delay=0) {
  return Array.from({length:size},(_,i)=>{
    const published=now-48*hour+delay;
    return {source,mint:String(i),published,received:published+1000,forwarded:false,
      entry:10,exit:12,liquidity:100000};
  });
}

test("rank by platform, credit earlier peers, preserve ties and don't change the inputs",()=>{
  const rows=[...calls(),...calls(b,20,hour)];
  const result=rankSources("tg",rows,audiences,now);
  assert.deepEqual(result.map(r=>r.rank),[1,2]);
  assert.equal(result[0].source,a);
  assert.equal(result[1].factors.speed,50);
  assert.equal(result[1].medianDelayMinutes,60);
  assert.equal(result[0].marketRank,result[1].marketRank);
  assert.deepEqual(rankSources("tg",[...rows].reverse(),audiences,now),result);
  const tied=rankSources("tg",[...calls(b),...calls()],audiences,now);
  assert.deepEqual(tied.map(r=>[r.source,r.rank]),[[a,1],[b,1]]);
  assert.throws(()=>rankSources("tg",[...rows,rows[0]],audiences,now),/duplicate/);
  assert.throws(()=>rankSources("x",rows,audiences,now),/invalid/);
});

test("no phantom peer credit, no ranking of small samples, no credit for stale collection",()=>{
  const [one]=rankSources("tg",calls(),audiences,now);
  assert.equal(one.rank,null);
  assert.equal(one.marketRank,1);
  assert.equal(one.medianDelayMinutes,null);
  const late=calls(b).map(row=>({...row,received:row.published+11*60000}));
  for (const r of rankSources("tg",[...calls(),...late],audiences,now)) assert.equal(r.comparableTokens,0);
  const [small]=rankSources("tg",calls(a,19),audiences,now);
  assert.equal(small.marketScore,null);
  assert.ok(small.blockers.includes("too_few_outcomes"));
  assert.deepEqual(rankSources("tg",[],audiences,now),[]);
});

test("missing and pending observations are distinct; drawdown proxy includes observed zero exit",()=>{
  const rows=calls(a,25);
  rows[0].exit=0; rows[1].exit=5;
  rows[2].exit=null; rows[3].entry=0; rows[4].liquidity=null;
  rows[5].forwarded=true;
  rows[6].published=now-24*hour;
  rows[7].published=now-policy.matureHours*hour;
  const [r]=rankSources("tg",rows,audiences,now);
  assert.equal(r.matured,23);
  assert.equal(r.pending,1);
  assert.equal(r.excludedForwards,1);
  assert.equal(r.evaluated,21);
  assert.equal(r.liquiditySamples,22);
  assert.deepEqual(r.severeLossRateBounds,{low:2/23,high:4/23});
  assert.deepEqual(r.winRateBounds,{low:19/23,high:21/23});
  assert.equal(r.severeLossRate,2/21);
});

test("both price and liquidity coverage matter even with 20 results",()=>{
  const rows=calls(a,30);
  for(const row of rows.slice(0,10)) { row.exit=null; row.liquidity=null; }
  const [r]=rankSources("tg",rows,audiences,now);
  assert.deepEqual(r.marketBlockers,["low_price_coverage","low_liquidity_coverage"]);
  assert.equal(r.marketRank,null);
  rows[0].exit=10; rows[0].liquidity=0;
  assert.equal(rankSources("tg",rows,audiences,now)[0].marketRank,1);
});

test("one extreme return cannot dominate the median; risk and low liquidity lower the score",()=>{
  const rows=calls(), score=()=>rankSources("tg",rows,audiences,now)[0].marketScore;
  const initial=score();
  rows[0].exit=1e15;
  assert.equal(score(),initial);
  rows[1].exit=1;
  assert.ok(score()<initial);
  const risky=score();
  for (const r of rows) r.liquidity=0;
  assert.ok(score()<risky);
});

test("Telegram reshares distinguish known zero from missing, never estimate subscribers",()=>{
  const zero=telegramAudience(posts.map(p=>({...p,forwards:0})));
  assert.equal(zero.score,0);
  assert.equal(zero.organicFollowersEstimate,null);
  assert.equal(telegramAudience(posts.map(p=>({...p,forwards:null}))).score,null);
  assert.equal(telegramAudience(posts).score,50);
  const rows=[...calls(),...calls(b)];
  const [high,low]=rankSources("tg",rows,new Map([[a,zero],[b,telegramAudience(posts)]]),now);
  assert.equal(high.source,b);
  assert.equal(high.score-low.score,7.5);
  assert.equal(rankSources("tg",rows,new Map(),now)[0].score,null);
});

test("X uses the original AQS and suppresses estimates with incomplete profile or unknown metrics",()=>{
  const sample=Array.from({length:12},()=>({views:"500",likes:"20",reposts:"5",
    profile:{followers_count:1000,following_count:100,tweet_count:2000,listed_count:10},
    created:"2020-06-01T00:00:00Z"}));
  const r=xAudience(sample,now);
  assert.ok(r.score>0 && r.score<=100);
  assert.equal(r.organicFollowersEstimate,Math.round(1000*r.score/100));
  assert.equal(r.followerLevelEvidence,"not_sampled");
  assert.equal(xAudience(sample.map(p=>({...p,profile:null})),now).score,null);
  assert.equal(xAudience(sample.map(p=>({...p,likes:null})),now).organicFollowersEstimate,null);
  assert.equal(xAudience(sample.map(p=>({...p,created:null})),now).organicRange,null);
});

test("oversized samples fail before ranking instead of silently excluding late IDs",async()=>{
  const oversized={query:async()=>({rows:new Array(50001)})};
  await assert.rejects(sourceReport("x",oversized,{},now),/ranking_limit_exceeded/);
});
