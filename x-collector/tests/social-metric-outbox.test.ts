import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { PoolClient } from "pg";
import { emitXAuthorScamRatioObservations } from "../src/collector/persistence/social-metric-outbox";

for (const databaseTimezone of ["UTC", "America/Los_Angeles", "Asia/Kathmandu"]) {
test(`X author/day scam ratios are scoped, privacy-safe and revisioned (${databaseTimezone})`, async () => {
  const db = new PGlite();
  const previous = process.env.X_INTELLIGENCE_OUTBOX_ENABLED;
  const previousMetrics = process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED;
  process.env.X_INTELLIGENCE_OUTBOX_ENABLED = "true";
  process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED = "true";
  try {
    await db.query("SELECT set_config('TimeZone', $1, false)", [databaseTimezone]);
    await db.exec(`CREATE TABLE twitter_tweets(tweet_id text PRIMARY KEY,author_id text,posted_at bigint);
      CREATE TABLE tweet_toxicity(tweet_id text PRIMARY KEY,scam_score numeric NOT NULL,
        score_model text NOT NULL DEFAULT 'heuristic-v1',scored_at bigint NOT NULL);
      CREATE TABLE outbox_events(id bigserial PRIMARY KEY,source_system text NOT NULL,event_kind text NOT NULL,
        event_key text NOT NULL,schema_version text NOT NULL,payload jsonb NOT NULL,created_at timestamptz NOT NULL,
        UNIQUE(source_system,event_kind,event_key));`);
    // At UTC midnight these posts fall on the previous local day in Los Angeles.
    const day = Date.parse("2026-10-22T00:00:00Z");
    await db.query("INSERT INTO twitter_tweets VALUES ($1,$2,$3),($4,$2,$5),($6,$2,$7),($8,NULL,$3)",
      ["1","9223372036854775808123",day,"2",day+1000,"3",day+2000,"4"]);
    await db.query("INSERT INTO tweet_toxicity(tweet_id,scam_score,scored_at) VALUES ($1,0.8,$2),($3,0.2,$4),($5,0.9,$6)",
      ["1",day+3000,"2",day+4000,"3",day+5000]);
    const client = { async query(sql: string, params?: unknown[]) { const result = await db.query(sql, params); return { rows: result.rows, rowCount: result.affectedRows }; } } as unknown as PoolClient;
    const legacyTestOptions={windowDays:90,threshold:0.5,minSample:1,asOf:new Date("2026-10-23T12:00:00Z")};
    assert.equal(await emitXAuthorScamRatioObservations(client,legacyTestOptions), 1);
    let rows = (await db.query<{event_key:string;payload:Record<string,any>}>(
      "SELECT event_key,payload FROM outbox_events")).rows;
    assert.equal(rows.length,1);
    const first = rows[0]!.payload.observation;
    assert.equal(first.sourceSystem,"x");
    assert.equal(first.metric,"scam_ratio");
    assert.equal(first.scope,"author_window");
    assert.equal(first.subjectRef,"x:author:9223372036854775808123");
    // PostgreSQL serializes timestamptz using the session's offset.
    assert.equal(Date.parse(first.windowStart),day);
    assert.equal(Date.parse(first.windowEnd),day+86_400_000);
    assert.equal(first.numerator,2);
    assert.equal(first.denominator,3);
    assert.ok(Math.abs(first.value-2/3)<1e-9);
    assert.equal(first.coverageStatus,"unknown");
    assert.equal(first.modelId,null);
    assert.equal(first.modelVersion,"heuristic-v1:scam-score-threshold-0.5");
    assert.equal(first.evidenceCount,3);
    assert.equal(JSON.stringify(rows).includes("handle"),false);
    assert.equal(await emitXAuthorScamRatioObservations(client,legacyTestOptions),0,"identical observation replay must be idempotent");
    await db.query("INSERT INTO twitter_tweets VALUES ($1,$2,$3)",["5","9223372036854775808123",day+3000]);
    await db.query("INSERT INTO tweet_toxicity(tweet_id,scam_score,scored_at) VALUES ($1,0.7,$2)",["5",day+6000]);
    assert.equal(await emitXAuthorScamRatioObservations(client,legacyTestOptions),1);
    rows = (await db.query<{event_key:string;payload:Record<string,any>}>(
      "SELECT event_key,payload FROM outbox_events ORDER BY id")).rows;
    assert.equal(rows.length,2);
    const second = rows[1]!.payload.observation;
    assert.equal(second.numerator,3);
    assert.equal(second.denominator,4);
    assert.equal(second.supersedesObservationId,first.observationId);
  } finally {
    if (previous === undefined) delete process.env.X_INTELLIGENCE_OUTBOX_ENABLED;
    else process.env.X_INTELLIGENCE_OUTBOX_ENABLED = previous;
    if (previousMetrics === undefined) delete process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED;
    else process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED = previousMetrics;
    await db.close();
  }
});
}

