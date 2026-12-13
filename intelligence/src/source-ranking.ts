/** Current-state descriptive rankings. Nothing here is an order or alert gate. */
export const policy = {
  version: "source-research-v1",
  windowDays: 30, matureHours: 25, horizonHours: 24,
  minimumEvaluated: 20, minimumCoverage: 0.70,
  minimumComparable: 5, maxCollectionLagMinutes: 10,
  severeLossPct: -50, speedHalfLifeMinutes: 60, tgFullShareRate: 0.02,
  weights: { performance: 35, downside: 20, liquidity: 15, speed: 15, audience: 15 },
} as const;

export type FirstMention = {
  source: string; mint: string; published: number; received: number;
  forwarded: boolean; entry: number | null; exit: number | null; liquidity: number | null;
};
export type Audience = {
  method: "x_aqs_v4_proxy" | "tg_engagement_proxy_v2";
  organicFollowersEstimate: number | null;
  organicRange: { low:number; high:number } | null;
  followerLevelEvidence: "not_sampled";
  score: number | null;
  sampled: number;
  usable: number;
  coverage: number;
  observationAgeMinutes: number | null;
  accountAgeDays: number | null;
  medianViews: number | null;
  madViews: number | null;
  reachSpikeRatio: number | null;
  reachCv: number | null;
  medianForwardRate: number | null;
  medianReplyRate: number | null;
  confidence: "Low" | "Medium" | "High";
  confidenceInterpretation: "sample_quality_not_calibrated_probability";
  blockers: string[];
  flags: string[];
  interpretation: "engagement_quality_proxy_not_verified_followers" | "forward_rate_score_with_reply_and_reach_diagnostics_not_member_verification";
};

function median(values: number[]): number | null {
  if (!values.length) return null;
  values.sort((a,b) => a-b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid]! : (values[mid-1]! + values[mid]!) / 2;
}
const clamp = (v: number) => Math.min(100, Math.max(0, v));
const rounded = (v: number) => Math.round(v * 100) / 100;
const known = (v: number | null): v is number => v !== null && Number.isFinite(v) && v >= 0;
const count = (v: number | null): v is number => known(v) && Number.isSafeInteger(v);

export function telegramAudience(
  posts: {views: number | null; forwards: number | null; replies?: number | null; collectedAtMs?: number | null}[],
  nowMs: number,
): Audience {
  const views = posts.map(p => p.views).filter(count);
  const forwardRates = posts.filter(p => count(p.views) && p.views > 0 && count(p.forwards))
    .map(p => p.forwards! / p.views!);
  const replyRates = posts.filter(p => count(p.views) && p.views > 0 && count(p.replies ?? null))
    .map(p => p.replies! / p.views!);
  const medianViews = median([...views]);
  const madViews = medianViews === null ? null : median(views.map(v => Math.abs(v - medianViews)));
  const meanViews = views.length ? views.reduce((sum,v)=>sum+v,0)/views.length : null;
  const reachCv = meanViews && meanViews > 0
    ? Math.sqrt(views.reduce((sum,v)=>sum+(v-meanViews)**2,0)/views.length)/meanViews : null;
  const reachSpikeRatio = medianViews !== null && medianViews > 0 && views.length
    ? Math.max(...views)/medianViews : null;
  const collected = posts.filter(p=>count(p.views) && p.views>0 && count(p.forwards)).map(p=>p.collectedAtMs).filter((v):v is number =>
    typeof v==="number" && Number.isFinite(v) && v>=0 && v<=nowMs);
  const observationAgeMinutes = collected.length ? (nowMs-Math.max(...collected))/60000 : null;
  const rate = median(forwardRates), replyRate = median(replyRates);
  const usable = forwardRates.length, coverage = posts.length ? usable/posts.length : 0;
  const blockers: string[] = [];
  if (usable < 8) blockers.push("too_few_posts");
  if (coverage < 0.5) blockers.push("low_coverage");
  if (observationAgeMinutes === null) blockers.push("missing_observation_time");
  else if (observationAgeMinutes > 48*60) blockers.push("stale_observation");
  const confidence = usable >= 20 && coverage >= 0.8 && observationAgeMinutes !== null && observationAgeMinutes <= 24*60
    ? "High" : usable >= 8 && coverage >= 0.5 && observationAgeMinutes !== null && observationAgeMinutes <= 48*60
      ? "Medium" : "Low";
  const flags: string[] = [];
  if (reachSpikeRatio !== null && reachSpikeRatio > 5) flags.push("viral_reach_spike");
  if (reachCv !== null && reachCv > 1.2) flags.push("unstable_reach");
  return {
    organicFollowersEstimate:null, organicRange:null, followerLevelEvidence:"not_sampled",
    method: "tg_engagement_proxy_v2", score: blockers.length || rate === null ? null : rounded(clamp(100*rate/policy.tgFullShareRate)),
    sampled: posts.length, usable, coverage, observationAgeMinutes, accountAgeDays: null,
    medianViews, madViews, reachSpikeRatio, reachCv, medianForwardRate: rate, medianReplyRate: replyRate,
    confidence, confidenceInterpretation: "sample_quality_not_calibrated_probability",
    blockers, flags, interpretation: "forward_rate_score_with_reply_and_reach_diagnostics_not_member_verification",
  };
}

