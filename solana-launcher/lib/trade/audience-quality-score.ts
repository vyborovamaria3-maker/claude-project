/**
 * Audience Quality Score (AQS)
 *
 * Heuristic audience-quality estimation using only profile and recent-post
 * metrics available from X GraphQL.
 *
 * This does NOT inspect individual followers and is NOT proof that a follower
 * is real or fake.
 */

export interface RecentPostInput {
  views: number | null;
  likes: number;
  retweets: number;
  replies: number;
  quotes: number;
  bookmarks: number;
}

export interface ProfileInput {
  followers: number;
  following: number | null;
  postsCount: number;
  createdAt: string | null;
  verified: boolean;
  blueVerified: boolean;
  listedCount: number;
  favouritesCount: number;
  mediaCount: number;
  recentPosts: RecentPostInput[];
}

export type AQSConfidence = "Low" | "Medium" | "High";

export type AQSBlocker = "invalid_followers" | "invalid_following" | "too_few_posts" | "low_coverage";

export interface AQSResult {
  version: "aqs-v3-organic-estimate";
  aqs: number | null;
  organicFollowersEstimate: number | null;
  organicRange: { low: number; high: number } | null;
  organicEstimateMethod: "quality_weighted_followers_heuristic_v1";
  organicEstimateInterpretation: "scenario_not_measured_real_followers_or_confidence_interval";
  followerLevelEvidence: "not_sampled";
  confidence: AQSConfidence;
  confidenceInterpretation: "sample_quality_not_calibrated_probability";
  blockers: AQSBlocker[];
  excludedPostCount: number;
  sampleSize: number;
  usablePostCount: number;
  metricCoverage: number;
  signals: { s1: number; s2: number; s3: number; s4: number; s5: number };
  metrics: {
    viewsCoverage: number;
    viewsSampleCount: number;
    engagementPerView: number | null;
    avgViews: number;
    medianViews: number;
    medianLikes: number;
    medianRetweets: number;
    madViews: number;
    accountAgeYears: number | null;
    avgLikes: number;
    viewsPerFollower: number;
    engagementPerFollower: number;
    likeRate: number;
    retweetRate: number;
    coefficientOfVariation: number;
    spikeRatio: number;
  };
  flags: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Clamp a finite number to [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Convert a numeric value to a finite non-negative number. */
function nonNegative(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, value);
}

/** Arithmetic mean. Empty arrays return 0. */
export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  const normalized = values.map(nonNegative);
  const scale = Math.max(...normalized);
  if (scale === 0) return 0;
  return (normalized.reduce((sum, value) => sum + value / scale, 0) /
    normalized.length) * scale;
}

/** Median. Empty arrays return 0. */
export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.map(nonNegative).sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : sorted[middle - 1] / 2 + sorted[middle] / 2;
}

/** Population standard deviation. Empty/single arrays return 0. */
export function std(values: number[]): number {
  if (values.length <= 1) return 0;
  const normalized = values.map(nonNegative);
  const scale = Math.max(...normalized);
  if (scale === 0) return 0;
  const scaled = normalized.map((value) => value / scale);
  const avg = scaled.reduce((sum, value) => sum + value, 0) / scaled.length;
  const variance = scaled.reduce(
    (sum, value) => sum + (value - avg) ** 2,
    0,
  ) / scaled.length;
  return scale * Math.sqrt(variance);
}

/**
 * Account age in years.
 * Unknown, invalid or future dates return null instead of being treated as new.
 */
function accountAgeYears(createdAt: string | null, nowMs: number): number | null {
  if (!createdAt) return null;
  const createdMs = Date.parse(createdAt);
  if (!Number.isFinite(createdMs) || createdMs > nowMs) return null;
  return Math.max(0, nowMs - createdMs) / DAY_MS / 365;
}

