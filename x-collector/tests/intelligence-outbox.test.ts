import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {PGlite} from "@electric-sql/pglite";
import type {PoolClient} from "pg";
import {
  buildXTweetOutboxEvent,emitXTweetOutbox,xIntelligenceOutboxEnabled,
  emitXAuthorScamRatioObservations,
} from "../src/collector/persistence/intelligence-outbox";

const tweet={id:"1234567890123456789",authorId:"9223372036854775808123",
  observedAt:Date.parse("2026-10-18T01:00:00Z"),
  postedAt:Date.parse("2026-10-18T00:45:00Z")};

test("X source Outbox is explicitly opt-in",()=>{
  assert.equal(xIntelligenceOutboxEnabled({}),false);
  assert.equal(xIntelligenceOutboxEnabled({X_INTELLIGENCE_OUTBOX_ENABLED:"1"}),false);
  assert.equal(xIntelligenceOutboxEnabled({X_INTELLIGENCE_OUTBOX_ENABLED:"true"}),true);
});
test("stable decimal author IDs survive and handles are never used as a substitute",()=>{
  const a=buildXTweetOutboxEvent(tweet,Date.now());
  assert.ok(a);
  const obj=a!.payload as {registryEvent:{entityRefs:{kind:string;canonicalId:string}[];
    evidenceRef:{sourceId:string}};timelineEvent:{occurredAt:string;observedAt:string}};
  assert.deepEqual(obj.registryEvent.entityRefs,[{
    kind:"author",canonicalId:"x:9223372036854775808123",
    firstSeenAt:"2026-10-18T01:00:00.000Z",lastSeenAt:"2026-10-18T01:00:00.000Z",
  }]);
  assert.equal(obj.registryEvent.evidenceRef.sourceId,"x:tweet:"+tweet.id);
  assert.equal(obj.timelineEvent.occurredAt,"2026-10-18T00:45:00.000Z");
  assert.equal(buildXTweetOutboxEvent({...tweet,authorId:null},Date.now()),null);
  assert.equal(buildXTweetOutboxEvent({...tweet,authorId:"@handle"},Date.now()),null);
  assert.equal(buildXTweetOutboxEvent({...tweet,id:"123"},Date.now())?.eventKey,
    "x:tweet:123:observed:"+tweet.observedAt);
  assert.throws(()=>buildXTweetOutboxEvent({...tweet,id:"0"},Date.now()),/Invalid tweet ID/);
  assert.throws(()=>buildXTweetOutboxEvent({...tweet,id:"@alice"},Date.now()),/Invalid tweet ID/);
});
test("observedAt is the unique revision key; unknown publish time is not invented",()=>{
  const a=buildXTweetOutboxEvent(tweet,123)!;
  const b=buildXTweetOutboxEvent({...tweet,observedAt:tweet.observedAt+1000},123)!;
  assert.notEqual(a.eventKey,b.eventKey);
  const unknown=buildXTweetOutboxEvent({...tweet,postedAt:null},123)!;
  assert.equal((unknown.payload as any).timelineEvent.occurredAt,
    (unknown.payload as any).timelineEvent.observedAt);
});
test("real PGlite: emission is atomic with source transaction and duplicates are idempotent",async()=>{
  const pg=new PGlite();
  const old=process.env.X_INTELLIGENCE_OUTBOX_ENABLED;
  const conn={query:(sql:string,params?:unknown[])=>pg.query(sql,params)} as unknown as PoolClient;
  try {
    const ddl=await fs.readFile("migrations/050_intelligence_source_outbox.sql","utf8");
    await pg.exec(ddl);
    process.env.X_INTELLIGENCE_OUTBOX_ENABLED="true";
    await pg.exec("BEGIN");
    assert.equal(await emitXTweetOutbox(conn,tweet,tweet.observedAt),true);
    await pg.exec("ROLLBACK");
    assert.equal((await pg.query<{n:string}>("SELECT count(*)::text AS n FROM outbox_events")).rows[0]?.n,"0");
    await pg.exec("BEGIN");
    assert.equal(await emitXTweetOutbox(conn,tweet,tweet.observedAt),true);
    assert.equal(await emitXTweetOutbox(conn,tweet,tweet.observedAt),true);
    await pg.exec("COMMIT");
    const rows=(await pg.query<{event_key:string;payload:Record<string,unknown>;created_at:string}>(
      "SELECT event_key,payload,created_at::text AS created_at FROM outbox_events")).rows;
    assert.equal(rows.length,1);
    assert.equal(rows[0]?.event_key,buildXTweetOutboxEvent(tweet,tweet.observedAt)?.eventKey);
    assert.ok(Date.parse(rows[0]!.created_at)>=tweet.observedAt,
      "source created_at must be stamped at INSERT, after the observedAt value supplied to the producer");
  } finally {
    if(old===undefined) delete process.env.X_INTELLIGENCE_OUTBOX_ENABLED;
    else process.env.X_INTELLIGENCE_OUTBOX_ENABLED=old;
    await pg.close();
  }
});


