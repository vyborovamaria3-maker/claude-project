// Keep in sync with tg-collector/src/analytics/extract.ts. Only the backfill
// target is fixed. Each message selects its own committed evidence version.
export const tgAnalysisVersion = 5;
export const messageVersionSql = "CASE WHEN msg.analysis_version >= 3 THEN msg.analysis_version ELSE 3 END";

// One snapshot for the count and the page. A LEFT JOIN preserves the total
// when the requested offset is past the end, even on an empty graph.
export const graphPageSql = `
  WITH grouped AS MATERIALIZED (
    SELECT e.source_id, e.kind, e.target_kind, e.target_key,
      CAST(sum(e.evidence_count) AS integer) AS strength, max(e.last_seen) AS last_seen,
      CAST(min(e.sample_message_id) AS text) AS sample_message_id
    FROM tg_graph_daily_edges e
    WHERE (CAST($1 AS bigint) IS NULL OR e.source_id=$1)
      AND (CAST($2 AS integer)=0 OR e.day >= (now() AT TIME ZONE 'UTC')::date - ($2::integer - 1))
    GROUP BY e.source_id, e.kind, e.target_kind, e.target_key
  ), page AS (
    SELECT * FROM grouped
    ORDER BY strength DESC, source_id, kind, target_key, target_kind
    LIMIT $3 OFFSET $4
  )
  SELECT counts.total, CAST(p.source_id AS text) AS source_id,
    COALESCE(s.current_username,s.identifier) AS identifier, p.kind, p.target_kind,
    p.target_key, p.strength, p.last_seen, p.sample_message_id
  FROM (SELECT CAST(count(*) AS integer) AS total FROM grouped) counts
  LEFT JOIN page p ON TRUE
  LEFT JOIN tg_sources s ON s.id=p.source_id
  ORDER BY p.strength DESC, p.source_id, p.kind, p.target_key, p.target_kind
`;
