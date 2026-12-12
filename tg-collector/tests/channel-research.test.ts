import assert from "node:assert/strict";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { compareChannels, queryComparison, queryChannelCohort,summarizeChannelCohort } from "../src/analytics/channel-research.js";

test("missing matured outcomes stay in the cohort instead of being treated as wins or losses",()=>{
  const result=summarizeChannelCohort({firstMentions:12,matured:10,evaluated:4,wins:3,riskAssessed:2,riskEvents:1});
  assert.equal(result.pendingHorizon,2);
  assert.equal(result.missingMaturedOutcomes,6);
  assert.equal(result.observedWinRate,0.75);
  assert.equal(result.outcomeCoverage,0.4);
  assert.deepEqual(result.maturedWinRateBounds,{low:0.3,high:0.9});
  assert.equal(result.riskCoverage,0.2);
  assert.equal(result.observedRiskRate,0.5);
});
test("empty cohort does not manufacture risk or performance",()=>{
  const result=summarizeChannelCohort({firstMentions:0,matured:0,evaluated:0,wins:0,riskAssessed:0,riskEvents:0});
  assert.equal(result.observedWinRate,null);assert.equal(result.maturedWinRateBounds,null);assert.equal(result.observedRiskRate,null);
  assert.throws(()=>summarizeChannelCohort({firstMentions:1,matured:1,evaluated:0,wins:1,riskAssessed:0,riskEvents:0}));
});
test("cohort selects confirmed first mentions before LEFT JOIN to outcomes",async()=>{
  const client={async query(sql:string,params:unknown[]){
    assert.match(sql,/DISTINCT ON \(tm.chain_id,tm.mint\)/);
    assert.match(sql,/resolution_status='confirmed'/);
    assert.match(sql,/m.deleted_at IS NULL/);
    assert.match(sql,/LEFT JOIN tg_token_outcomes/);
    assert.match(sql,/ORDER BY tm.chain_id,tm.mint,tm.message_date,tm.observed_at,tm.message_id/);
    assert.match(sql,/interval '25 hours'/);
    assert.match(sql,/count\(DISTINCT l.target_key\)=1/);
    assert.match(sql,/c.forward_message_id>0/);
    assert.match(sql,/DISTINCT \(mint,channel_id,forward_message_id\)/);
    assert.equal(params[0],"123");
    return {rows:[{first_mentions:"10",matured:"8",evaluated:"3",wins:"2",risk_assessed:"0",risk_events:"0",forwarded:"4",forward_evaluated:"2",forward_wins:"1",forward_posts:"7",forward_families:"5"}]};
  }} as unknown as Pick<PoolClient,"query">;
  const result=await queryChannelCohort(client,"123");
  assert.equal(result.missingMaturedOutcomes,5);
  assert.deepEqual(result.forwardEvidence,{
    tokenPostPairs:7,distinctTokenOrigins:5,repeatTokenForwards:2,
    firstMentions:4,unknownOriginFirstMentions:6,evaluated:2,wins:1,observedWinRate:0.5,
  });
  await assert.rejects(queryChannelCohort(client,"0"),/invalid source ID/);
});

test("same-mint comparison keeps missing outcomes and excludes shared forwards", () => {
  const row = (mint:string,win:boolean|null,origin:string|null=null) =>
    ({mint,published_ms:"0",matured:true,win,origin});
  const a = [row("A",true), row("B",null), row("C",true,"7:21"), row("D",true),
    row("E",true),row("Case",true)];
  const b = [{...row("A",false),published_ms:"3600000"}, row("B",false), row("C",true,"7:21"),
    {...row("D",true),published_ms:"3600001"}, {...row("E",false),matured:false},row("case",true)];
  const r = compareChannels(a,b);
  assert.equal(r.sharedTokens,5);
  assert.equal(r.outsideHour,1);
  assert.equal(r.excludedSameForward,1);
  assert.equal(r.pending,1);
  assert.equal(r.pairedCoverage,0.5);
  assert.equal(r.winRateDifference,1);
  assert.deepEqual(r.maturedDifferenceBounds,{low:0,high:1});
  assert.equal(compareChannels(b,a).winRateDifference,-1);
  assert.equal(compareChannels([],[]).winRateDifference,null);
});

test("comparison rejects self comparisons before querying", async () => {
  const client = {query(){throw new Error("unexpected query");}} as unknown as Pick<PoolClient,"query">;
  await assert.rejects(queryComparison(client,"123","123"),/different sources/);
  await assert.rejects(queryComparison(client,"123","-1"),/invalid source/);
});

test("comparison uses the same first-mention rules and sample versions for both channels",async()=>{
  const calls:unknown[][]=[];
  const client={async query(sql:string,params:unknown[]){
    calls.push(params);
    assert.match(sql,/LEFT JOIN tg_token_outcomes/);
    assert.match(sql,/CASE WHEN evaluated THEN price_24h>price_at_mention END/);
    return {rows:[{mint:"ABC",published_ms:"10",origin:null,matured:true,win:params[0]==="1"}]};
  }} as unknown as Pick<PoolClient,"query">;
  const result=await queryComparison(client,"1","2");
  assert.equal(result.winRateDifference,1);
  assert.deepEqual(calls.map(params=>params[0]),["1","2"]);
  assert.deepEqual(calls[0].slice(1),calls[1].slice(1));
});