test("X author scam ratios require two explicit opt-ins and stable author IDs",async()=>{
  const pg=new PGlite();
  const oldOutbox=process.env.X_INTELLIGENCE_OUTBOX_ENABLED;
  const oldMetrics=process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED;
  const conn={query:(sql:string,params?:unknown[])=>pg.query(sql,params)} as unknown as PoolClient;
  try{
    await pg.exec(await fs.readFile("migrations/050_intelligence_source_outbox.sql","utf8"));
    await pg.exec(`CREATE TABLE twitter_tweets(
      tweet_id TEXT PRIMARY KEY,author_id TEXT,posted_at BIGINT NOT NULL
    )`);
    await pg.exec(`CREATE TABLE tweet_toxicity(
      tweet_id TEXT PRIMARY KEY,scam_score NUMERIC(5,4) NOT NULL,
      score_model TEXT NOT NULL DEFAULT 'heuristic-v1',scored_at BIGINT NOT NULL
    )`);
    const asOf=Date.now();
    const postedAt=asOf-3_600_000;
    for(let i=0;i<10;i++){
      await pg.query("INSERT INTO twitter_tweets VALUES($1,$2,$3)",[
        String(1000+i),"9223372036854775808123",postedAt+i,
      ]);
      await pg.query("INSERT INTO tweet_toxicity VALUES($1,$2,'heuristic-v1',$3)",[
        String(1000+i),i<3?0.9:0.1,asOf-1000+i,
      ]);
    }
    await pg.query("INSERT INTO twitter_tweets VALUES('2000',NULL,$1)",[postedAt]);
    await pg.query("INSERT INTO tweet_toxicity VALUES('2000',0.99,'heuristic-v1',$1)",[asOf-1000]);
    process.env.X_INTELLIGENCE_OUTBOX_ENABLED="true";
    delete process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED;
    assert.equal(await emitXAuthorScamRatioObservations(conn,{asOf:new Date(asOf)}),0);
    process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED="true";
    assert.equal(await emitXAuthorScamRatioObservations(conn,{asOf:new Date(asOf)}),1);
    const rows=await pg.query<{payload:any}>(
      "SELECT payload FROM outbox_events WHERE event_kind='social_metric_observed'",
    );
    assert.equal(rows.rows.length,1);
    const observation=rows.rows[0]!.payload.observation;
    assert.equal(observation.sourceSystem,"x");
    assert.equal(observation.metric,"scam_ratio");
    assert.equal(observation.scope,"author_window");
    assert.equal(observation.subjectRef,"x:author:9223372036854775808123");
    assert.equal(observation.numerator,3);
    assert.equal(observation.denominator,10);
    assert.equal(observation.value,0.3);
    assert.equal(observation.coverageStatus,"unknown");
    assert.equal(observation.modelId,null);
    assert.match(observation.observationSha256,/^[a-f0-9]{64}$/);
  }finally{
    if(oldOutbox===undefined)delete process.env.X_INTELLIGENCE_OUTBOX_ENABLED;
    else process.env.X_INTELLIGENCE_OUTBOX_ENABLED=oldOutbox;
    if(oldMetrics===undefined)delete process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED;
    else process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED=oldMetrics;
    await pg.close();
  }
});
