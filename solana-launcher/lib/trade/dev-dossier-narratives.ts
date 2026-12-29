// Optional local PostgreSQL archive projection. No Telegram connection, collection,
// mutation, or classification is performed. Configuration must be explicit.
const LABELS = ['frog','cat','dog','ai_agent','politics_us','gaming','defi','celebrity','animal_meme'] as const;
const LABEL_SET: ReadonlySet<string> = new Set(LABELS);
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DAY = 86_400_000;
const MINUTE = 60_000;
export const MAX_NARRATIVE_LAUNCHES = 120;
const MAX_CHANNELS = 32;
const MAX_CANDIDATES = 4;
const MAX_LOOKBACK = 7 * DAY;

export type NarrativeLaunch = { mint:string; createdAtMs:number };
export type SavedNarrative = { mint:string; label:string; postedAtMs:number; classifiedAtMs:number; confidence:number; source:'tg-keyword-v1'; reference:string|null };
export type SavedNarratives = { available:boolean; rows:SavedNarrative[] };
type Window = { mint:string; lower:number; cutoff:number };
type PublicChannel = { peer:string; username:string };
type Query = (sql:string, params:unknown[]) => Promise<{rows:unknown[]}>;
interface NarrativeConfig { connectionString:string; channels:PublicChannel[] }

export function narrativeWindows(launches:readonly NarrativeLaunch[], now:number):Window[] {
  const mints = new Set<string>();
  const out:Window[] = [];
  if (!Number.isSafeInteger(now) || now <= 0) return out;
  // Bound examined input as well as result. Caller already provides newest launches first.
  for (const launch of launches.slice(0, MAX_NARRATIVE_LAUNCHES)) {
    if (!MINT.test(launch.mint) || !Number.isSafeInteger(launch.createdAtMs)
      || launch.createdAtMs < MAX_LOOKBACK || launch.createdAtMs > now
      || mints.has(launch.mint)) continue;
    mints.add(launch.mint);
    out.push({mint:launch.mint, lower:launch.createdAtMs-MAX_LOOKBACK, cutoff:Math.min(now,launch.createdAtMs+15*MINUTE)});
  }
  return out;
}

/**
 * A dedicated reader in a local PostgreSQL archive is required. Do not silently
 * reuse TG_COLLECTOR_DATABASE_URL (it may be an owner/write role). TCP is bound
 * to literal loopback; URL parameters cannot override host or startup options.
 * Operator must independently provision the SELECT-only reader and explicitly
 * pin peer ID + verified *public broadcast* username pairs within its grant.
 * No source is assumed public solely from its Telegram username.
 */
export function narrativeConfig(env:Readonly<Record<string,string|undefined>>):NarrativeConfig|null {
  const connectionString = env.DEV_DOSSIER_TG_READONLY_DATABASE_URL?.trim();
  const rawChannels = env.DEV_DOSSIER_TG_PUBLIC_CHANNELS?.trim();
  if (!connectionString || !rawChannels || connectionString.length > 2048 || rawChannels.length > 3072) return null;
  try {
    const url = new URL(connectionString);
    if (!['postgres:','postgresql:'].includes(url.protocol)
      || !['127.0.0.1','[::1]'].includes(url.hostname)
      || url.username !== 'potapoff_dev_dossier_reader'
      || !url.password || !/^\/[A-Za-z0-9_]{1,63}$/.test(url.pathname)
      || url.search || url.hash) return null;
    const entries = rawChannels.split(',');
    if (entries.length > MAX_CHANNELS) return null;
    const channels:PublicChannel[] = [];
    const peers = new Set<string>();
    const usernames = new Set<string>();
    for (const entry of entries) {
      // The persisted tg_sources.peer_id is an immutable numeric channel ID.
      const match = /^(-?[1-9][0-9]{0,18}):([A-Za-z][A-Za-z0-9_]{4,31})$/.exec(entry.trim());
      if (!match) return null;
      const [ , peer, originalUsername ] = match;
      const username = originalUsername.toLowerCase();
      if (peers.has(peer) || usernames.has(username)) return null;
      peers.add(peer); usernames.add(username);
      channels.push({peer,username});
    }
    return channels.length ? { connectionString,channels } : null;
  } catch { return null; }
}