test("X scam metric producer requires both source outbox and dedicated author-metric opt-ins", async () => {
  const previous = process.env.X_INTELLIGENCE_OUTBOX_ENABLED;
  const previousMetrics = process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED;
  let queries = 0;
  try {
    const client = { async query() { queries++; return { rowCount: 0, rows: [] }; } } as unknown as PoolClient;
    process.env.X_INTELLIGENCE_OUTBOX_ENABLED="true";
    delete process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED;
    assert.equal(await emitXAuthorScamRatioObservations(client),0);
    assert.equal(queries,0);
    delete process.env.X_INTELLIGENCE_OUTBOX_ENABLED;
    process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED="true";
    assert.equal(await emitXAuthorScamRatioObservations(client),0);
    assert.equal(queries,0);
  } finally {
    if (previous === undefined) delete process.env.X_INTELLIGENCE_OUTBOX_ENABLED;
    else process.env.X_INTELLIGENCE_OUTBOX_ENABLED = previous;
    if (previousMetrics === undefined) delete process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED;
    else process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED = previousMetrics;
  }
});

test("bounded X author metric refresh enforces as-of, threshold and minimum sample",async()=>{
  const db=new PGlite();
  const previous=process.env.X_INTELLIGENCE_OUTBOX_ENABLED;
  const previousMetrics=process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED;
  process.env.X_INTELLIGENCE_OUTBOX_ENABLED="true";
  process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED="true";
  try{
    await db.exec(`CREATE TABLE twitter_tweets(tweet_id text PRIMARY KEY,author_id text,posted_at bigint);
      CREATE TABLE tweet_toxicity(tweet_id text PRIMARY KEY,scam_score numeric NOT NULL,
        score_model text NOT NULL DEFAULT 'heuristic-v1',scored_at bigint NOT NULL);
      CREATE TABLE outbox_events(id bigserial PRIMARY KEY,source_system text NOT NULL,event_kind text NOT NULL,
        event_key text NOT NULL,schema_version text NOT NULL,payload jsonb NOT NULL,created_at timestamptz NOT NULL,
        UNIQUE(source_system,event_kind,event_key));`);
    const asOf=Date.parse("2026-10-23T12:00:00Z");
    const windowEnd=Date.UTC(new Date(asOf).getUTCFullYear(),new Date(asOf).getUTCMonth(),new Date(asOf).getUTCDate());
    const postedAt=windowEnd-3_600_000;
    for(let i=0;i<10;i++){
      await db.query("INSERT INTO twitter_tweets VALUES($1,$2,$3)",[
        "stable-"+i,"123456789",postedAt+i,
      ]);
      await db.query("INSERT INTO tweet_toxicity(tweet_id,scam_score,scored_at) VALUES($1,$2,$3)",[
        "stable-"+i,i<4?0.8:0.2,asOf-2000+i,
      ]);
    }
    for(let i=0;i<9;i++){
      await db.query("INSERT INTO twitter_tweets VALUES($1,$2,$3)",[
        "small-"+i,"987654321",postedAt+i,
      ]);
      await db.query("INSERT INTO tweet_toxicity(tweet_id,scam_score,scored_at) VALUES($1,0.9,$2)",[
        "small-"+i,asOf-2000+i,
      ]);
    }
    await db.query("INSERT INTO twitter_tweets VALUES($1,$2,$3)",[
      "partial-day","123456789",windowEnd+3_600_000,
    ]);
    await db.query("INSERT INTO tweet_toxicity(tweet_id,scam_score,scored_at) VALUES($1,0.99,$2)",[
      "partial-day",asOf-1000,
    ]);
    const client={async query(sql:string,params?:unknown[]){
      const result=await db.query(sql,params);return {rows:result.rows,rowCount:result.affectedRows};
    }} as unknown as PoolClient;
    assert.equal(await emitXAuthorScamRatioObservations(client,{
      windowDays:30,threshold:0.7,minSample:10,asOf:new Date(asOf),
    }),1);
    const rows=(await db.query<{payload:any}>("SELECT payload FROM outbox_events")).rows;
    const observation=rows[0]!.payload.observation;
    assert.equal(observation.subjectRef,"x:author:123456789");
    assert.equal(observation.numerator,4);
    assert.equal(observation.denominator,10);
    assert.equal(observation.value,0.4);
    assert.equal(observation.modelVersion,"heuristic-v1:scam-score-threshold-0.7");
    assert.equal(Date.parse(observation.windowEnd),windowEnd);
    assert.equal(Date.parse(observation.windowStart),windowEnd-86_400_000);
  }finally{
    if(previous===undefined)delete process.env.X_INTELLIGENCE_OUTBOX_ENABLED;
    else process.env.X_INTELLIGENCE_OUTBOX_ENABLED=previous;
    if(previousMetrics===undefined)delete process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED;
    else process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED=previousMetrics;
    await db.close();
  }
});