/** Profile Health signal S1. */
function computeS1(input: ProfileInput, ageYears: number | null): number {
  const followers = nonNegative(input.followers);
  const followingKnown = knownMetric(input.following);
  const following: number = followingKnown ? (input.following as number) : 0;
  const postsCount = nonNegative(input.postsCount);
  const listedCount = nonNegative(input.listedCount);

  const ratio = followingKnown ? followers / Math.max(following, 1) : 0;
  const scoreRatio = followingKnown ? clamp(ratio / 10, 0, 1) * 100 : 0;
  const scoreAge = ageYears == null ? 0 : clamp(ageYears / 5, 0, 1) * 100;
  const scorePosts = clamp(postsCount / 5000, 0, 1) * 100;
  const scoreListed = clamp(listedCount / 500, 0, 1) * 100;
  // Verification is not evidence of audience authenticity.

  return clamp(
    0.30 * scoreRatio +
      0.25 * scoreAge +
      0.15 * scorePosts +
      0.30 * scoreListed,
    0,
    100,
  );
}

/** Reach signal S2. */
function computeS2(avgViews: number, followers: number, postCount: number): number {
  if (postCount === 0) return 0;
  const vpf = avgViews / Math.max(followers, 1);
  return clamp(vpf / 0.5, 0, 1) * 100;
}

/** Engagement signal S3. */
function computeS3(
  avgLikes: number,
  avgRetweets: number,
  avgViews: number,
  postCount: number,
): number {
  if (postCount === 0) return 0;
  const likeRate = avgLikes / Math.max(avgViews, 1);
  const rtRate = avgRetweets / Math.max(avgViews, 1);
  const scoreLike = clamp(likeRate / 0.05, 0, 1) * 100;
  const scoreRt = clamp(rtRate / 0.01, 0, 1) * 100;
  return 0.6 * scoreLike + 0.4 * scoreRt;
}

/** Consistency signal S4. */
function computeS4(medianViews: number, madViews: number, postCount: number): number {
  if (postCount === 0 || medianViews <= 0) return 0;
  return clamp(1 - madViews / medianViews, 0, 1) * 100;
}

/** Engagement-per-follower signal S5. */
function computeS5(avgLikes: number, followers: number, postCount: number): number {
  if (postCount === 0) return 0;
  const epf = avgLikes / Math.max(followers, 1);
  return clamp(epf / 0.02, 0, 1) * 100;
}

