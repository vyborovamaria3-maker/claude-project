import { describe, expect, it } from "vitest";
import { computeAQS, type ProfileInput } from "./audience-quality-score";

function post(views: number, likes: number, retweets: number) {
  return { views, likes, retweets, replies: 0, quotes: 0, bookmarks: 0 };
}

describe("computeAQS", () => {
  it("scores a healthy established account highly", () => {
    const input: ProfileInput = {
      followers: 84_200,
      following: 1_200,
      postsCount: 8_400,
      createdAt: "2015-03-12",
      verified: false,
      blueVerified: true,
      listedCount: 340,
      favouritesCount: 22_000,
      mediaCount: 1_800,
      recentPosts: Array.from({ length: 20 }, (_, i) =>
        post(40_000 + i * 400, 1_500 + i * 20, 120 + i * 3),
      ),
    };

    const result = computeAQS(input, Date.parse("2026-09-21T12:00:00Z"));

    expect(result.aqs).toBeGreaterThan(75);
    expect(result.confidence).toBe("High");
    expect(result.organicRange!.low).toBeGreaterThan(0);
    expect(result.organicRange!.high).toBeLessThanOrEqual(input.followers);
    expect(result.flags).not.toContain("views far below follower count");
  });

  it("penalizes inflated followers with weak reach and engagement", () => {
    const input: ProfileInput = {
      followers: 200_000,
      following: 500,
      postsCount: 12_000,
      createdAt: "2018-01-01",
      verified: false,
      blueVerified: false,
      listedCount: 50,
      favouritesCount: 10_000,
      mediaCount: 900,
      recentPosts: Array.from({ length: 20 }, (_, i) =>
        post(1_200 + i * 10, 5 + (i % 3), 1),
      ),
    };

    const result = computeAQS(input, Date.parse("2026-09-21T12:00:00Z"));

    expect(result.aqs).toBeLessThan(35);
    expect(result.signals.s2).toBeLessThan(30);
    expect(result.signals.s5).toBeLessThan(30);
    expect(result.flags).toContain("low engagement per follower");
    expect(result.flags).toContain("views far below follower count");
    expect(result.flags).toContain("suspicious like ratio");
  });

  it("detects follow-for-follow and young account patterns", () => {
    const input: ProfileInput = {
      followers: 5_000,
      following: 4_800,
      postsCount: 900,
      createdAt: "2026-06-01",
      verified: false,
      blueVerified: false,
      listedCount: 3,
      favouritesCount: 800,
      mediaCount: 50,
      recentPosts: Array.from({ length: 8 }, () => post(250, 2, 0)),
    };

    const result = computeAQS(input, Date.parse("2026-09-21T12:00:00Z"));

    expect(result.aqs).toBeLessThan(30);
    expect(result.confidence).toBe("Medium");
    expect(result.flags).toContain("follow-for-follow pattern");
    expect(result.flags).toContain("very young account");
  });

  it("handles zero followers and empty posts without NaN", () => {
    const input: ProfileInput = {
      followers: 0,
      following: 0,
      postsCount: 0,
      createdAt: null,
      verified: false,
      blueVerified: false,
      listedCount: 0,
      favouritesCount: 0,
      mediaCount: 0,
      recentPosts: [],
    };

    const result = computeAQS(input, Date.parse("2026-09-21T12:00:00Z"));

    expect(result.aqs).toBeNull();
    expect(result.organicFollowersEstimate).toBeNull();
    expect(result.organicRange).toBeNull();
    expect(result.confidence).toBe("Low");
    expect(Number.isFinite(result.metrics.viewsPerFollower)).toBe(true);
    expect(result.flags).not.toContain("very young account");
  });

  it("does not treat unknown createdAt as a young account", () => {
    const input: ProfileInput = {
      followers: 10_000,
      following: 500,
      postsCount: 2_000,
      createdAt: null,
      verified: false,
      blueVerified: false,
      listedCount: 20,
      favouritesCount: 2_000,
      mediaCount: 100,
      recentPosts: Array.from({ length: 8 }, () => post(2_000, 70, 10)),
    };

    const result = computeAQS(input, Date.parse("2026-09-21T12:00:00Z"));
    expect(result.flags).not.toContain("very young account");
  });

  it("does not convert missing view counts into zero-view posts", () => {
    const input: ProfileInput = {
      followers: 84_200,
      following: 1_200,
      postsCount: 8_400,
      createdAt: "2015-03-12",
      verified: false,
      blueVerified: true,
      listedCount: 340,
      favouritesCount: 22_000,
      mediaCount: 1_800,
      recentPosts: [
        ...Array.from({ length: 10 }, () => ({
          ...post(40_000, 1_500, 120),
          viewsKnown: true,
        })),
        ...Array.from({ length: 10 }, () => ({
          ...post(0, 1_500, 120),
          viewsKnown: false,
        })),
      ],
    };

    const result = computeAQS(input, Date.parse("2026-09-21T12:00:00Z"));

    expect(result.metrics.avgViews).toBe(40_000);
    expect(result.metrics.knownViewsPosts).toBe(10);
    expect(result.metrics.viewCoverage).toBe(0.5);
    expect(result.confidence).toBe("Medium");
    expect(result.flags).not.toContain("insufficient view-count coverage");
  });

  it("marks reach evidence unavailable when every post lacks view counts", () => {
    const input: ProfileInput = {
      followers: 10_000,
      following: 500,
      postsCount: 2_000,
      createdAt: "2018-01-01",
      verified: false,
      blueVerified: false,
      listedCount: 20,
      favouritesCount: 2_000,
      mediaCount: 100,
      recentPosts: Array.from({ length: 20 }, () => ({
        ...post(0, 70, 10),
        viewsKnown: false,
      })),
    };

    const result = computeAQS(input, Date.parse("2026-09-21T12:00:00Z"));

    expect(result.metrics.avgViews).toBe(0);
    expect(result.metrics.knownViewsPosts).toBe(0);
    expect(result.metrics.viewCoverage).toBe(0);
    expect(result.confidence).toBe("Low");
    expect(result.metrics.engagementPerFollower).toBeGreaterThan(0);
    expect(result.signals.s5).toBeGreaterThan(0);
    expect(result.flags).toContain("insufficient view-count coverage");
    expect(result.aqs).toBeNull();
    expect(result.organicFollowersEstimate).toBeNull();
    expect(result.organicRange).toBeNull();
  });

  it("keeps an observed zero view count as valid evidence", () => {
    const input: ProfileInput = {
      followers: 1_000,
      following: 100,
      postsCount: 100,
      createdAt: "2020-01-01",
      verified: false,
      blueVerified: false,
      listedCount: 5,
      favouritesCount: 100,
      mediaCount: 10,
      recentPosts: Array.from({ length: 8 }, () => ({
        ...post(0, 0, 0),
        viewsKnown: true,
      })),
    };

    const result = computeAQS(input, Date.parse("2026-09-21T12:00:00Z"));

    expect(result.metrics.knownViewsPosts).toBe(8);
    expect(result.metrics.viewCoverage).toBe(1);
    expect(result.confidence).toBe("Medium");
    expect(result.flags).not.toContain("insufficient view-count coverage");
  });

});


