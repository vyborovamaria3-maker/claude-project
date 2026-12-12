// Archive edges have no observation timestamp. Never use this as an as-of feature.
export const originQuery = `
  WITH sample AS (
    SELECT p.id,p.posted_at FROM archive_token_links l
    JOIN archive_posts p ON p.id=l.post_id
    WHERE l.mint=$1 AND p.posted_at<=now()
    ORDER BY p.posted_at DESC,p.id DESC LIMIT 1001
  )
  SELECT s.id,ARRAY(
    SELECT DISTINCT e.target_id FROM archive_edges e
    WHERE e.post_id=s.id AND e.kind IN ('retweeted','reposted') LIMIT 2
  ) AS targets
  FROM sample s ORDER BY s.posted_at DESC,s.id DESC`;

export type OriginRow = { id: string; targets: string[] };

export function summarizeOrigins(rows: OriginRow[]) {
  const sample = rows.slice(0, 1000);
  const groups = new Map<string, number>();
  let ambiguous = 0;
  let reposts = 0;
  const valid = /^[1-9][0-9]{0,24}$/;
  for (const { id, targets } of sample) {
    if (!targets.length) continue;
    const target = targets[0];
    if (targets.length !== 1 || !target || !valid.test(target) || !valid.test(id) || id === target) {
      ambiguous++;
      continue;
    }
    reposts++;
    groups.set(target, (groups.get(target) ?? 0) + 1);
  }
  return {
    scope: "current_archive_direct_repost_targets",
    sampledPosts: sample.length,
    truncated: rows.length > sample.length,
    explicitReposts: reposts,
    distinctTargets: groups.size,
    repeatedReposts: reposts - groups.size,
    unknownOriginPosts: sample.length - reposts,
    invalidOrAmbiguousReferences: ambiguous,
    largestRepostGroup: reposts ? Math.max(...groups.values()) : null,
    independentConfirmations: null,
  };
}
