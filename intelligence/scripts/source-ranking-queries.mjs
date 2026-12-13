// Each reader uses one read-only snapshot. $1..$2 is a shared 30-day publication window.
const tgForward = `(m.forward_message_id IS NOT NULL OR m.forward_date IS NOT NULL
  OR m.forward_from_name IS NOT NULL OR EXISTS (
    SELECT 1 FROM tg_message_links l WHERE l.source_id=m.source_id AND l.message_id=m.message_id
      AND l.kind='forward' AND NOT l.orphaned))`;
const xRepost = `EXISTS (SELECT 1 FROM archive_edges e WHERE e.post_id=p.id
  AND e.kind IN ('reposted','retweeted'))`;

export const firstMentions = {
  tg: `SELECT DISTINCT ON (s.peer_id,t.mint) s.peer_id AS account,s.title AS label,t.mint,
      t.message_date AS published,t.observed_at AS received,${tgForward} AS forwarded
    FROM tg_token_mentions t
    JOIN tg_sources s ON s.id=t.source_id
    JOIN tg_messages m ON m.source_id=t.source_id AND m.message_id=t.message_id
    WHERE s.peer_id ~ '^-?[1-9][0-9]{0,19}$' AND t.chain_id='solana-mainnet'
      AND t.analysis_version=5 AND t.mention_type='mint' AND t.resolution_status='confirmed'
      AND NOT t.orphaned AND m.deleted_at IS NULL AND t.observed_at<=$2
      AND t.message_date BETWEEN $1 AND $2
    ORDER BY s.peer_id,t.mint,t.message_date,t.observed_at,t.source_id,t.message_id LIMIT $3`,
  // Link rows can outlive edits. Require the exact address in the current post as well.
  x: `SELECT DISTINCT ON (p.author_id,l.mint) p.author_id AS account,p.author_handle AS label,l.mint,
      p.posted_at AS published,p.first_received_at AS received,${xRepost} AS forwarded
    FROM archive_posts p JOIN archive_token_links l ON l.post_id=p.id
    WHERE p.author_id ~ '^[1-9][0-9]{0,24}$' AND l.method='address_literal'
      AND l.mint=ANY(regexp_split_to_array(p.text,'[^1-9A-HJ-NP-Za-km-z]+'))
      AND p.posted_at BETWEEN $1 AND $2 AND p.first_received_at<=$2
    ORDER BY p.author_id,l.mint,p.posted_at,p.first_received_at,p.id LIMIT $3`,
};

// Same provider, chain, base token and trading pair. No pre-publication entry,
// interpolation, switch to another pool or search past an observed zero.
// All offsets are fixed by this module. The final pre-post sample strictly precedes publication.
function samePool(alias,from,to,before=false){
  return `LEFT JOIN LATERAL (
    SELECT s.price_usd FROM tg_token_market_snapshots s
    WHERE s.chain_id='solana-mainnet' AND s.mint=r.mint AND s.provider='dexscreener'
      AND s.data_quality IN ('observed','partial') AND s.price_usd IS NOT NULL
      AND s.raw_payload->'baseToken'->>'address'=r.mint
      AND s.raw_payload->>'pairAddress'=b.pair
      AND s.observed_at >= r.published + interval '${from} minutes'
      AND s.observed_at ${to===0?"<":"<="} r.published + interval '${to} minutes'
      AND r.published + interval '${to} minutes' <= $3::timestamptz
    ORDER BY s.observed_at ${before?"DESC":"ASC"} LIMIT 1
  ) ${alias} ON true`;
}

export const marketPairs = `
  SELECT r.ord::int AS ord, b.price_usd AS entry, b.liquidity_usd AS liquidity, e.price_usd AS exit,
    p.price_usd AS pre_hour, m.price_usd AS just_before, f.price_usd AS after_15, h.price_usd AS after_60
  FROM unnest($1::text[], $2::timestamptz[]) WITH ORDINALITY AS r(mint,published,ord)
  LEFT JOIN LATERAL (
    SELECT s.price_usd,s.liquidity_usd,s.raw_payload->>'pairAddress' AS pair
    FROM tg_token_market_snapshots s
    WHERE s.chain_id='solana-mainnet' AND s.mint=r.mint AND s.provider='dexscreener'
      AND s.data_quality IN ('observed','partial') AND s.price_usd IS NOT NULL
      AND s.raw_payload->'baseToken'->>'address'=r.mint
      AND length(btrim(s.raw_payload->>'pairAddress'))>0
      AND s.observed_at BETWEEN r.published AND r.published+interval '5 minutes'
    ORDER BY s.observed_at,s.raw_payload->>'pairAddress' LIMIT 1
  ) b ON true
  ${samePool("p",-65,-60,true)}
  ${samePool("m",-5,0,true)}
  ${samePool("f",15,20)}
  ${samePool("h",60,65)}
  ${samePool("e",1440,1500)}`;

export const audienceSamples = {
  tg: `SELECT a.account, p.views,p.forwards,p.replies,p.collected_at
    FROM unnest($1::text[]) a(account)
    CROSS JOIN LATERAL (
      SELECT m.views,m.forwards,m.replies,m.collected_at FROM tg_sources s JOIN tg_messages m ON m.source_id=s.id
      WHERE s.peer_id=a.account AND m.deleted_at IS NULL AND NOT ${tgForward}
        AND m.posted_at BETWEEN $2 AND $3 AND m.collected_at<=$4
      ORDER BY m.posted_at DESC,m.source_id,m.message_id DESC LIMIT 30
    ) p`,
  x: `SELECT a.account,u.profile->'public_metrics' AS profile,u.profile->>'created_at' AS created,
      m.views,m.likes,m.reposts,m.metrics_observed_at
    FROM unnest($1::text[]) a(account)
    LEFT JOIN archive_users u ON u.id=a.account AND u.received_at BETWEEN $2 AND $4
    CROSS JOIN LATERAL (
      SELECT p.id,p.posted_at FROM archive_posts p
      WHERE p.author_id=a.account AND p.posted_at BETWEEN $2 AND $3
        AND p.first_received_at<=$4 AND NOT ${xRepost}
      ORDER BY p.posted_at DESC,p.id DESC LIMIT 30
    ) p
    LEFT JOIN LATERAL (
      SELECT views,likes,reposts,metrics_observed_at FROM archive_metrics m
      WHERE m.post_id=p.id AND m.received_at<=$4
        AND m.metrics_observed_at BETWEEN p.posted_at AND $4
      ORDER BY m.metrics_observed_at DESC,m.received_at DESC,m.source_id,m.snapshot_key LIMIT 1
    ) m ON true`,
};