// The mint/version/time predicates use tg_message_narratives_token_idx. Keep
// exact message identity and confirmed literal mint binding (no cashtag or
// text substring); current public username must match the pinned channel.
// Raw message text is used only inside SQL; neither text nor source IDs nor
// URLs are selected. Deleted/orphaned/delayed/late edits remain excluded.
// Selecting a single strongest candidate per label avoids prolific messages
// duplicating a label. LIMIT 4 per mint + 120 mints gives <=480 rows.
export const SAVED_NARRATIVE_SQL = `
WITH launches AS (
 SELECT * FROM unnest($1::text[], $2::timestamptz[], $3::timestamptz[])
 AS input(mint, lower_at, cutoff_at)
), channels AS (
 SELECT * FROM unnest($4::text[], $5::text[]) AS pinned(peer, username)
)
SELECT l.mint, picked.label, picked.posted_at_ms, picked.classified_at_ms, picked.confidence
FROM launches l
CROSS JOIN LATERAL (
 SELECT label, posted_at_ms, classified_at_ms, confidence
 FROM (
  SELECT DISTINCT ON (n.narrative_name)
    n.narrative_name AS label,
    (EXTRACT(EPOCH FROM m.posted_at) * 1000)::float8 AS posted_at_ms,
    (EXTRACT(EPOCH FROM greatest(nm.analyzed_at, m.collected_at, m.edited_at, m.posted_at, mention.first_observed_at)) * 1000)::float8 AS classified_at_ms,
    nm.confidence::float8 AS confidence
  FROM tg_message_narratives nm
  JOIN tg_messages m ON m.source_id=nm.source_id AND m.message_id=nm.message_id
  JOIN tg_sources s ON s.id=nm.source_id
  JOIN channels allowed ON s.peer_id=allowed.peer AND lower(s.current_username)=allowed.username
  JOIN tg_narratives n ON n.id=nm.narrative_id
  JOIN LATERAL (
    SELECT min(tm.observed_at) AS first_observed_at
    FROM tg_token_mentions tm
    WHERE tm.source_id=nm.source_id AND tm.message_id=nm.message_id
      AND tm.chain_id=nm.chain_id AND tm.mint=nm.mint
      AND tm.mention_type='mint' AND tm.resolution_status='confirmed'
      AND tm.orphaned=FALSE AND tm.extractor_name='telegram-text'
      AND tm.message_date=m.posted_at
      AND tm.observed_at >= m.posted_at AND tm.observed_at <= l.cutoff_at
      AND (m.edited_at IS NULL OR tm.observed_at >= m.edited_at)
  ) mention ON mention.first_observed_at IS NOT NULL
  WHERE nm.chain_id='solana-mainnet' AND nm.mint=l.mint
    AND nm.model_version='keyword-v1' AND n.model_version='keyword-v1'
    AND n.narrative_name=ANY($6::text[]) AND nm.confidence>=0.63 AND nm.confidence<=1
    AND array_length(nm.evidence_terms,1)>0
    AND m.deleted_at IS NULL AND s.enabled IS TRUE
    AND nm.analyzed_at >= l.lower_at AND nm.analyzed_at <= l.cutoff_at
    AND m.posted_at >= l.lower_at AND m.posted_at <= l.cutoff_at
    AND m.collected_at >= m.posted_at AND m.collected_at <= nm.analyzed_at
    AND (m.edited_at IS NULL OR (m.edited_at >= m.posted_at AND m.edited_at <= nm.analyzed_at))
    AND m.text ~ ('(^|[^1-9A-HJ-NP-Za-km-z])' || l.mint || '([^1-9A-HJ-NP-Za-km-z]|$)')
  ORDER BY n.narrative_name, nm.confidence DESC, nm.analyzed_at ASC, nm.source_id, nm.message_id
 ) best_per_label
 ORDER BY confidence DESC, classified_at_ms ASC, label ASC
 LIMIT 4
) picked`;

