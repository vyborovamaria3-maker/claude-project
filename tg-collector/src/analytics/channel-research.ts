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

/**
 * Current-state research profile, NOT a historical as-of backtest.
 * Select the earliest confirmed mention in the rolling cohort BEFORE looking
 * at outcomes, so a later successful call cannot replace an unpriced first one.
 * No claim is made that stored mentions cover the channel's full history.
 */
export async function queryChannelCohort(tx:Pick<PoolClient,"query">,sourceId:string){
  if(!/^[1-9][0-9]{0,18}$/.test(sourceId)||BigInt(sourceId)>9223372036854775807n)
    throw new TypeError("invalid source ID");
  const result=await tx.query<{
    first_mentions:string;matured:string;evaluated:string;wins:string;risk_assessed:string;risk_events:string;
  }>(`WITH first_mentions AS (
      SELECT DISTINCT ON (tm.chain_id,tm.mint)
        tm.source_id,tm.message_id,tm.chain_id,tm.mint,tm.message_date,tm.analysis_version
      FROM tg_token_mentions tm JOIN tg_messages m USING(source_id,message_id)
      WHERE tm.source_id=$1::bigint AND tm.analysis_version=$2
        AND tm.resolution_status='confirmed' AND tm.orphaned=FALSE
        AND m.deleted_at IS NULL AND tm.chain_id='solana-mainnet'
        AND tm.message_date>=now()-interval '30 days' AND tm.message_date<=now()
        AND tm.observed_at<=now()
      ORDER BY tm.chain_id,tm.mint,tm.message_date,tm.observed_at,tm.message_id,tm.mention_type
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
    )
    SELECT count(*)::text AS first_mentions,
      count(*) FILTER (WHERE matured)::text AS matured,
      count(*) FILTER (WHERE evaluated)::text AS evaluated,
      count(*) FILTER (WHERE evaluated AND price_24h>price_at_mention)::text AS wins,
      count(*) FILTER (WHERE matured AND risk_assessed IS TRUE)::text AS risk_assessed,
      count(*) FILTER (WHERE matured AND risk_assessed IS TRUE AND risk_event IS TRUE)::text AS risk_events
    FROM measured`,[sourceId,ANALYSIS_VERSION,OUTCOME_VERSION]);
  const row=result.rows[0];
  if(!row)throw new Error("channel cohort aggregate unavailable");
  return {sourceId,windowDays:30,horizonHours:24,horizonMaturityHours:25,
    ...summarizeChannelCohort({firstMentions:Number(row.first_mentions),matured:Number(row.matured),
      evaluated:Number(row.evaluated),wins:Number(row.wins),riskAssessed:Number(row.risk_assessed),riskEvents:Number(row.risk_events)})};
}
