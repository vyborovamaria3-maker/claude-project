import { describe, expect, it } from "vitest";
import { mean, median, std, computeAQS, type ProfileInput } from "./audience-quality-score";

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
    expect(result.organicRange).not.toBeNull();
    expect(result.organicRange!.low).toBeLessThanOrEqual(result.organicFollowersEstimate!);
    expect(result.organicRange!.high).toBeGreaterThanOrEqual(result.organicFollowersEstimate!);
    expect(result.organicRange!.high).toBeLessThanOrEqual(input.followers);
    expect(result.version).toBe("aqs-v3-organic-estimate");
    expect(result.followerLevelEvidence).toBe("not_sampled");
    expect(result.usablePostCount).toBe(20);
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
});


describe("AQS evidence semantics", () => {
  const profile: ProfileInput = {followers:1000,following:100,postsCount:1000,createdAt:"2020-01-01",verified:false,blueVerified:false,listedCount:5,favouritesCount:0,mediaCount:0,recentPosts:Array.from({length:20},()=>post(500,20,5))};
  it("does not use follower count to label sample quality",()=>{
    expect(computeAQS(profile).confidence).toBe("High");
    expect(computeAQS({...profile,followers:100000}).confidence).toBe("High");
  });
  it("does not report follower estimates with missing views",()=>{
    const result=computeAQS({...profile,recentPosts:profile.recentPosts.map(p=>({...p,views:null}))});
    expect(result.aqs).toBeNull();expect(result.metricCoverage).toBe(0);expect(result.organicRange).toBeNull();expect(result.organicFollowersEstimate).toBeNull();
  });
  it("withholds estimates when following count is unknown",()=>{
    const result=computeAQS({...profile,following:null});
    const knownZero=computeAQS({...profile,following:0});
    expect(result.aqs).toBeNull();
    expect(result.organicRange).toBeNull();
    expect(result.blockers).toContain("invalid_following");
    expect(result.flags).toContain("missing following count");
    expect(result.signals.s1).toBeLessThan(knownZero.signals.s1);
  });
  it("uses robust reach and engagement proxies",()=>{
    const first=computeAQS(profile);
    const second=computeAQS({...profile,recentPosts:[...profile.recentPosts.slice(0,19),post(500000,20000,5000)]});
    expect(second.aqs).toBe(first.aqs);
  });
  it("restores an explicitly heuristic estimate and bounded scenario range",()=>{
    const result=computeAQS(profile);
    expect(result.organicFollowersEstimate).toBe(Math.round(profile.followers*result.aqs!/100));
    expect(result.organicEstimateInterpretation).toBe("scenario_not_measured_real_followers_or_confidence_interval");
    expect(result.organicRange!.low).toBeGreaterThanOrEqual(0);
    expect(result.organicRange!.high).toBeLessThanOrEqual(profile.followers);
    const weaker=computeAQS({...profile,recentPosts:Array.from({length:20},()=>post(10,0,0))});
    expect(weaker.organicFollowersEstimate!).toBeLessThan(result.organicFollowersEstimate!);
  });
  it("keeps estimates unknown for invalid follower counts",()=>{
    expect(computeAQS({...profile,followers:0}).organicFollowersEstimate).toBeNull();
    expect(computeAQS({...profile,followers:NaN}).organicRange).toBeNull();
    expect(computeAQS({...profile,followers:1000.5}).organicRange).toBeNull();
  });

  it("explains coverage and rejects fractional counts at the sample boundary", () => {
    const valid = profile.recentPosts.slice(0, 8);
    const missing = valid.map(p => ({ ...p, views: null }));
    const score = computeAQS({ ...profile, recentPosts: [...valid, ...missing] });
    expect(score.confidence).toBe("Medium");
    expect(score.blockers.length).toBe(0);
    const sparse = computeAQS({ ...profile, recentPosts: [...valid, ...missing, post(2.5, 1, 0)] });
    expect(sparse.excludedPostCount).toBe(9);
    expect(sparse.blockers).toContain("low_coverage");
    expect(sparse.organicFollowersEstimate).toBeNull();
  });

  it("distinguishes invalid profiles from small samples", () => {
    const invalid = computeAQS({ ...profile, followers: 0.5 });
    expect(invalid.blockers).toContain("invalid_followers");
    expect(invalid.aqs).toBeNull();
    expect(invalid.flags).not.toContain("follow-for-follow pattern");
    const small = computeAQS({ ...profile, recentPosts: [post(100, 0, 0)] });
    expect(small.blockers).toContain("too_few_posts");
    expect(small.flags).not.toContain("suspicious like ratio");
  });

  it("preserves known zero and pairs view denominators while retaining follower engagement",()=>{
    const result=computeAQS({...profile,recentPosts:[post(0,0,0),post(100,5,1),{...post(0,12,2),views:null}]});
    expect(result.metrics.viewsSampleCount).toBe(2);
    expect(result.metrics.viewsCoverage).toBeCloseTo(2/3);
    expect(result.metrics.engagementPerView).toBeCloseTo(0.06);
    expect(result.metrics.engagementPerFollower).toBeCloseTo(20/3000,7);
    expect(result.aqs).toBeNull();
    expect(result.organicRange).toBeNull();
    expect(computeAQS({...profile,verified:true,blueVerified:true}).aqs).toBe(computeAQS(profile).aqs);
  });

  it("keeps extreme summaries finite",()=>{
    expect(mean([1e308,1e308])).toBe(1e308);
    expect(median([1e308,1e308])).toBe(1e308);
    expect(std([0,1e308])).toBe(5e307);
  });
});
