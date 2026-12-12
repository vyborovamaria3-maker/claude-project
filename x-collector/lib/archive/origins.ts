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

function directTarget({ id, targets }: OriginRow) {
  const valid = /^[1-9][0-9]{0,24}$/;
  const target = targets[0];
  return targets.length === 1 && target && valid.test(target) && valid.test(id) && id !== target
    ? target : null;
}

export function summarizeOrigins(rows: OriginRow[]) {
  const sample = rows.slice(0, 1000);
  const groups = new Map<string, number>();
  let ambiguous = 0;
  let reposts = 0;
  for (const { id, targets } of sample) {
    if (!targets.length) continue;
    const target = directTarget({ id, targets });
    if (!target) {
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

/** Direct citations within the two samples. A link can be criticism or context. */
export function compareTelegram(rows: OriginRow[], mint: string, report: unknown) {
  const data = (report as {telegramCitations?: Record<string,unknown>} | null)?.telegramCitations;
  if (!data || data.version !== "tg-x-citations-v1" || data.mint !== mint ||
      data.windowDays !== 30 || typeof data.truncated !== "boolean" ||
      typeof data.sampledMessages !== "number" || !Number.isSafeInteger(data.sampledMessages) ||
      data.sampledMessages < 0 || data.sampledMessages > 1000 ||
      !Array.isArray(data.links) || data.links.length > data.sampledMessages) {
    throw new TypeError("Expected Telegram citations for this exact mint");
  }
  const sample = rows.slice(0, 1000);
  const direct = new Map(sample.map(row => [row.id, row]));
  const targets = new Set(sample.map(directTarget).filter((id): id is string => id !== null));
  const families = new Set<string>();
  let linkedMessages = 0, targetOnlyMessages = 0, familyMentions = 0;
  for (const ids of data.links) {
    if (!Array.isArray(ids) || !ids.length) throw new TypeError("Invalid citation list");
    const seen = new Set<string>();
    let exact = false;
    for (const id of ids) {
      if (typeof id !== "string" || !/^[1-9][0-9]{0,24}$/.test(id))
        throw new TypeError("Invalid X status ID");
      const post = direct.get(id);
      if (post) {
        exact = true;
        seen.add(directTarget(post) ?? id);
      } else if (targets.has(id)) seen.add(id);
    }
    if (seen.size) {
      linkedMessages++;
      if (!exact) targetOnlyMessages++;
      familyMentions += seen.size;
      for (const key of seen) families.add(key);
    }
  }
  return {
    scope: "visible_status_links_to_sampled_posts_or_direct_repost_targets",
    telegramWindowDays: 30, telegramSample: data.sampledMessages,
    telegramTruncated: data.truncated, xTruncated: rows.length > 1000,
    citingMessages: data.links.length, linkedMessages, targetOnlyMessages,
    unmatchedCitingMessages: data.links.length - linkedMessages,
    distinctLinkedFamilies: families.size,
    repeatFamilyMentions: familyMentions - families.size,
    independentConfirmations: null,
  };
}
