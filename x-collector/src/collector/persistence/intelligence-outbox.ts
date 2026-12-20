import { createHash } from "node:crypto";
import type { PoolClient } from "pg";

export interface ObservedXTweet {
  id: string;
  authorId?: string | null;
  observedAt?: number;
  postedAt: number | null;
}

/** Opt-in source-side ingestion only; the laptop's normal X worker remains unchanged. */
export function xIntelligenceOutboxEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.X_INTELLIGENCE_OUTBOX_ENABLED === "true";
}

export function buildXTweetOutboxEvent(
  tweet: ObservedXTweet,
  collectionTimeMs: number,
) {
  if (!/^[1-9]\d{0,24}$/.test(tweet.id)) throw new TypeError("Invalid tweet ID");
  // An X handle is NOT a stable identity. Lack of authorId is explicitly
  // unresolvable until backfill; never identify by authorHandle.
  if (typeof tweet.authorId !== "string" || !/^[1-9]\d{0,24}$/.test(tweet.authorId)) {
    return null;
  }
  const observedMs=tweet.observedAt ?? collectionTimeMs;
  if (!Number.isSafeInteger(observedMs) || observedMs<0 ||
      observedMs>8_640_000_000_000_000) throw new TypeError("Invalid observedAt");
  const observedAt=new Date(observedMs).toISOString();
  const hasPublished=tweet.postedAt!==null &&
    Number.isSafeInteger(tweet.postedAt) && tweet.postedAt >= 0 &&
    tweet.postedAt <= 8_640_000_000_000_000;
  const occurredAt=hasPublished ? new Date(tweet.postedAt!).toISOString():observedAt;
  const eventKey=`x:tweet:${tweet.id}:observed:${observedMs}`;
  const evidenceRef={
    sourceKind:"x_tweet",sourceId:`x:tweet:${tweet.id}`,
    observedAt,occurredAt,parserVersion:"x-collector-v1",
  };
  const entityRefs=[{
    kind:"author",canonicalId:`x:${tweet.authorId}`,
    firstSeenAt:observedAt,lastSeenAt:observedAt,
  }];
  return {
    sourceSystem:"x",eventKind:"tweet_observed",eventKey,
    schemaVersion:"x-tweet-v1",
    payload:{
      registryEvent:{
        sourceSystem:"x",eventKind:"tweet_observed",eventKey,
        schemaVersion:"x-tweet-v1",entityRefs,evidenceRef,
      },
      timelineEvent:{
        schemaVersion:"timeline-v1",eventKey,kind:"tweet_published",
        occurredAt,observedAt,entityRefs,evidenceRef,payload:{},
      },
    },
  };
}

/** Pass the SAME PG client in the existing tweet+archive transaction. */
export async function emitXTweetOutbox(
  client: PoolClient,tweet: ObservedXTweet,collectionTimeMs:number,
):Promise<boolean> {
  if (!xIntelligenceOutboxEnabled()) return false;
  const event=buildXTweetOutboxEvent(tweet,collectionTimeMs);
  if (!event) return false;
  // Persist the source emission clock, not observedAt or transaction-start NOW().
  await client.query(`INSERT INTO outbox_events
    (source_system,event_kind,event_key,schema_version,payload,created_at)
    VALUES ($1,$2,$3,$4,$5::jsonb,clock_timestamp())
    ON CONFLICT(source_system,event_kind,event_key) DO NOTHING`,[
      event.sourceSystem,event.eventKind,event.eventKey,
      event.schemaVersion,JSON.stringify(event.payload),
    ]);
  return true;
}


type XAuthorScamMetricRow = {
  author_id: string;
  day: string;
  score_model: string;
  numerator: string;
  denominator: string;
  computed_at_ms: string;
  observed_at: Date | string;
};

/**
 * Emit bounded author/day scam-threshold rates from the existing lexical
 * tweet_toxicity scorer. This is a heuristic content-risk rate, NOT a bot
 * classifier. It is opt-in, stable-author-ID-only and always unknown coverage.
 */
