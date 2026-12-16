import { describe, expect, it } from "vitest";
import {
  computePostPriceImpact,
  summarizePriceImpacts,
  summarizeReactions,
  type PriceCandle,
} from "./twitter-author-impact";

describe("twitter author impact", () => {
  const start = Date.UTC(2026, 8, 21, 12, 0, 0);

  const candles: PriceCandle[] = Array.from({ length: 25 }, (_, i) => {
    const close = 100 + i;
    return {
      timestamp: start + i * 60 * 60_000,
      open: close - 0.2,
      high: close + 1,
      low: close - 1,
      close,
    };
  });

  it("computes post-to-price changes without claiming causality", () => {
    const impact = computePostPriceImpact(start, candles);
    expect(impact.h1).toBeCloseTo(1, 5);
    expect(impact.h4).toBeCloseTo(4, 5);
    expect(impact.h24).toBeCloseTo(24, 5);
    expect(impact.maxUp24h).toBeGreaterThan(20);
  });

  it("summarizes positive historical price moves", () => {
    const impacts = [
      computePostPriceImpact(start, candles),
      computePostPriceImpact(start + 60 * 60_000, candles),
    ];
    const summary = summarizePriceImpacts(impacts);
    expect(summary.horizons.h4.samples).toBe(2);
    expect(summary.horizons.h4.positiveRate).toBe(1);
    expect(summary.direction).toBe("positive");
  });

  it("calculates engagement-per-view only from posts with known views", () => {
    const summary = summarizeReactions(
      [
        {
          id: "known",
          timestamp: start,
          views: 10_000,
          viewsKnown: true,
          likes: 500,
          retweets: 100,
          replies: 50,
          quotes: 10,
          bookmarks: 20,
        },
        {
          id: "unknown",
          timestamp: start + 1,
          views: 0,
          viewsKnown: false,
          likes: 5_000,
          retweets: 1_000,
          replies: 500,
          quotes: 100,
          bookmarks: 200,
        },
      ],
      50_000,
    );

    expect(summary.sampleCount).toBe(2);
    expect(summary.knownViewsCount).toBe(1);
    expect(summary.engagementPerView).toBeCloseTo(680 / 10_000, 8);
    expect(summary.engagementPerFollower).toBeCloseTo((680 + 6_800) / 2 / 50_000, 8);
  });

  it("summarizes audience reaction metrics", () => {
    const summary = summarizeReactions(
      [
        {
          id: "1",
          timestamp: start,
          views: 10_000,
          viewsKnown: true,
          likes: 500,
          retweets: 100,
          replies: 50,
          quotes: 10,
          bookmarks: 20,
        },
        {
          id: "2",
          timestamp: start + 1,
          views: 20_000,
          viewsKnown: true,
          likes: 1_000,
          retweets: 200,
          replies: 80,
          quotes: 20,
          bookmarks: 40,
        },
      ],
      50_000,
    );

    expect(summary.avgViews).toBe(15_000);
    expect(summary.medianViews).toBe(15_000);
    expect(summary.viewsPerFollower).toBeCloseTo(0.3, 5);
    expect(summary.engagementPerView).toBeGreaterThan(0);
  });
});

describe("paired reaction evidence", () => {
  const post = { id: "a", timestamp: null, viewsKnown: true, views: 100, likes: 10,
    retweets: 0, replies: 0, quotes: 0, bookmarks: 0 };

  it("keeps engagement per follower on a per-post basis", () => {
    const one = summarizeReactions([post], 100);
    const two = summarizeReactions([post, { ...post, id: "b" }], 100);
    expect(one.engagementPerFollower).toBeCloseTo(0.1, 8);
    expect(two.engagementPerFollower).toBe(one.engagementPerFollower);
  });

  it("weights by views and excludes incomplete pairs from both totals", () => {
    const result = summarizeReactions([
      post, { ...post, id: "b", views: 900, likes: 0 },
      { ...post, id: "c", viewsKnown: false, likes: 5000 },
      { ...post, id: "d", likes: NaN },
      { ...post, id: "e", views: -1 },
    ], 100);
    expect(result.sampleCount).toBe(5);
    expect(result.knownViewsCount).toBe(3);
    expect(result.engagementSampleCount).toBe(2);
    expect(result.engagementPerView).toBe(0.01);
    expect(result.observedEngagementPerView).toBe(0.01);
  });

  it("distinguishes zero reactions from an unavailable rate", () => {
    const empty = summarizeReactions([{ ...post, views: 0 }], 0);
    expect(empty.engagementPerView).toBe(0);
    expect(empty.observedEngagementPerView).toBeNull();
    expect(summarizeReactions([{ ...post, likes: 0 }], 100).observedEngagementPerView).toBe(0);
  });
});
