// Pure bounded archival evidence adapter; never marks a stored sample live.
export const MAX_ARCHIVE_ROWS = 20;
export const X_ARCHIVE_SQL = `
SELECT t.tweet_id, t.handle, t.posted_at, t.first_seen_at, t.views, t.likes,
       t.retweets, t.replies, l.linked_at, l.match_method, l.match_level, l.confidence
FROM public.tweet_token_links AS l
JOIN public.twitter_tweets AS t ON t.tweet_id = l.tweet_id
WHERE l.mint = $1 AND t.tweet_id ~ '^[0-9]{1,24}$'
ORDER BY t.posted_at DESC NULLS LAST, t.tweet_id DESC
LIMIT $2
`;
function boundedString(value, max) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}
function integerMetric(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function epochMs(value) {
  const n = integerMetric(value);
  if (n === null) return null;
  // Source stores ms; legacy seconds are normalized explicitly, never use now as a substitute.
  const ms = n < 100_000_000_000 ? n * 1000 : n;
  return ms >= 1_000_000_000_000 && ms <= 4_102_444_800_000 ? ms : null;
}
function confidence(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
}
/** @param {{query:(text:string,values:unknown[])=>Promise<{rows:Record<string,unknown>[]}>}} db */
export async function readXArchive(db, mint, requestedLimit = MAX_ARCHIVE_ROWS) {
  if (typeof mint !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) {
    throw new TypeError("invalid_mint");
  }
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > MAX_ARCHIVE_ROWS) {
    throw new TypeError("invalid_limit");
  }
  const result = await db.query(X_ARCHIVE_SQL, [mint, requestedLimit + 1]);
  if (!Array.isArray(result.rows) || result.rows.length > requestedLimit + 1) throw new Error("invalid_archive_response");
  const records = result.rows.slice(0, requestedLimit).map(row => {
    const id = typeof row.tweet_id === "string" ? row.tweet_id : null;
    if (!id || !/^[0-9]{1,24}$/.test(id)) throw new Error("invalid_archive_row");
    const handle = boundedString(row.handle, 32);
    return {
      id,
      publicUrl: "https://x.com/i/web/status/" + id,
      handle: handle && /^[A-Za-z0-9_]{1,15}$/.test(handle) ? handle : null,
      postedAt: epochMs(row.posted_at),
      firstSeenAt: epochMs(row.first_seen_at),
      linkedAt: epochMs(row.linked_at),
      views: integerMetric(row.views),
      likes: integerMetric(row.likes),
      reposts: integerMetric(row.retweets),
      replies: integerMetric(row.replies),
      matchMethod: boundedString(row.match_method, 64),
      matchLevel: boundedString(row.match_level, 64),
      confidence: confidence(row.confidence)
    };
  });
  const observed = records.flatMap(row => row.firstSeenAt === null ? [] : [row.firstSeenAt]);
  return {
    version: 1,
    mint,
    provenance: "local_x_collector_archive",
    live: false,
    complete: false,
    riskClassificationAvailable: false,
    fetchedAt: Date.now(),
    newestObservedAt: observed.length ? Math.max(...observed) : null,
    sampleCount: records.length,
    uniqueHandlesInSample: new Set(records.flatMap(row => row.handle === null ? [] : [row.handle])).size,
    truncated: result.rows.length > requestedLimit,
    records
  };
}