/** Sample quality, not a probability or an estimate of actual followers. */
function computeConfidence(postCount: number, coverage: number): AQSConfidence {
  if (postCount >= 20 && coverage >= 0.8) return "High";
  if (postCount >= 8 && coverage >= 0.5) return "Medium";
  return "Low";
}
function knownMetric(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Compute AQS from supplied profile + recent-post metrics. */
export function computeAQS(
  input: ProfileInput,
  nowMs: number = Date.now(),
): AQSResult {
  const followers = nonNegative(input.followers);
  const followingKnown = knownMetric(input.following);
  const following: number = followingKnown ? (input.following as number) : 0;
  const recentPosts = Array.isArray(input.recentPosts) ? input.recentPosts : [];

  // Missing view counts are unknown. Explicit zero is an observed count.
  const viewsSampleCount = recentPosts.filter(post => knownMetric(post.views)).length;
  const viewsCoverage = recentPosts.length ? viewsSampleCount / recentPosts.length : 0;
  const reactions = (post: RecentPostInput) => [post.likes, post.retweets, post.replies, post.quotes, post.bookmarks];
  const complete = recentPosts.filter(post => reactions(post).every(knownMetric));
  const paired = complete.filter(post => knownMetric(post.views) && post.views! > 0);
  const total = (posts: RecentPostInput[]) => posts.reduce((sum, post) =>
    sum + reactions(post).reduce((a,b)=>a+b,0), 0);
  const engagementPerView = paired.length
    ? total(paired) / paired.reduce((sum,post)=>sum+post.views!,0) : null;
  const usable = recentPosts.filter((post) => knownMetric(post.views) && knownMetric(post.likes) && knownMetric(post.retweets));
  const views = usable.map((post) => post.views as number);
  const likes = usable.map((post) => post.likes);
  const retweets = usable.map((post) => post.retweets);

  const postCount = usable.length;
  const metricCoverage = recentPosts.length ? postCount / recentPosts.length : 0;
  const avgViews = mean(views);
  const medianViews = median(views);
  const avgLikes = mean(likes);
  const avgRetweets = mean(retweets);
  const medianLikes = median(likes);
  const medianRetweets = median(retweets);
  const madViews = median(views.map((value) => Math.abs(value - medianViews)));
  const stdViews = std(views);

  const coefficientOfVariation =
    postCount === 0 ? 0 : stdViews / Math.max(avgViews, 1);

  const maxViews = postCount === 0 ? 0 : Math.max(...views);
  const spikeRatio =
    postCount === 0 ? 0 : maxViews / Math.max(medianViews, 1);

  const viewsPerFollower = avgViews / Math.max(followers, 1);
  const engagementPerFollower = complete.length && followers > 0 ? total(complete) / complete.length / followers : 0;
  const likeRate = avgLikes / Math.max(avgViews, 1);
  const retweetRate = avgRetweets / Math.max(avgViews, 1);

  const ageYears = accountAgeYears(input.createdAt, nowMs);

  const s1 = computeS1(input, ageYears);
  const s2 = computeS2(medianViews, followers, postCount);
  const s3 = computeS3(medianLikes, medianRetweets, medianViews, postCount);
  const s4 = computeS4(medianViews, madViews, postCount);
  const s5 = computeS5(medianLikes, followers, postCount);

  const blockers: AQSBlocker[] = [];
  if (!knownMetric(input.followers) || followers === 0) blockers.push("invalid_followers");
  if (!followingKnown) blockers.push("invalid_following");
  if (postCount < 8) blockers.push("too_few_posts");
  if (metricCoverage < 0.5) blockers.push("low_coverage");

  const aqs = blockers.length ? null : clamp(
    0.15 * s1 +
      0.20 * s2 +
      0.25 * s3 +
      0.10 * s4 +
      0.30 * s5,
    0,
    100,
  );

  // Restore the audience-size proxy requested by the product owner.
  // AQS is a quality index, not a calibrated fraction of human followers.
  // The range is a scenario band, not a statistical confidence interval.
  const pointEstimate = aqs === null ? null : followers * (aqs / 100);
  const sampleFactor = Math.min(1, postCount / 20) * metricCoverage;
  const spread = aqs === null ? null :
    followers * (1 - sampleFactor) * 0.25 + followers * (1 - aqs / 100) * 0.15;
  const organicFollowersEstimate = pointEstimate === null ? null : Math.round(pointEstimate);
  const organicRange = pointEstimate === null || spread === null ? null : {
    low: Math.max(0, Math.floor(pointEstimate - spread)),
    high: Math.min(followers, Math.ceil(pointEstimate + spread)),
  };

  const flags: string[] = [];

  if (!followingKnown) flags.push("missing following count");
  if (postCount < 8 || metricCoverage < 0.5) flags.push("insufficient usable sample");
  if (aqs !== null && s5 < 30) flags.push("low engagement per follower");
  if (aqs !== null && s2 < 30) flags.push("views far below follower count");
  if (followingKnown && !blockers.includes("invalid_followers") && following > followers * 0.5) flags.push("follow-for-follow pattern");
  if (ageYears != null && ageYears < 1) flags.push("very young account");
  if (postCount > 0 && spikeRatio > 5) flags.push("viral spike distortion");
  if (postCount > 0 && coefficientOfVariation > 1.2) flags.push("unstable reach");
  if (aqs !== null && avgViews > 0 && likeRate < 0.005) flags.push("suspicious like ratio");

  return {
    version: "aqs-v3-organic-estimate",
    aqs,
    organicFollowersEstimate,
    organicRange,
    organicEstimateMethod: "quality_weighted_followers_heuristic_v1",
    organicEstimateInterpretation: "scenario_not_measured_real_followers_or_confidence_interval",
    followerLevelEvidence: "not_sampled",
    confidence: aqs === null ? "Low" : computeConfidence(postCount, metricCoverage),
    confidenceInterpretation: "sample_quality_not_calibrated_probability",
    blockers,
    excludedPostCount: recentPosts.length - postCount,
    sampleSize: recentPosts.length,
    usablePostCount: postCount,
    metricCoverage,
    signals: { s1, s2, s3, s4, s5 },
    metrics: {
      viewsSampleCount, viewsCoverage, engagementPerView,
      avgViews,
      medianViews,
      medianLikes, medianRetweets, madViews, accountAgeYears: ageYears,
      avgLikes,
      viewsPerFollower,
      engagementPerFollower,
      likeRate,
      retweetRate,
      coefficientOfVariation,
      spikeRatio,
    },
    flags,
  };
}
