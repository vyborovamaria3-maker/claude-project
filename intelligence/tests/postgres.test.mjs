import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import pg from "pg";
import {buildEntityRef,buildEvidenceRef,formatTokenId} from "@claude-project/contracts";
import {ingestRegistryEvent,recordSourceCoverageWindow,refreshTokenDailyCrossPlatform} from "../dist/index.js";

const url=process.env.INTELLIGENCE_TEST_DB_URL;
test("PostgreSQL real transaction: replay, provenance and time bounds", {skip:!url},async()=>{
  const client=new pg.Client({connectionString:url});
  await client.connect();
  try{
    await client.query("BEGIN");
    const ddl=await readFile(new URL("../migrations/001_entity_registry.sql",import.meta.url),"utf8");
    await client.query(ddl);
    await client.query(await readFile(new URL("../migrations/017_inbox_payload_fingerprint.sql",import.meta.url),"utf8"));
    const mint="So11111111111111111111111111111111111111112";
    const id=formatTokenId("solana",mint);
    const t1="2026-10-18T00:00:00Z",t2="2026-10-18T00:02:00Z";
    const entity=buildEntityRef({kind:"token",canonicalId:id,firstSeenAt:t1,lastSeenAt:t1});
    const tgEvidence=buildEvidenceRef({sourceKind:"tg_message",sourceAccountId:"-100222",messageId:"37",observedAt:t1});
    const tg={sourceSystem:"tg",eventKind:"message_observed",eventKey:"tg:-100222:37:v1",schemaVersion:"v1",entityRefs:[entity],evidenceRef:tgEvidence};
    assert.equal(await ingestRegistryEvent(client,tg),true);
    assert.equal(await ingestRegistryEvent(client,tg),false);
    const storedFingerprint=await client.query(
      "SELECT payload_sha256 FROM intelligence_inbox WHERE source_system=$1 AND event_key=$2",["tg",tg.eventKey]);
    assert.match(storedFingerprint.rows[0].payload_sha256,/^[0-9a-f]{64}$/);
    const changedEntity=buildEntityRef({kind:"token",
      canonicalId:formatTokenId("solana","EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
      firstSeenAt:t1,lastSeenAt:t1});
    await assert.rejects(ingestRegistryEvent(client,{...tg,entityRefs:[changedEntity]}),/identity collision/);
    await assert.rejects(ingestRegistryEvent(client,{
      ...tg,evidenceRef:buildEvidenceRef({
        sourceKind:"tg_message",sourceAccountId:"-100222",messageId:"38",observedAt:t1
      })
    }),/identity collision/);
    const xEntity=buildEntityRef({kind:"token",canonicalId:id,firstSeenAt:t1,lastSeenAt:t2});
    const xEvidence=buildEvidenceRef({sourceKind:"x_tweet",tweetId:"2001",observedAt:t2});
    assert.equal(await ingestRegistryEvent(client,{...tg,sourceSystem:"x",eventKey:"x:2001:v1",entityRefs:[xEntity],evidenceRef:xEvidence}),true);
    const counts=await client.query("SELECT (SELECT COUNT(*) FROM entity_registry) AS entities, (SELECT COUNT(*) FROM entity_evidence) AS evidences, (SELECT COUNT(*) FROM intelligence_inbox) AS inbox");
    assert.equal(Number(counts.rows[0].entities),1);
    assert.equal(Number(counts.rows[0].evidences),2);
    assert.equal(Number(counts.rows[0].inbox),2);
    const times=await client.query("SELECT first_seen_at,last_seen_at FROM entity_registry WHERE kind='token' AND canonical_id=$1",[id]);
    assert.equal(times.rows[0].first_seen_at.toISOString(),"2026-10-18T00:00:00.000Z");
    assert.equal(times.rows[0].last_seen_at.toISOString(),"2026-10-18T00:02:00.000Z");
    await client.query("ROLLBACK");
  } catch(error) {
    try{await client.query("ROLLBACK")}catch{}
    throw error;
  } finally {await client.end();}
});


test("cross-platform refresh SQL keeps transaction, swap evidence and settled trades distinct", {skip:!url},async()=>{
  const client=new pg.Client({connectionString:url});
  await client.connect();
  try{
    await client.query("BEGIN");
    for(const file of [
      "001_entity_registry.sql","017_inbox_payload_fingerprint.sql","002_timeline.sql","003_feature_store.sql",
      "004_token_link_observations.sql","005_blockchain_swap_evidence_revisions.sql",
      "006_cross_platform_analytics.sql","022_social_metric_observations.sql",
      "009_ai_analysis.sql",
    ]){
      const ddl=await readFile(new URL("../migrations/"+file,import.meta.url),"utf8");
      await client.query(ddl);
    }
    const now=Date.now();
    const todayStart=Date.UTC(new Date(now).getUTCFullYear(),new Date(now).getUTCMonth(),new Date(now).getUTCDate());
    const day=new Date(todayStart-24*60*60*1000).toISOString().slice(0,10);
    const nextDay=new Date(todayStart).toISOString().slice(0,10);
    const windowStart=day+"T00:00:00.000Z";
    const windowEnd=nextDay+"T00:00:00.000Z";
    const asOf=new Date(now+30_000).toISOString();
    const genericKnownAt=new Date(Math.max(now-2_000,todayStart+1_000)).toISOString();
    const swapKnownAt=genericKnownAt;
    const token=formatTokenId("solana","So11111111111111111111111111111111111111112");
    for(const sourceSystem of ["tg","x","blockchain"]){
      await recordSourceCoverageWindow(client,{
        sourceSystem,windowStart,windowEnd,knownAt:genericKnownAt,status:"complete",
        evidenceCount:0,details:{scope:"timeline_events"},
      });
    }
    await recordSourceCoverageWindow(client,{
      sourceSystem:"blockchain",windowStart,windowEnd,knownAt:swapKnownAt,status:"complete",
      evidenceCount:null,details:{scope:"token_swap_evidence_revisions"},
    });
    // Scope safety: token_day values are eligible; channel/day and author
    // values must not be copied onto this token even when they are high.
    const addSocialMetric=async({
      observationId,sourceSystem,metric,scope,subjectRef,value,numerator,denominator,
      coverageStatus="unknown",
    })=>client.query(`INSERT INTO social_metric_observations
      (observation_id,schema_version,source_system,metric,scope,subject_ref,
       window_start,window_end,value_kind,numerator,denominator,value,model_id,
       model_version,observed_at,computed_at,coverage_status,evidence_count,
       evidence_ref,observation_sha256)
      VALUES($1,'social-metric-v1',$2,$3,$4,$5,$6,$7,'ratio',$8,$9,$10,NULL,
       'scope-fixture-v1',$11,$12,$15,10,$13,$14)`,[
      observationId,sourceSystem,metric,scope,subjectRef,windowStart,windowEnd,
      numerator,denominator,value,genericKnownAt,new Date(Date.parse(genericKnownAt)-1000).toISOString(),
      "fixture:"+observationId,"d".repeat(64),coverageStatus,
    ]);
    await addSocialMetric({
      observationId:"fixture:tg-channel-copy",sourceSystem:"tg",metric:"copypasta_ratio",
      scope:"channel_day",subjectRef:"tg:source:-100123",value:0.99,numerator:99,denominator:100,
    });
    await addSocialMetric({
      observationId:"fixture:tg-author-bot",sourceSystem:"tg",metric:"bot_ratio",
      scope:"author_window",subjectRef:"tg:author:123456",value:0.9,numerator:9,denominator:10,
    });
    await addSocialMetric({
      observationId:"fixture:tg-token-copy",sourceSystem:"tg",metric:"copypasta_ratio",
      scope:"token_day",subjectRef:token,value:0.25,numerator:1,denominator:4,
      coverageStatus:"complete",
    });
    await addSocialMetric({
      observationId:"fixture:tg-token-copy-unknown",sourceSystem:"tg",metric:"copypasta_ratio",
      scope:"token_day",subjectRef:token,value:0.8,numerator:8,denominator:10,
      coverageStatus:"unknown",
    });
    await addSocialMetric({
      observationId:"fixture:x-token-bot",sourceSystem:"x",metric:"bot_ratio",
      scope:"token_day",subjectRef:token,value:0.2,numerator:2,denominator:10,
      coverageStatus:"complete",
    });
    const addRevision=async({eventKey,walletId,signature,rawRevision,rawSha256,state,canonicalTokenId,slot,observedAt,occurredAt})=>{
      await client.query(`INSERT INTO intelligence_inbox
        (source_system,event_kind,event_key,schema_version,evidence_source_id,ingested_at)
        VALUES ('blockchain','token_swap_evidence_revision',$1,'chain-token-revision-v1',$2,NOW())`,
      [eventKey,"chain:tx:solana:"+signature]);
      await client.query(`INSERT INTO blockchain_swap_evidence_revisions
        (source_system,event_kind,event_key,wallet_id,signature,raw_revision,raw_sha256,state,
         canonical_token_id,slot,observed_at,occurred_at,details)
        VALUES ('blockchain','token_swap_evidence_revision',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)`,[
        eventKey,walletId,signature,rawRevision,rawSha256,state,canonicalTokenId,slot,
        observedAt,occurredAt,JSON.stringify({testFixture:true}),
      ]);
    };
    const wallet="solana:11111111111111111111111111111111";
    const observedAt=new Date(now-1_000).toISOString();
    const swapAt=day+"T03:00:00.000Z";
    await addRevision({
      eventKey:"fixture:supported:revision:1",walletId:wallet,signature:"fixture-supported-signature",
      rawRevision:1,rawSha256:"a".repeat(64),state:"supported",canonicalTokenId:token,slot:100,
      observedAt,occurredAt:swapAt,
    });
    await addRevision({
      eventKey:"fixture:retracted:revision:1",walletId:wallet,signature:"fixture-retracted-signature",
      rawRevision:1,rawSha256:"b".repeat(64),state:"supported",canonicalTokenId:token,slot:101,
      observedAt,occurredAt:day+"T04:00:00.000Z",
    });
    await addRevision({
      eventKey:"fixture:retracted:revision:2",walletId:wallet,signature:"fixture-retracted-signature",
      rawRevision:2,rawSha256:"c".repeat(64),state:"unsupported",canonicalTokenId:null,slot:null,
      observedAt:new Date(now-500).toISOString(),occurredAt:null,
    });
    const snapshot=await refreshTokenDailyCrossPlatform(client,token,day,asOf);
    assert.equal(snapshot.tgMentions,0);
    assert.equal(snapshot.xMentions,0);
    assert.equal(snapshot.chainTransactions,0);
    assert.equal(snapshot.tgCopypastaRatio,0.25,
      "token/day evidence is aggregated by its own numerator and denominator");
    assert.equal(snapshot.xBotRatio,0.2,
      "only X token/day bot evidence may enter the token snapshot");
    assert.equal(snapshot.tgScamRatio,null,
      "author/channel observations are not promoted to token-level scam evidence");
    assert.equal(snapshot.chainTrades,null);
    assert.equal(snapshot.chainVolumeUsd,null);
    assert.equal(snapshot.chainSwapEvidenceCount,1);
    assert.equal(snapshot.firstTradeAt,null);
    assert.equal(snapshot.firstSwapEvidenceAt,new Date(swapAt).toISOString());
    assert.ok(snapshot.maxInputObservedAt<=snapshot.asOf);
    await client.query("ROLLBACK");
  }catch(error){
    try{await client.query("ROLLBACK")}catch{}
    throw error;
  }finally{
    await client.end();
  }
});
