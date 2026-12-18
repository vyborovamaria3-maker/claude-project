import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rateLimit";
import { computeAQS } from "@/lib/trade/audience-quality-score";
import {
  normalizeTwitterHandle,
  scrapeTwitterUserTimeline,
} from "@/lib/trade/twitter-scraper";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function json(payload: Record<string, unknown>, status = 200) {
  return NextResponse.json(payload, {
    status,
    headers: { "cache-control": "private, no-store, max-age=0" },
  });
}

export async function GET(request: NextRequest) {
  const handle = normalizeTwitterHandle(
    request.nextUrl.searchParams.get("handle"),
  );
  if (!handle) return json({ error: "invalid X handle" }, 400);

  const rateLimit = checkRateLimit(
    `kol-audience-quality:${getClientIp(request)}`,
    10,
    60,
  );
  if (!rateLimit.success) {
    return NextResponse.json(
      { error: "Too many audience-quality requests", retryAfter: rateLimit.retryAfter },
      {
        status: 429,
        headers: {
          "cache-control": "private, no-store, max-age=0",
          "Retry-After": String(rateLimit.retryAfter || 60),
        },
      },
    );
  }

  try {
    const timeline = await scrapeTwitterUserTimeline(handle, { limit: 20 });
    const posts = timeline.tweets
      .filter(
        (tweet) =>
          normalizeTwitterHandle(tweet.authorHandle)?.toLowerCase() ===
          handle.toLowerCase(),
      )
      .slice(0, 20);

    if (!posts.length) {
      return json({ status: "no_posts", handle, error: "No public posts were returned" }, 404);
    }

    const profilePost =
      posts.find((tweet) => tweet.authorFollowers != null) || posts[0];

    if (
      profilePost.authorFollowers == null ||
      !Number.isFinite(profilePost.authorFollowers)
    ) {
      return json({
        status: "insufficient_profile_data",
        handle,
        sample: {
          posts: posts.length,
          viewsKnown: posts.filter((tweet) => tweet.viewsKnown).length,
          historyMode: timeline.historyMode,
        },
        message: "X did not provide a reliable follower count; no organic-audience estimate was produced.",
      });
    }

    const createdDate =
      profilePost.authorCreatedAt != null &&
      Number.isFinite(profilePost.authorCreatedAt)
        ? new Date(profilePost.authorCreatedAt)
        : null;
    const createdAt =
      createdDate && Number.isFinite(createdDate.getTime())
        ? createdDate.toISOString()
        : null;

    const audience = computeAQS({
      followers: profilePost.authorFollowers,
      following: profilePost.authorFollowing,
      postsCount: profilePost.authorPostsCount,
      createdAt,
      verified: Boolean(profilePost.isVerified),
      blueVerified: Boolean(profilePost.authorIsBlueVerified),
      listedCount: profilePost.authorListedCount,
      favouritesCount: profilePost.authorFavouritesCount,
      mediaCount: profilePost.authorMediaCount,
      recentPosts: posts.map((tweet) => ({
        views: tweet.viewsKnown ? tweet.views : null,
        likes: tweet.likes,
        retweets: tweet.retweets,
        replies: tweet.replies,
        quotes: tweet.quotes,
        bookmarks: tweet.bookmarks,
      })),
    });

    return json({
      status: "ok",
      handle,
      profile: {
        followers: profilePost.authorFollowers,
        following: profilePost.authorFollowing,
        postsCount: profilePost.authorPostsCount,
        createdAt,
        verified: Boolean(profilePost.isVerified),
        blueVerified: Boolean(profilePost.authorIsBlueVerified),
      },
      audience,
      sample: {
        posts: posts.length,
        viewsKnown: audience.metrics.viewsSampleCount,
        viewsCoverage: audience.metrics.viewsCoverage,
        profileMetadataCoverage: audience.metrics.profileMetadataCoverage,
        historyMode: timeline.historyMode,
      },
      methodology: {
        estimate: "heuristic_range_not_verified_follower_identity",
        signals: "profile health, observed reach, engagement, consistency and engagement per follower",
        missingViews: "unknown observations are excluded from reach averages, not counted as zero views",
        missingProfileMetrics: "unknown profile counters use a neutral score and reduce metadata coverage; they are not treated as zero",
        limitation: "This does not inspect individual followers and cannot prove that any follower is real or fake.",
      },
    });
  } catch {
    return json({
      status: "unavailable",
      handle,
      error: "X profile timeline could not be loaded",
    }, 502);
  }
}
