import { describe, expect, it } from "vitest";
import { computeAQS, mean, median, std, type ProfileInput } from "./audience-quality-score";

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
    expect(result.organicRange.low).toBeGreaterThan(0);
    expect(result.organicRange.high).toBeLessThanOrEqual(input.followers);
    expect(result.flags).not.toContain("views far below follower count");
  });

  it("does not treat a paid X Blue badge as identity verification", () => {
    const base: ProfileInput = {
      followers: 25_000,
      following: 900,
      postsCount: 4_000,
      createdAt: "2018-01-01",
      verified: false,
      blueVerified: false,
      listedCount: 60,
      favouritesCount: 4_000,
      mediaCount: 300,
      recentPosts: Array.from({ length: 12 }, () => post(8_000, 300, 25)),
    };

    const withoutBadge = computeAQS(base, Date.parse("2026-09-21T12:00:00Z"));
    const withBlueBadge = computeAQS(
      { ...base, blueVerified: true },
      Date.parse("2026-09-21T12:00:00Z"),
    );

    expect(withBlueBadge.aqs).toBe(withoutBadge.aqs);
    expect(withBlueBadge.signals.s1).toBe(withoutBadge.signals.s1);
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

    expect(result.aqs).toBe(0);
    expect(result.organicRange).toEqual({ low: 0, high: 0 });
    expect(result.confidence).toBe("Low");
    expect(Number.isFinite(result.metrics.viewsPerFollower)).toBe(true);
    expect(result.flags).not.toContain("very young account");
  });

  it("does not treat unavailable view counts as zero-view posts", () => {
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
      recentPosts: [
        post(5_000, 250, 20),
        { ...post(0, 250, 20), views: null },
        { ...post(0, 250, 20), views: null },
      ],
    };

    const result = computeAQS(input, Date.parse("2026-09-21T12:00:00Z"));
    expect(result.metrics.avgViews).toBe(5_000);
    expect(result.metrics.viewsSampleCount).toBe(1);
    expect(result.metrics.likeRate).toBe(0.05);
    expect(result.confidence).toBe("Low");
  });

  it("returns an unbounded organic range when no view counts are available", () => {
    const input: ProfileInput = {
      followers: 12_000,
      following: 300,
      postsCount: 2_500,
      createdAt: "2017-01-01",
      verified: false,
      blueVerified: false,
      listedCount: 40,
      favouritesCount: 5_000,
      mediaCount: 250,
      recentPosts: Array.from({ length: 12 }, () => ({
        ...post(0, 100, 10),
        views: null,
      })),
    };

    const result = computeAQS(input, Date.parse("2026-09-21T12:00:00Z"));
    expect(result.metrics.viewsSampleCount).toBe(0);
    expect(result.metrics.viewsCoverage).toBe(0);
    expect(result.organicRange).toEqual({ low: 0, high: 12_000 });
    expect(result.confidence).toBe("Low");
    expect(result.flags).toContain("no verified view-count evidence");
  });

  it("caps confidence when view coverage is incomplete", () => {
    const base: ProfileInput = {
      followers: 50_000,
      following: 800,
      postsCount: 6_000,
      createdAt: "2016-01-01",
      verified: false,
      blueVerified: false,
      listedCount: 120,
      favouritesCount: 8_000,
      mediaCount: 500,
      recentPosts: Array.from({ length: 20 }, (_, i) => ({
        ...post(20_000, 600, 40),
        views: i < 12 ? 20_000 : null,
      })),
    };

    const medium = computeAQS(base, Date.parse("2026-09-21T12:00:00Z"));
    expect(medium.confidence).toBe("Medium");
    expect(medium.metrics.viewsCoverage).toBeCloseTo(0.6, 8);

    const low = computeAQS({
      ...base,
      recentPosts: base.recentPosts.map((item, i) => ({
        ...item,
        views: i < 8 ? 20_000 : null,
      })),
    }, Date.parse("2026-09-21T12:00:00Z"));
    expect(low.confidence).toBe("Low");
    expect(low.metrics.viewsCoverage).toBeCloseTo(0.4, 8);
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

  it("does not treat missing profile counters as zero or a perfect following ratio", () => {
    const input: ProfileInput = {
      followers: 10_000,
      following: null,
      postsCount: 2_000,
      createdAt: null,
      verified: false,
      blueVerified: false,
      listedCount: null,
      favouritesCount: null,
      mediaCount: null,
      recentPosts: Array.from({ length: 20 }, () => post(5_000, 250, 20)),
    };

    const result = computeAQS(input, Date.parse("2026-09-21T12:00:00Z"));

    expect(result.metrics.profileMetadataCoverage).toBeCloseTo(0.15 / 0.9, 8);
    expect(result.confidence).toBe("Low");
    expect(result.flags).toContain("incomplete profile metadata");
    expect(result.flags).not.toContain("follow-for-follow pattern");
    expect(result.signals.s1).toBeCloseTo(43.5, 8);
  });

  it("uses a neutral profile-health value for unavailable listed counts", () => {
    const base: ProfileInput = {
      followers: 25_000,
      following: 900,
      postsCount: 4_000,
      createdAt: "2018-01-01",
      verified: false,
      blueVerified: false,
      listedCount: 250,
      favouritesCount: null,
      mediaCount: null,
      recentPosts: Array.from({ length: 20 }, () => post(8_000, 300, 25)),
    };

    const knownListed = computeAQS(base, Date.parse("2026-09-21T12:00:00Z"));
    const unknownListed = computeAQS(
      { ...base, listedCount: null },
      Date.parse("2026-09-21T12:00:00Z"),
    );

    expect(unknownListed.signals.s1).toBe(knownListed.signals.s1);
    expect(unknownListed.metrics.profileMetadataCoverage).toBeLessThan(
      knownListed.metrics.profileMetadataCoverage,
    );
    expect(unknownListed.confidence).toBe("High");
  });

});


describe("audience quality numeric stability", () => {
  it("keeps mean, median and standard deviation finite for extreme metrics", () => {
    expect(mean([1e308, 1e308])).toBe(1e308);
    expect(median([1e308, 1e308])).toBe(1e308);
    expect(std([1e308, 1e308])).toBe(0);
    expect(Number.isFinite(std([0, 1e308]))).toBe(true);
  });

  it("does not produce NaN when profile counters contain non-finite values", () => {
    const input: ProfileInput = {
      followers: Number.POSITIVE_INFINITY,
      following: Number.NaN,
      postsCount: Number.MAX_VALUE,
      createdAt: null,
      verified: false,
      blueVerified: false,
      listedCount: Number.POSITIVE_INFINITY,
      favouritesCount: 0,
      mediaCount: 0,
      recentPosts: [
        post(Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE),
        post(Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE),
      ],
    };
    const result = computeAQS(input, Date.parse("2026-09-21T12:00:00Z"));
    expect(Number.isFinite(result.aqs)).toBe(true);
    expect(Number.isFinite(result.metrics.avgViews)).toBe(true);
    expect(Number.isFinite(result.metrics.coefficientOfVariation)).toBe(true);
  });
});
