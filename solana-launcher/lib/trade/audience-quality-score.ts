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
  postsCount: number | null;
  createdAt: string | null;
  verified: boolean;
  blueVerified: boolean;
  listedCount: number | null;
  favouritesCount: number | null;
  mediaCount: number | null;
  recentPosts: RecentPostInput[];
}

export type AQSConfidence = "Low" | "Medium" | "High";

export interface AQSResult {
  aqs: number;
  organicRange: { low: number; high: number };
  confidence: AQSConfidence;
  signals: { s1: number; s2: number; s3: number; s4: number; s5: number };
  metrics: {
    avgViews: number;
    medianViews: number;
    avgLikes: number;
    viewsPerFollower: number;
    engagementPerFollower: number;
    likeRate: number;
    retweetRate: number;
    coefficientOfVariation: number;
    spikeRatio: number;
    viewsSampleCount: number;
    viewsCoverage: number;
    profileMetadataCoverage: number;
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
function computeS1(
  input: ProfileInput,
  ageYears: number | null,
): { score: number; metadataCoverage: number } {
  const followers = nonNegative(input.followers);
  const knownFollowing =
    input.following != null && Number.isFinite(input.following)
      ? nonNegative(input.following)
      : null;
  const knownPosts =
    input.postsCount != null && Number.isFinite(input.postsCount)
      ? nonNegative(input.postsCount)
      : null;
  const knownListed =
    input.listedCount != null && Number.isFinite(input.listedCount)
      ? nonNegative(input.listedCount)
      : null;

  // Unknown profile counters use a neutral midpoint rather than being treated
  // as zero (a false penalty) or as a zero following count (a false bonus).
  const scoreRatio =
    knownFollowing == null
      ? 50
      : clamp(followers / Math.max(knownFollowing, 1) / 10, 0, 1) * 100;
  const scoreAge =
    ageYears == null ? 50 : clamp(ageYears / 5, 0, 1) * 100;
  const scorePosts =
    knownPosts == null ? 50 : clamp(knownPosts / 5000, 0, 1) * 100;
  const scoreListed =
    knownListed == null ? 50 : clamp(knownListed / 500, 0, 1) * 100;

  const knownWeight =
    (knownFollowing == null ? 0 : 0.30) +
    (ageYears == null ? 0 : 0.25) +
    (knownPosts == null ? 0 : 0.15) +
    (knownListed == null ? 0 : 0.20);
  const metadataCoverage = clamp(knownWeight / 0.90, 0, 1);

  // X Blue is a paid subscription badge, not proof of identity or audience authenticity.
  const bonusVerified = input.verified ? 10 : 0;

  return {
    score: clamp(
      0.30 * scoreRatio +
        0.25 * scoreAge +
        0.15 * scorePosts +
        0.20 * scoreListed +
        bonusVerified,
      0,
      100,
    ),
    metadataCoverage,
  };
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
function computeS4(cv: number, spikeRatio: number, postCount: number): number {
  if (postCount === 0) return 0;
  const scoreCv = clamp(1 - cv / 1.5, 0, 1) * 100;
  const scoreSpike = clamp(1 - (spikeRatio - 1) / 9, 0, 1) * 100;
  return 0.6 * scoreCv + 0.4 * scoreSpike;
}

/** Engagement-per-follower signal S5. */
function computeS5(avgLikes: number, followers: number, postCount: number): number {
  if (postCount === 0) return 0;
  const epf = avgLikes / Math.max(followers, 1);
  return clamp(epf / 0.02, 0, 1) * 100;
}

/**
 * Confidence requires a sufficiently large post sample, adequate view coverage
 * and enough known profile metadata. Missing counters must not imply certainty.
 */
function computeConfidence(
  postCount: number,
  followers: number,
  viewsCoverage: number,
  profileMetadataCoverage: number,
): AQSConfidence {
  if (
    postCount >= 20 &&
    followers >= 10_000 &&
    viewsCoverage >= 0.8 &&
    profileMetadataCoverage >= 0.75
  ) {
    return "High";
  }
  if (
    postCount >= 8 &&
    followers >= 1_000 &&
    viewsCoverage >= 0.5 &&
    profileMetadataCoverage >= 0.5
  ) {
    return "Medium";
  }
  return "Low";
}

/** Compute AQS from supplied profile + recent-post metrics. */
export function computeAQS(
  input: ProfileInput,
  nowMs: number = Date.now(),
): AQSResult {
  const followers = nonNegative(input.followers);
  const following =
    input.following != null && Number.isFinite(input.following)
      ? nonNegative(input.following)
      : null;
  const recentPosts = Array.isArray(input.recentPosts) ? input.recentPosts : [];

  // Missing view counts are unknown observations, not zero-view posts.
  const viewPosts = recentPosts.filter((post) => post.views != null && Number.isFinite(post.views));
  const views = viewPosts.map((post) => nonNegative(post.views as number));
  const likes = recentPosts.map((post) => nonNegative(post.likes));
  const viewLikes = viewPosts.map((post) => nonNegative(post.likes));
  const viewRetweets = viewPosts.map((post) => nonNegative(post.retweets));

  const postCount = viewPosts.length;
  const avgViews = mean(views);
  const medianViews = median(views);
  const avgLikes = mean(likes);
  const avgViewLikes = mean(viewLikes);
  const avgRetweets = mean(viewRetweets);
  const stdViews = std(views);

  const coefficientOfVariation =
    postCount === 0 ? 0 : stdViews / Math.max(avgViews, 1);

  const maxViews = postCount === 0 ? 0 : Math.max(...views);
  const spikeRatio =
    postCount === 0 ? 0 : maxViews / Math.max(medianViews, 1);

  const viewsPerFollower = avgViews / Math.max(followers, 1);
  const engagementPerFollower = avgLikes / Math.max(followers, 1);
  const likeRate = avgViewLikes / Math.max(avgViews, 1);
  const retweetRate = avgRetweets / Math.max(avgViews, 1);

  const ageYears = accountAgeYears(input.createdAt, nowMs);

  const s1Result = computeS1(input, ageYears);
  const s1 = s1Result.score;
  const profileMetadataCoverage = s1Result.metadataCoverage;
  const s2 = computeS2(avgViews, followers, postCount);
  const s3 = computeS3(avgViewLikes, avgRetweets, avgViews, postCount);
  const s4 = computeS4(coefficientOfVariation, spikeRatio, postCount);
  const s5 = computeS5(avgLikes, followers, recentPosts.length);

  // A profile with neither followers nor posts has no audience to score.
  const aqs = followers === 0 && recentPosts.length === 0 ? 0 : clamp(
    0.15 * s1 +
      0.20 * s2 +
      0.25 * s3 +
      0.10 * s4 +
      0.30 * s5,
    0,
    100,
  );

  const viewsCoverage = recentPosts.length === 0 ? 0 : postCount / recentPosts.length;
  const confidenceFactor = clamp(postCount / 20, 0, 1);
  const pointEstimate = followers * (aqs / 100);
  const spread =
    followers * (1 - confidenceFactor) * 0.25 +
    followers * (1 - aqs / 100) * 0.15 +
    followers * (1 - viewsCoverage) * 0.25 +
    followers * (1 - profileMetadataCoverage) * 0.15;

  // With no observed reach data, do not present a fabricated organic-follower estimate.
  const organicLow = postCount === 0
    ? 0
    : Math.max(0, Math.round(pointEstimate - spread));
  const organicHigh = postCount === 0
    ? followers
    : Math.min(followers, Math.round(pointEstimate + spread));

  const flags: string[] = [];

  if (postCount === 0) flags.push("no verified view-count evidence");
  else if (viewsCoverage < 0.5) flags.push("low view-count coverage");
  if (s5 < 30) flags.push("low engagement per follower");
  if (s2 < 30) flags.push("views far below follower count");
  if (following != null && following > followers * 0.5) {
    flags.push("follow-for-follow pattern");
  }
  if (profileMetadataCoverage < 0.75) {
    flags.push("incomplete profile metadata");
  }
  if (ageYears != null && ageYears < 1) flags.push("very young account");
  if (postCount > 0 && spikeRatio > 5) flags.push("viral spike distortion");
  if (postCount > 0 && coefficientOfVariation > 1.2) flags.push("unstable reach");
  if (postCount > 0 && likeRate < 0.005) flags.push("suspicious like ratio");

  return {
    aqs,
    organicRange: { low: organicLow, high: organicHigh },
    confidence: computeConfidence(
      postCount,
      followers,
      viewsCoverage,
      profileMetadataCoverage,
    ),
    signals: { s1, s2, s3, s4, s5 },
    metrics: {
      avgViews,
      medianViews,
      avgLikes,
      viewsPerFollower,
      engagementPerFollower,
      likeRate,
      retweetRate,
      coefficientOfVariation,
      spikeRatio,
      viewsSampleCount: postCount,
      viewsCoverage,
      profileMetadataCoverage,
    },
    flags,
  };
}
