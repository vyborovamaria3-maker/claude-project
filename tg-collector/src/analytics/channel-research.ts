import type { PoolClient } from "pg";
import { ANALYSIS_VERSION } from "./extract.js";
import { OUTCOME_VERSION } from "./token-intelligence.js";

export const CHANNEL_RESEARCH_VERSION = "channel-outcome-cohort-v1";
export type CohortCounts = {
  firstMentions:number; matured:number; evaluated:number; wins:number; riskAssessed:number; riskEvents:number;
};

export function summarizeChannelCohort(counts:CohortCounts){
  for(const value of Object.values(counts)){
    if(!Number.isSafeInteger(value)||value<0)throw new TypeError("invalid cohort count");
  }
  const {firstMentions,matured,evaluated,wins,riskAssessed,riskEvents}=counts;
  if(matured>firstMentions||evaluated>matured||wins>evaluated||
      riskAssessed>matured||riskEvents>riskAssessed)throw new TypeError("inconsistent cohort counts");
  const missing=matured-evaluated;
  return {
    version:CHANNEL_RESEARCH_VERSION,
    ...counts,
    pendingHorizon:firstMentions-matured,
    missingMaturedOutcomes:missing,
    outcomeCoverage:matured?evaluated/matured:null,
    observedWinRate:evaluated?wins/evaluated:null,
    // Explicit worst/best-case bounds over the matured universe. Not a CI.
    maturedWinRateBounds:matured?{low:wins/matured,high:(wins+missing)/matured}:null,
    observedRiskRate:riskAssessed?riskEvents/riskAssessed:null,
    riskCoverage:matured?riskAssessed/matured:null,
    sampleQuality:evaluated<20?"limited_sample":"descriptive_sample",
    interpretation:"first_observed_mention_per_token_current_revision_descriptive_not_causal_or_predictive",
    coverage:"unknown" as const,
  };
}

function validateSourceId(sourceId:string) {
  if(!/^[1-9][0-9]{0,18}$/.test(sourceId)||BigInt(sourceId)>9223372036854775807n)
    throw new TypeError("invalid source ID");
}

const measurements = `WITH candidates AS (
      SELECT DISTINCT ON (tm.chain_id,tm.mint,tm.message_id)
        tm.source_id,tm.message_id,tm.chain_id,tm.mint,tm.message_date,tm.analysis_version,tm.observed_at,
        m.forward_message_id
      FROM tg_token_mentions tm JOIN tg_messages m USING(source_id,message_id)
      WHERE tm.source_id=$1::bigint AND tm.analysis_version=$2
        AND tm.resolution_status='confirmed' AND tm.orphaned=FALSE
        AND m.deleted_at IS NULL AND tm.chain_id='solana-mainnet'
        AND tm.message_date>=now()-interval '30 days' AND tm.message_date<=now()
        AND tm.observed_at<=now()
      ORDER BY tm.chain_id,tm.mint,tm.message_id,tm.message_date,tm.observed_at,tm.mention_type
    ), attributed AS (
      SELECT c.*,origin.channel_id FROM candidates c
      LEFT JOIN LATERAL (
        SELECT min(l.target_key) AS channel_id FROM tg_message_links l
        WHERE l.source_id=c.source_id AND l.message_id=c.message_id
          AND l.kind='forward' AND l.target_kind='channel_id'
          AND l.analysis_version=c.analysis_version
        HAVING count(DISTINCT l.target_key)=1 AND min(l.target_key) ~ '^[1-9][0-9]{0,18}$'
      ) origin ON c.forward_message_id>0
    ), first_mentions AS (
      SELECT DISTINCT ON (tm.chain_id,tm.mint) tm.* FROM attributed tm
      ORDER BY tm.chain_id,tm.mint,tm.message_date,tm.observed_at,tm.message_id
    ), cohort AS (
      SELECT f.*,o.price_at_mention,o.price_24h,o.outcome_status,o.risk_assessed,o.risk_event,
        f.message_date<=now()-interval '25 hours' AS matured
      FROM first_mentions f LEFT JOIN tg_token_outcomes o
        ON o.source_id=f.source_id AND o.message_id=f.message_id AND o.chain_id=f.chain_id AND o.mint=f.mint
        AND o.analysis_version=f.analysis_version AND o.model_version=$3 AND o.calculated_at<=now()
        AND o.mention_time=f.message_date
    ), measured AS (
      SELECT *, (matured AND outcome_status IN ('complete','risk_confirmed')
        AND price_at_mention>0 AND price_24h>0) AS evaluated FROM cohort
    )`;

/**
 * Current-state research profile, NOT a historical as-of backtest.
 * Select the earliest confirmed mention in the rolling cohort BEFORE looking
 * at outcomes, so a later successful call cannot replace an unpriced first one.
 * No claim is made that stored mentions cover the channel's full history.
 */