function summarize(source: string, rows: FirstMention[], audience: Audience | null,
                   delays: Map<FirstMention, number>, cutoff: number) {
  const returns: number[] = [], liquidities: number[] = [], lags: number[] = [];
  let pending = 0, excludedForwards = 0, matured = 0, wins = 0, severeLosses = 0;
  for (const row of rows) {
    if (row.forwarded) { excludedForwards++; continue; }
    if (row.published > cutoff) { pending++; continue; }
    matured++;
    const lag = delays.get(row);
    if (lag !== undefined) lags.push(lag);
    if (known(row.liquidity)) liquidities.push(row.liquidity);
    if (!known(row.entry) || !row.entry || !known(row.exit)) continue;
    const pct = 100 * (row.exit / row.entry - 1);
    if (!Number.isFinite(pct)) continue;
    returns.push(pct);
    if (pct > 0) wins++;
    if (pct <= policy.severeLossPct) severeLosses++;
  }
  const evaluated = returns.length;
  const missing = matured - evaluated;
  const medianReturnPct = median(returns), medianLiquidityUsd = median(liquidities);
  const medianDelayMinutes = median(lags);
  const marketBlockers: string[] = [];
  if (evaluated < policy.minimumEvaluated) marketBlockers.push("too_few_outcomes");
  if (!matured || evaluated < policy.minimumCoverage * matured) marketBlockers.push("low_price_coverage");
  if (!matured || liquidities.length < policy.minimumCoverage * matured) marketBlockers.push("low_liquidity_coverage");
  const blockers = [...marketBlockers];
  if (lags.length < policy.minimumComparable) blockers.push("too_few_timed_peers");
  const audienceScore = audience?.score ?? null;
  if (!known(audienceScore) || audienceScore > 100) blockers.push("insufficient_audience");
  const factors = {
    performance: medianReturnPct === null ? null : clamp(50 + medianReturnPct),
    downside: evaluated ? 100 * (1 - severeLosses / evaluated) : null,
    liquidity: medianLiquidityUsd === null ? null :
      clamp((Math.log10(Math.max(1,medianLiquidityUsd)) - 3) * 100 / 3),
    speed: medianDelayMinutes === null ? null : 100 * 2 ** (-medianDelayMinutes / policy.speedHalfLifeMinutes),
    audience: audienceScore,
  };
  const w = policy.weights;
  const points = marketBlockers.length ? null :
    w.performance * factors.performance! + w.downside * factors.downside! + w.liquidity * factors.liquidity!;
  const marketScore = points === null ? null : rounded(points / (w.performance + w.downside + w.liquidity));
  const score = blockers.length || points === null ? null :
    rounded((points + w.speed * factors.speed! + w.audience * factors.audience!) / 100);
  return {
    source, rank: null as number | null, score, marketRank: null as number | null, marketScore,
    factors, blockers, marketBlockers, audience,
    firstMentions: rows.length, excludedForwards, pending, matured, evaluated, missing,
    priceCoverage: matured ? evaluated / matured : null,
    medianReturnPct, winRate: evaluated ? wins / evaluated : null,
    winRateBounds: matured ? {low:wins/matured,high:(wins+missing)/matured} : null,
    severeLosses, severeLossRate: evaluated ? severeLosses / evaluated : null,
    severeLossRateBounds: matured ? {low:severeLosses/matured,high:(severeLosses+missing)/matured} : null,
    medianLiquidityUsd, liquiditySamples: liquidities.length,
    comparableTokens: lags.length, medianDelayMinutes,
  };
}

type Summary = ReturnType<typeof summarize>;
function assignRanks(rows: Summary[], key: "score" | "marketScore", rank: "rank" | "marketRank") {
  const ordered = rows.filter(r => r[key] !== null).sort((a,b) => b[key]! - a[key]!);
  let position = 0;
  ordered.forEach((row,i) => {
    if (!i || row[key] !== ordered[i-1]![key]) position = i + 1;
    row[rank] = position;
  });
}

/** One platform per call. A repost selected first must never be replaced with a later success. */
export function rankSources(platform: "tg" | "x", rows: FirstMention[], audiences: ReadonlyMap<string,Audience>, now: number) {
  if (!Number.isSafeInteger(now)) throw new TypeError("invalid clock");
  const cutoff = now - policy.matureHours * 3600000;
  const groups = new Map<string, FirstMention[]>(), peers = new Map<string, FirstMention[]>();
  const unique = new Set<string>();
  for (const row of rows) {
    const key = row.source + "/" + row.mint;
    if (!row.source.startsWith(platform === "x" ? "x:account:" : "tg:source:") || unique.has(key) ||
        !Number.isSafeInteger(row.published) || !Number.isSafeInteger(row.received) ||
        row.published > now || row.received > now || row.published < now - policy.windowDays * 86400000) {
      throw new TypeError("invalid or duplicate first mention");
    }
    unique.add(key);
    if (!groups.has(row.source)) groups.set(row.source, []);
    groups.get(row.source)!.push(row);
    const lag = row.received - row.published;
    if (row.forwarded || row.published > cutoff || lag < 0 || lag > policy.maxCollectionLagMinutes * 60000) continue;
    if (!peers.has(row.mint)) peers.set(row.mint, []);
    peers.get(row.mint)!.push(row);
  }
  const delays = new Map<FirstMention,number>();
  for (const matches of peers.values()) {
    if (matches.length < 2) continue;
    const first = matches.reduce((min,r) => Math.min(min,r.published), Infinity);
    for (const row of matches) delays.set(row,(row.published - first)/60000);
  }
  const result = Array.from(groups, ([id, calls]) =>
    summarize(id,calls,audiences.get(id) ?? null,delays,cutoff));
  assignRanks(result,"score","rank");
  assignRanks(result,"marketScore","marketRank");
  return result.sort((a,b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) ||
    (a.marketRank ?? Infinity) - (b.marketRank ?? Infinity) || a.source.localeCompare(b.source));
}
