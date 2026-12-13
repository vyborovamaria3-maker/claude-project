/**
 * Audience Quality Score (AQS)
 *
 * This is an engagement-quality proxy based on public profile and recent-post
 * metrics. It does not inspect individual followers and cannot verify that
 * any follower is a real person.
 */

export interface RecentPostInput {
  views: number;
  likes: number;
  retweets: number;
  replies: number;
  quotes: number;
  bookmarks: number;
  /** False means the provider did not expose views. An observed zero is valid. */
  viewsKnown?: boolean;
}

export interface ProfileInput {
  followers: number;
  following: number;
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
export type AQSBlocker = "invalid_followers" | "too_few_viewed_posts" | "low_view_coverage";

export interface AQSResult {
  version: "aqs-v5-evidence-gated-organic-proxy";
  aqs: number | null;
  organicFollowersEstimate: number | null;
  organicRange: { low: number; high: number } | null;
  organicEstimateMethod: "quality_weighted_followers_heuristic_v2";
  organicEstimateInterpretation: "scenario_not_measured_real_followers_or_confidence_interval";
  followerLevelEvidence: "not_sampled";
  confidence: AQSConfidence;
  confidenceInterpretation: "sample_quality_not_calibrated_probability";
  blockers: AQSBlocker[];
  sampleSize: number;
  usablePostCount: number;
  excludedPostCount: number;
  metricCoverage: number;
  signals: { s1: number; s2: number; s3: number; s4: number; s5: number };
  metrics: {
    avgViews: number;
    medianViews: number;
    avgLikes: number;
    medianLikes: number;
    medianRetweets: number;
    madViews: number;
    accountAgeYears: number | null;
    viewsPerFollower: number;
    engagementPerFollower: number;
    likeRate: number;
    retweetRate: number;
    coefficientOfVariation: number;
    spikeRatio: number;
    knownViewsPosts: number;
    viewCoverage: number;
    engagementPerView: number | null;
  };
  flags: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function nonNegative(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

export function mean(values: number[]): number {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + nonNegative(value), 0) / values.length;
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = values.map(nonNegative).sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function std(values: number[]): number {
  if (values.length <= 1) return 0;
  const avg = mean(values);
  return Math.sqrt(mean(values.map((value) => (nonNegative(value) - avg) ** 2)));
}

function accountAgeYears(createdAt: string | null, nowMs: number): number | null {
  if (!createdAt) return null;
  const createdMs = Date.parse(createdAt);
  if (!Number.isFinite(createdMs) || createdMs > nowMs) return null;
  return Math.max(0, nowMs - createdMs) / DAY_MS / 365;
}

function knownCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Profile context signal. Verification is deliberately excluded as authenticity evidence. */
function computeS1(input: ProfileInput, ageYears: number | null): number {
  const followers = nonNegative(input.followers);
  const following = nonNegative(input.following);
  const ratio = followers / Math.max(following, 1);
  const scoreRatio = clamp(ratio / 10, 0, 1) * 100;
  const scoreAge = ageYears == null ? 0 : clamp(ageYears / 5, 0, 1) * 100;
  const scorePosts = clamp(nonNegative(input.postsCount) / 5000, 0, 1) * 100;
  const scoreListed = clamp(nonNegative(input.listedCount) / 500, 0, 1) * 100;
  return clamp(0.30 * scoreRatio + 0.25 * scoreAge + 0.15 * scorePosts + 0.30 * scoreListed, 0, 100);
}

function computeS2(medianViews: number, followers: number): number {
  return clamp((medianViews / Math.max(followers, 1)) / 0.5, 0, 1) * 100;
}

function computeS3(medianLikes: number, medianRetweets: number, medianViews: number): number {
  const likeRate = medianLikes / Math.max(medianViews, 1);
  const retweetRate = medianRetweets / Math.max(medianViews, 1);
  return 0.6 * clamp(likeRate / 0.05, 0, 1) * 100 +
    0.4 * clamp(retweetRate / 0.01, 0, 1) * 100;
}

function computeS4(medianViews: number, madViews: number): number {
  if (medianViews <= 0) return 0;
  return clamp(1 - madViews / medianViews, 0, 1) * 100;
}

function computeS5(avgEngagement: number, followers: number): number {
  return clamp((avgEngagement / Math.max(followers, 1)) / 0.02, 0, 1) * 100;
}

function computeConfidence(knownViewsPosts: number, coverage: number): AQSConfidence {
  if (knownViewsPosts >= 20 && coverage >= 0.8) return "High";
  if (knownViewsPosts >= 8 && coverage >= 0.5) return "Medium";
  return "Low";
}

export function computeAQS(input: ProfileInput, nowMs: number = Date.now()): AQSResult {
  const followersValid = knownCount(input.followers) && input.followers > 0;
  const followers = nonNegative(input.followers);
  const following = nonNegative(input.following);
  const recentPosts = Array.isArray(input.recentPosts) ? input.recentPosts : [];

  // Unknown views are excluded from reach and view-normalized rates. They are
  // not silently converted into observed zero-view posts.
  const knownViewPosts = recentPosts.filter((post) =>
    post.viewsKnown !== false && knownCount(post.views) &&
    knownCount(post.likes) && knownCount(post.retweets),
  );
  const views = knownViewPosts.map((post) => post.views);
  const likes = knownViewPosts.map((post) => post.likes);
  const retweets = knownViewPosts.map((post) => post.retweets);
  const allEngagement = recentPosts.map((post) =>
    nonNegative(post.likes) + nonNegative(post.retweets) + nonNegative(post.replies) +
    nonNegative(post.quotes) + nonNegative(post.bookmarks),
  );

  const sampleSize = recentPosts.length;
  const knownViewsPosts = knownViewPosts.length;
  const viewCoverage = sampleSize ? knownViewsPosts / sampleSize : 0;
  const avgViews = mean(views);
  const medianViews = median(views);
  const avgLikes = mean(likes);
  const medianLikes = median(likes);
  const medianRetweets = median(retweets);
  const avgEngagement = mean(allEngagement);
  const madViews = median(views.map((value) => Math.abs(value - medianViews)));
  const coefficientOfVariation = knownViewsPosts ? std(views) / Math.max(avgViews, 1) : 0;
  const spikeRatio = knownViewsPosts ? Math.max(...views) / Math.max(medianViews, 1) : 0;

  const viewsPerFollower = avgViews / Math.max(followers, 1);
  const engagementPerFollower = avgEngagement / Math.max(followers, 1);
  const engagementPerView = knownViewsPosts
    ? mean(knownViewPosts.map((post) =>
        nonNegative(post.likes) + nonNegative(post.retweets) + nonNegative(post.replies) +
        nonNegative(post.quotes) + nonNegative(post.bookmarks),
      )) / Math.max(avgViews, 1)
    : null;
  const likeRate = knownViewsPosts ? avgLikes / Math.max(avgViews, 1) : 0;
  const retweetRate = knownViewsPosts ? mean(retweets) / Math.max(avgViews, 1) : 0;
  const ageYears = accountAgeYears(input.createdAt, nowMs);

  const s1 = computeS1(input, ageYears);
  const s2 = computeS2(medianViews, followers);
  const s3 = computeS3(medianLikes, medianRetweets, medianViews);
  const s4 = computeS4(medianViews, madViews);
  const s5 = computeS5(avgEngagement, followers);

  const blockers: AQSBlocker[] = [];
  if (!followersValid) blockers.push("invalid_followers");
  if (knownViewsPosts < 8) blockers.push("too_few_viewed_posts");
  if (viewCoverage < 0.5) blockers.push("low_view_coverage");

  const aqs = blockers.length ? null : clamp(
    0.15 * s1 + 0.20 * s2 + 0.25 * s3 + 0.10 * s4 + 0.30 * s5,
    0,
    100,
  );

  // Retain the organic-audience estimate, but only publish it when minimum
  // evidence gates pass. It is a scenario estimate, never a measured count.
  const pointEstimate = aqs == null ? null : followers * (aqs / 100);
  const sampleFactor = aqs == null ? 0 : clamp(knownViewsPosts / 20, 0, 1) * viewCoverage;
  const spread = aqs == null || pointEstimate == null
    ? null
    : followers * (1 - sampleFactor) * 0.25 + followers * (1 - aqs / 100) * 0.15;
  const organicFollowersEstimate = pointEstimate == null ? null : Math.round(pointEstimate);
  const organicRange = pointEstimate == null || spread == null ? null : {
    low: Math.max(0, Math.floor(pointEstimate - spread)),
    high: Math.min(followers, Math.ceil(pointEstimate + spread)),
  };

  const flags: string[] = [];
  if (knownViewsPosts < 8) flags.push("insufficient viewed-post sample");
  if (viewCoverage < 0.5) flags.push("insufficient view-count coverage");
  if (aqs !== null && s5 < 30) flags.push("low engagement per follower");
  if (aqs !== null && s2 < 30) flags.push("views far below follower count");
  if (followersValid && following > followers * 0.5) flags.push("follow-for-follow pattern");
  if (ageYears != null && ageYears < 1) flags.push("very young account");
  if (knownViewsPosts > 0 && spikeRatio > 5) flags.push("viral spike distortion");
  if (knownViewsPosts > 0 && coefficientOfVariation > 1.2) flags.push("unstable reach");
  if (aqs !== null && avgViews > 0 && likeRate < 0.005) flags.push("suspicious like ratio");

  return {
    version: "aqs-v5-evidence-gated-organic-proxy",
    aqs,
    organicFollowersEstimate,
    organicRange,
    organicEstimateMethod: "quality_weighted_followers_heuristic_v2",
    organicEstimateInterpretation: "scenario_not_measured_real_followers_or_confidence_interval",
    followerLevelEvidence: "not_sampled",
    confidence: aqs === null ? "Low" : computeConfidence(knownViewsPosts, viewCoverage),
    confidenceInterpretation: "sample_quality_not_calibrated_probability",
    blockers,
    sampleSize,
    usablePostCount: knownViewsPosts,
    excludedPostCount: sampleSize - knownViewsPosts,
    metricCoverage: viewCoverage,
    signals: { s1, s2, s3, s4, s5 },
    metrics: {
      avgViews,
      medianViews,
      avgLikes,
      medianLikes,
      medianRetweets,
      madViews,
      accountAgeYears: ageYears,
      viewsPerFollower,
      engagementPerFollower,
      likeRate,
      retweetRate,
      coefficientOfVariation,
      spikeRatio,
      knownViewsPosts,
      viewCoverage,
      engagementPerView,
    },
    flags,
  };
}
