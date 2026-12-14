import {sourceTiming,timingPolicy} from "./source-timing.mjs";
import { formatSourceId, parseTokenId } from "@claude-project/contracts";
import { computeAQS } from "../../solana-launcher/lib/trade/audience-quality-score.ts";
import { policy, telegramAudience, rankSources } from "../dist/source-ranking.js";
import { firstMentions, marketPairs, audienceSamples } from "./source-ranking-queries.mjs";

const limit = 50000, batchSize = 500;
function numeric(value) {
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)) value = Number(value);
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}
function counter(value) {
  const n = numeric(value);
  return Number.isSafeInteger(n) ? n : null;
}

function displayLabel(platform, label) {
  if (typeof label !== "string") return null;
  if (platform === "x") return /^[A-Za-z0-9_]{1,15}$/.test(label) ? "@"+label : null;
  return label.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0,64) || null;
}

function dateMillis(value) {
  const ms = value instanceof Date ? value.getTime() :
    typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

export function xAudience(posts, now) {
  const p = posts[0]?.profile;
  const createdAt = posts[0]?.created;
  const profile = {
    followers: counter(p?.followers_count), following: counter(p?.following_count),
    listedCount: counter(p?.listed_count), postsCount: counter(p?.tweet_count ?? p?.post_count),
  };
  const recentPosts = posts.map(row => ({
    views: counter(row.views), likes: counter(row.likes), retweets: counter(row.reposts),
  }));
  const result = computeAQS({...profile, createdAt, recentPosts}, now);
  const blockers = [...result.blockers];
  const createdMs = dateMillis(createdAt);
  if (Object.values(profile).includes(null) || createdMs === null || createdMs > now) blockers.push("incomplete_profile");
  const metricTimes = posts.filter((_,i)=>Object.values(recentPosts[i]).every(n=>n!==null))
    .map(row=>dateMillis(row.metrics_observed_at)).filter((value)=>value!==null && value<=now);
  const observationAgeMinutes = metricTimes.length ? (now-Math.max(...metricTimes))/60000 : null;
  if (observationAgeMinutes === null) blockers.push("missing_observation_time");
  else if (observationAgeMinutes > 48*60) blockers.push("stale_observation");
  const flags = [...result.flags];
  if (blockers.includes("stale_observation")) flags.push("stale_observation");
  return {
    method: "x_aqs_v4_proxy", score: blockers.length ? null : result.aqs,
    followerLevelEvidence: result.followerLevelEvidence,
    organicFollowersEstimate: blockers.length ? null : result.organicFollowersEstimate,
    organicRange: blockers.length ? null : result.organicRange,
    organicEstimateInterpretation: result.organicEstimateInterpretation,
    sampled: result.sampleSize, usable: result.usablePostCount, coverage: result.metricCoverage,
    observationAgeMinutes, accountAgeDays: createdMs === null ? null : (now-createdMs)/86400000,
    medianViews: result.usablePostCount ? result.metrics.medianViews : null, madViews: result.usablePostCount ? result.metrics.madViews : null,
    reachSpikeRatio: result.metrics.spikeRatio, reachCv: result.metrics.coefficientOfVariation,
    medianForwardRate: null, medianReplyRate: null,
    confidence: blockers.length ? "Low" : result.confidence,
    confidenceInterpretation: "sample_quality_not_calibrated_probability",
    blockers, flags, interpretation: "engagement_quality_proxy_not_verified_followers",
  };
}

async function addMarketData(tx, calls, now) {
  const eligible = calls.filter(r => !r.forwarded && r.published <= now-timingPolicy.firstMatureMinutes*60000);
  for (let start=0; start<eligible.length; start+=batchSize) {
    const batch = eligible.slice(start,start+batchSize);
    const {rows} = await tx.query(marketPairs, [
      batch.map(r=>r.mint),batch.map(r=>new Date(r.published).toISOString()),new Date(now),
    ]);
    if (rows.length !== batch.length) throw new Error("market_batch_incomplete");
    const seen=new Set();
    for (const row of rows) {
      if(!Number.isInteger(row.ord) || row.ord<1 || row.ord>batch.length || seen.has(row.ord))throw Error('market_batch_incomplete');
      seen.add(row.ord);
      const target = batch[row.ord-1];
      target.preHour = numeric(row.pre_hour);
      target.justBefore = numeric(row.just_before);
      target.after15 = numeric(row.after_15);
      target.after60 = numeric(row.after_60);
      target.entry = numeric(row.entry);
      target.exit = numeric(row.exit);
      target.liquidity = numeric(row.liquidity);
    }
  }
}

async function readAudiences(tx, platform, ids, from, now) {
  const result = new Map();
  for (let start=0; start<ids.length; start+=batchSize) {
    const batch = ids.slice(start,start+batchSize);
    const {rows} = await tx.query(audienceSamples[platform],
      [batch,from,new Date(now-86400000),new Date(now)]);
    const groups = new Map(batch.map(id => [id,[]]));
    for (const row of rows) groups.get(row.account).push(row);
    for (const [id,posts] of groups) {
      result.set(formatSourceId(platform,id),platform==="tg" ? telegramAudience(posts.map(row=>({
        views:counter(row.views), forwards:counter(row.forwards), replies:counter(row.replies),
        collectedAtMs:dateMillis(row.collected_at),
      })),now) : xAudience(posts,now));
    }
  }
  return result;
}

// Source and market readers are supplied by the caller. No cross-database writes.
export async function sourceReport(platform, tx, market, now, sales=new Map(), capture=false) {
  if (!["tg","x"].includes(platform) || !Number.isSafeInteger(now)) throw new TypeError("invalid_report_options");
  const from = new Date(now - policy.windowDays*86400000);
  const {rows} = await tx.query(firstMentions[platform],[from,new Date(now),limit+1]);
  if (rows.length > limit) throw new RangeError("ranking_limit_exceeded");
  const calls = [], ids = new Set(), labels = new Map();
  for (const row of rows) {
    if (!parseTokenId("solana:"+row.mint)) continue;
    ids.add(row.account);
    const source = formatSourceId(platform,row.account), label = displayLabel(platform,row.label);
    if (label && (!labels.has(source) || row.published > labels.get(source).at))
      labels.set(source,{label,at:row.published});
    calls.push({source,mint:row.mint,
      published:row.published.getTime(),received:row.received.getTime(),forwarded:row.forwarded,
      entry:null,exit:null,liquidity:null});
  }
  await addMarketData(market,calls,now);
  const audience = await readAudiences(tx,platform,[...ids],from,now);
  const timing=sourceTiming(calls,now,sales);
  const sources = rankSources(platform,calls,audience,now)
    .map(row=>({...row,timing:timing.get(row.source),label:labels.get(row.source)?.label ?? null}));
  return {
    ...(capture?{recentMentions:calls.filter(c=>!c.forwarded && c.published>now-360000 &&
      c.received>=c.published).map(({mint,source,published,received})=>({
        mint,source,published,received,timingScore:timing.get(source).score,
      }))}:{}),
    platform,timingPolicy,timingRanked:sources.filter(s=>s.timing.rank!==null).length, invalidMintPairs:rows.length-calls.length, total:sources.length,
    ranked:sources.filter(s=>s.rank!==null).length,
    marketRanked:sources.filter(s=>s.marketRank!==null).length, sources,
  };
}