describe("AQS evidence-gated organic estimate", () => {
  const profile: ProfileInput = {
    followers: 12_000,
    following: 600,
    postsCount: 3_000,
    createdAt: "2019-04-12",
    verified: false,
    blueVerified: false,
    listedCount: 80,
    favouritesCount: 4_000,
    mediaCount: 250,
    recentPosts: Array.from({ length: 20 }, (_, i) => post(8_000 + i * 100, 320 + i * 5, 24 + i)),
  };

  it("retains the organic follower scenario estimate when evidence is sufficient", () => {
    const result = computeAQS(profile, Date.parse("2026-12-13T12:00:00Z"));
    expect(result.aqs).not.toBeNull();
    expect(result.organicFollowersEstimate).toBe(Math.round(profile.followers * result.aqs! / 100));
    expect(result.organicRange).not.toBeNull();
    expect(result.organicRange!.low).toBeLessThanOrEqual(result.organicFollowersEstimate!);
    expect(result.organicRange!.high).toBeGreaterThanOrEqual(result.organicFollowersEstimate!);
    expect(result.organicRange!.high).toBeLessThanOrEqual(profile.followers);
    expect(result.organicEstimateInterpretation).toBe("scenario_not_measured_real_followers_or_confidence_interval");
  });

  it("does not publish an organic estimate when every post has unknown views", () => {
    const result = computeAQS({
      ...profile,
      recentPosts: profile.recentPosts.map((item) => ({ ...item, viewsKnown: false })),
    });
    expect(result.aqs).toBeNull();
    expect(result.organicFollowersEstimate).toBeNull();
    expect(result.organicRange).toBeNull();
    expect(result.blockers).toContain("too_few_viewed_posts");
    expect(result.blockers).toContain("low_view_coverage");
    expect(result.metrics.engagementPerFollower).toBeGreaterThan(0);
  });

  it("keeps observed zero views distinct from missing views", () => {
    const observedZero = computeAQS({
      ...profile,
      recentPosts: profile.recentPosts.slice(0, 8).map((item) => ({ ...item, views: 0, likes: 0, retweets: 0, viewsKnown: true })),
    });
    const missing = computeAQS({
      ...profile,
      recentPosts: profile.recentPosts.slice(0, 8).map((item) => ({ ...item, views: 0, viewsKnown: false })),
    });
    expect(observedZero.metrics.knownViewsPosts).toBe(8);
    expect(observedZero.metrics.viewCoverage).toBe(1);
    expect(observedZero.aqs).not.toBeNull();
    expect(missing.metrics.knownViewsPosts).toBe(0);
    expect(missing.metrics.viewCoverage).toBe(0);
    expect(missing.aqs).toBeNull();
  });

  it("requires both enough observed posts and adequate coverage", () => {
    const lowCount = computeAQS({ ...profile, recentPosts: profile.recentPosts.slice(0, 7) });
    const lowCoverage = computeAQS({
      ...profile,
      recentPosts: profile.recentPosts.map((item, index) => ({ ...item, viewsKnown: index < 7 })),
    });
    expect(lowCount.blockers).toContain("too_few_viewed_posts");
    expect(lowCoverage.blockers).toContain("low_view_coverage");
    expect(lowCount.organicFollowersEstimate).toBeNull();
    expect(lowCoverage.organicFollowersEstimate).toBeNull();
  });

  it("does not use verification status as an authenticity bonus", () => {
    const unverified = computeAQS(profile);
    const verified = computeAQS({ ...profile, verified: true, blueVerified: true });
    expect(verified.aqs).toBe(unverified.aqs);
  });

  it("does not use follower count to inflate sample confidence", () => {
    const smallAccount = computeAQS({ ...profile, followers: 1_000 });
    const largeAccount = computeAQS({ ...profile, followers: 1_000_000 });
    expect(smallAccount.confidence).toBe("High");
    expect(largeAccount.confidence).toBe("High");
  });
});