export async function queryChannelCohort(tx:Pick<PoolClient,"query">,sourceId:string){
  validateSourceId(sourceId);
  const result=await tx.query<{
    first_mentions:string;matured:string;evaluated:string;wins:string;risk_assessed:string;risk_events:string;
    forwarded:string;forward_evaluated:string;forward_wins:string;forward_posts:string;forward_families:string;
  }>(`${measurements}
    SELECT count(*)::text AS first_mentions,
      (SELECT count(*) FROM attributed WHERE channel_id IS NOT NULL)::text AS forward_posts,
      (SELECT count(DISTINCT (mint,channel_id,forward_message_id)) FROM attributed
         WHERE channel_id IS NOT NULL)::text AS forward_families,
      count(*) FILTER (WHERE channel_id IS NOT NULL)::text AS forwarded,
      count(*) FILTER (WHERE channel_id IS NOT NULL AND evaluated)::text AS forward_evaluated,
      count(*) FILTER (WHERE channel_id IS NOT NULL AND evaluated AND price_24h>price_at_mention)::text AS forward_wins,
      count(*) FILTER (WHERE matured)::text AS matured,
      count(*) FILTER (WHERE evaluated)::text AS evaluated,
      count(*) FILTER (WHERE evaluated AND price_24h>price_at_mention)::text AS wins,
      count(*) FILTER (WHERE matured AND risk_assessed IS TRUE)::text AS risk_assessed,
      count(*) FILTER (WHERE matured AND risk_assessed IS TRUE AND risk_event IS TRUE)::text AS risk_events
    FROM measured`,[sourceId,ANALYSIS_VERSION,OUTCOME_VERSION]);
  const row=result.rows[0];
  if(!row)throw new Error("channel cohort aggregate unavailable");
  const forwarded=Number(row.forwarded);
  const evaluated=Number(row.forward_evaluated);
  const wins=Number(row.forward_wins);
  const posts=Number(row.forward_posts);
  const families=Number(row.forward_families);
  return {sourceId,
    forwardEvidence:{
      tokenPostPairs:posts, distinctTokenOrigins:families, repeatTokenForwards:posts-families,
      firstMentions:forwarded, unknownOriginFirstMentions:Number(row.first_mentions)-forwarded,
      evaluated, wins, observedWinRate:evaluated?wins/evaluated:null,
    },windowDays:30,horizonHours:24,horizonMaturityHours:25,
    ...summarizeChannelCohort({firstMentions:Number(row.first_mentions),matured:Number(row.matured),
      evaluated:Number(row.evaluated),wins:Number(row.wins),riskAssessed:Number(row.risk_assessed),riskEvents:Number(row.risk_events)})};
}

export type MatchedObservation = {
  mint: string;
  published_ms: string;
  origin: string | null;
  matured: boolean;
  win: boolean | null;
};

export function compareChannels(primary: MatchedObservation[], peer: MatchedObservation[]) {
  const byMint = new Map(peer.map(row => [row.mint, row]));
  let sharedTokens = 0, outsideHour = 0, sameForward = 0, pending = 0;
  let matured = 0, evaluated = 0, primaryWins = 0, peerWins = 0, unknownOrigins = 0;
  for (const a of primary) {
    const b = byMint.get(a.mint);
    if (!b) continue;
    sharedTokens++;
    if (Math.abs(Number(a.published_ms) - Number(b.published_ms)) > 3_600_000) {
      outsideHour++;
      continue;
    }
    if (a.origin !== null && a.origin === b.origin) {
      sameForward++;
      continue;
    }
    if (!a.origin || !b.origin) unknownOrigins++;
    if (!a.matured || !b.matured) {
      pending++;
      continue;
    }
    matured++;
    if (a.win === null || b.win === null) continue;
    evaluated++;
    if (a.win) primaryWins++;
    if (b.win) peerWins++;
  }
  const delta = primaryWins - peerWins;
  const missing = matured - evaluated;
  return {
    scope: "same_mint_first_mentions_within_60_minutes_descriptive",
    primaryTokens: primary.length, peerTokens: peer.length, sharedTokens, outsideHour,
    excludedSameForward: sameForward, unknownOrigins, pending, matured, evaluated, missing,
    pairedCoverage: matured ? evaluated / matured : null,
    primaryWinRate: evaluated ? primaryWins / evaluated : null,
    peerWinRate: evaluated ? peerWins / evaluated : null,
    winRateDifference: evaluated ? delta / evaluated : null,
    // Conservative extremes for incomplete pairs, not a confidence interval.
    maturedDifferenceBounds: matured ? {
      low: (delta - missing) / matured, high: (delta + missing) / matured,
    } : null,
    sampleQuality: evaluated < 20 ? "limited_sample" : "descriptive_sample",
  };
}

export async function queryComparison(tx: Pick<PoolClient,"query">, sourceId:string, peerId:string) {
  validateSourceId(sourceId);
  validateSourceId(peerId);
  if (sourceId === peerId) throw new TypeError("Choose two different sources");
  async function observations(id: string) {
    const result = await tx.query<MatchedObservation>(`${measurements}
      SELECT mint, (extract(epoch FROM message_date)*1000)::text AS published_ms,
        channel_id || ':' || forward_message_id::text AS origin,
        matured, CASE WHEN evaluated THEN price_24h>price_at_mention END AS win
      FROM measured`, [id, ANALYSIS_VERSION, OUTCOME_VERSION]);
    return result.rows;
  }
  return { peerId, ...compareChannels(await observations(sourceId), await observations(peerId)) };
}