function normalizeRows(windows:readonly Window[], raw:unknown[]):SavedNarrative[] {
  const bounds = new Map(windows.map(window => [window.mint,window]));
  const rows = new Map<string,SavedNarrative[]>();
  // Fail closed on malformed/oversized DB results, not silently report absence.
  if (!Array.isArray(raw) || raw.length > windows.length * MAX_CANDIDATES) throw Error('invalid_narrative_rows');
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') throw Error('invalid_narrative_row');
    const row = entry as Record<string,unknown>;
    const {mint,label,posted_at_ms:postedAtMs,classified_at_ms:classifiedAtMs,confidence} = row;
    const bound = typeof mint === 'string' ? bounds.get(mint) : undefined;
    if (!bound || typeof mint !== 'string' || typeof label !== 'string' || !LABEL_SET.has(label)
      || typeof postedAtMs !== 'number' || typeof classifiedAtMs !== 'number'
      || !Number.isFinite(postedAtMs) || !Number.isFinite(classifiedAtMs)
      || postedAtMs < bound.lower || classifiedAtMs < postedAtMs || classifiedAtMs > bound.cutoff
      || typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0.63 || confidence > 1) {
      throw Error('invalid_narrative_evidence');
    }
    const group = rows.get(mint) ?? [];
    if (group.length >= MAX_CANDIDATES || group.some(previous => previous.label===label)) throw Error('invalid_narrative_cardinality');
    // PG's microsecond timestamps may yield fractional Unix milliseconds. First
    // validate the unrounded timestamp against the horizon (above), then round the
    // availability time UP so evidence cannot be treated as known before it was.
    const normalizedPost = Math.floor(postedAtMs);
    const normalizedClassification = Math.ceil(classifiedAtMs);
    if (!Number.isSafeInteger(normalizedPost) || !Number.isSafeInteger(normalizedClassification)
      || normalizedPost < bound.lower || normalizedClassification > bound.cutoff) {
      throw Error('invalid_narrative_timestamp');
    }
    group.push({mint,label,postedAtMs:normalizedPost,classifiedAtMs:normalizedClassification,
      confidence,source:'tg-keyword-v1',reference:null});
    rows.set(mint,group);
  }
  return [...rows.values()].flat();
}

/** Pure query boundary for fixture tests. SQL executes under a read-only role. */
export async function readSavedNarrativeWindows(query:Query, windows:readonly Window[], channels:readonly PublicChannel[]):Promise<SavedNarratives> {
  if (!windows.length || !channels.length) return {available:false,rows:[]};
  if (windows.length > MAX_NARRATIVE_LAUNCHES || channels.length > MAX_CHANNELS) return {available:false,rows:[]};
  try {
    const result = await query(SAVED_NARRATIVE_SQL,[windows.map(w=>w.mint),
      windows.map(w=>new Date(w.lower)), windows.map(w=>new Date(w.cutoff)),
      channels.map(c=>c.peer), channels.map(c=>c.username), LABELS]);
    return {available:true,rows:normalizeRows(windows,result.rows)};
  } catch { return {available:false,rows:[]}; }
}

let busy = false;

export async function lookupSavedNarratives(launches:readonly NarrativeLaunch[]):Promise<SavedNarratives> {
  const config = narrativeConfig(process.env);
  if (!config || busy) return {available:false,rows:[]};
  const windows = narrativeWindows(launches,Date.now());
  if (!windows.length) return {available:false,rows:[]};
  busy=true;
  let client:InstanceType<typeof import('pg').Client>|undefined;
  try {
    // Defer driver load to configured archive use; no startup side effects.
    const {Client} = await import('pg');
    client = new Client({connectionString:config.connectionString,connectionTimeoutMillis:1000,
      statement_timeout:1800,query_timeout:2300,options:'-c default_transaction_read_only=on -c lock_timeout=500ms'});
    // Never emit credential-bearing database errors to the application log.
    client.on('error', () => {});
    await client.connect();
    return await readSavedNarrativeWindows((sql,params)=>client!.query(sql,params),windows,config.channels);
  } catch { return {available:false,rows:[]}; }
  finally {
    try { await client?.end(); } catch { /* do not expose connection details */ }
    busy=false;
  }
}