export async function emitXAuthorScamRatioObservations(
  client: PoolClient,
  options: { windowDays?: number; asOf?: Date; threshold?: number; minSample?: number } = {},
): Promise<number> {
  if (!xIntelligenceOutboxEnabled() ||
      process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED !== "true") return 0;
  const windowDays=options.windowDays??30;
  const threshold=options.threshold??0.7;
  const minSample=options.minSample??10;
  const asOf=options.asOf??new Date();
  if(!Number.isSafeInteger(windowDays)||windowDays<1||windowDays>90)
    throw new TypeError("windowDays must be an integer from 1 to 90");
  if(!Number.isFinite(threshold)||threshold<0||threshold>1)
    throw new TypeError("Invalid scam threshold");
  if(!Number.isSafeInteger(minSample)||minSample<5||minSample>1000)
    throw new TypeError("minSample must be an integer from 5 to 1000");
  if(!(asOf instanceof Date)||!Number.isFinite(asOf.getTime()))
    throw new TypeError("Invalid X author metric asOf");

  const rows=await client.query<XAuthorScamMetricRow>(
    `SELECT t.author_id,
       to_char(to_timestamp(t.posted_at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,
       tx.score_model,
       count(*) FILTER (WHERE tx.scam_score >= $3)::text AS numerator,
       count(*)::text AS denominator,
       max(tx.scored_at)::text AS computed_at_ms,
       clock_timestamp() AS observed_at
     FROM twitter_tweets t
     JOIN tweet_toxicity tx ON tx.tweet_id=t.tweet_id
     WHERE t.author_id ~ '^[1-9][0-9]{0,24}$'
       AND t.posted_at >= $1::bigint - ($2::bigint * 86400000)
       AND t.posted_at <= $1::bigint
       AND tx.scored_at <= $1::bigint
     GROUP BY t.author_id,day,tx.score_model
     HAVING count(*) >= $4
     ORDER BY day,t.author_id,tx.score_model
     LIMIT 20000`,
    [asOf.getTime(),windowDays,threshold,minSample],
  );
  let emitted=0;
  for(const row of rows.rows){
    if(!/^[1-9][0-9]{0,24}$/.test(row.author_id)||
       !/^\\d{4}-\\d{2}-\\d{2}$/.test(row.day)||
       typeof row.score_model!=="string"||!/^[-a-zA-Z0-9._:]{1,64}$/.test(row.score_model))
      throw new TypeError("Invalid X author scam metric identity");
    const denominator=Number(row.denominator),numerator=Number(row.numerator);
    const computedAt=new Date(Number(row.computed_at_ms));
    const observedAt=new Date(row.observed_at);
    if(!Number.isSafeInteger(denominator)||denominator<minSample||
       !Number.isSafeInteger(numerator)||numerator<0||numerator>denominator||
       !Number.isFinite(computedAt.getTime())||!Number.isFinite(observedAt.getTime())||
       computedAt>observedAt||observedAt>new Date(Date.now()+60_000))
      throw new TypeError("Invalid X author scam metric counts or timestamps");
    const windowStart=new Date(row.day+"T00:00:00.000Z").toISOString();
    const windowEnd=new Date(Date.parse(windowStart)+86_400_000).toISOString();
    const subjectRef="x:author:"+row.author_id;
    const modelVersion="x-scam-threshold-"+row.score_model;
    const prior=await client.query<{observation_id:string|null;observed_at:string|null}>(
      `SELECT payload #>> '{observation,observationId}' AS observation_id,
              payload #>> '{observation,observedAt}' AS observed_at
       FROM outbox_events
       WHERE source_system='x' AND event_kind='social_metric_observed'
         AND payload #>> '{observation,sourceSystem}'='x'
         AND payload #>> '{observation,metric}'='scam_ratio'
         AND payload #>> '{observation,scope}'='author_window'
         AND payload #>> '{observation,subjectRef}'=$1
         AND payload #>> '{observation,windowStart}'=$2
         AND payload #>> '{observation,windowEnd}'=$3
       ORDER BY created_at DESC LIMIT 1`,
      [subjectRef,windowStart,windowEnd],
    );
    const priorId=prior.rows[0]?.observation_id??null;
    const priorObserved=prior.rows[0]?.observed_at;
    if(priorObserved&&new Date(priorObserved)>=observedAt)continue;
    const value=numerator/denominator;
    const evidenceRef="x:author-scam-window:"+row.author_id+":"+row.day+":"+modelVersion;
    const observationBase={
      schemaVersion:"social-metric-v1",
      sourceSystem:"x",
      metric:"scam_ratio",
      scope:"author_window",
      subjectRef,
      windowStart,windowEnd,
      valueKind:"ratio",
      numerator,denominator,value,
      modelId:null,
      modelVersion,
      observedAt:observedAt.toISOString(),
      computedAt:computedAt.toISOString(),
      coverageStatus:"unknown",
      evidenceCount:denominator,
      supersedesObservationId:priorId,
      evidenceRef,
    };
    const observationId="x:author:"+row.author_id+":scam:"+row.day+":"+
      createHash("sha256").update(JSON.stringify(observationBase)).digest("hex").slice(0,32);
    const observationSha256=createHash("sha256").update(JSON.stringify({
      observationId,...observationBase,
    })).digest("hex");
    const observation={observationId,...observationBase,observationSha256};
    await client.query(
      `INSERT INTO outbox_events
        (source_system,event_kind,event_key,schema_version,payload,created_at)
       VALUES('x','social_metric_observed',$1,'social-metric-v1',$2::jsonb,clock_timestamp())
       ON CONFLICT(source_system,event_kind,event_key) DO NOTHING`,
      [observationId,JSON.stringify({observation})],
    );
    emitted++;
  }
  return emitted;
}
