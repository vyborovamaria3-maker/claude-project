import { checkClaimOptions, validateOutboxEvent, type ClaimOptions, type ClaimedEvent, type OutboxEvent } from "./contract.js";

export type SqliteStatement = {
  all(...args: unknown[]): unknown[];
  get(...args: unknown[]): unknown;
  run(...args: unknown[]): { changes: number };
};
export type SqliteDb = { exec(sql: string): unknown; prepare(sql: string): SqliteStatement };

// Production uses the wall-clock default; explicit timestamps are reserved for deterministic fixtures.
export function emitSqlite(db: SqliteDb, event: OutboxEvent, createdAt = new Date()): void {
  validateOutboxEvent(event);
  const date = createdAt.toISOString();
  // Caller MUST invoke this inside its primary-write transaction.
  db.prepare(`INSERT INTO outbox_events
    (source_system,event_kind,event_key,schema_version,payload,created_at,next_attempt_at)
    VALUES (?,?,?,?,?,?,?) ON CONFLICT(source_system,event_kind,event_key) DO NOTHING`)
    .run(event.sourceSystem,event.eventKind,event.eventKey,event.schemaVersion,
      JSON.stringify(event.payload),date,date);
}

function databaseTimestampToIso(value: unknown, field: string): string {
  if (typeof value !== "string" || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    throw new TypeError("Invalid outbox " + field + " timestamp");
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new TypeError("Invalid outbox " + field + " timestamp");
  }
  return date.toISOString();
}

function rowToEvent(row: Record<string, unknown>, leaseOwner: string, leaseUntil: string): ClaimedEvent {
  return {
    id:String(row.id),createdAt:databaseTimestampToIso(row.created_at, "created_at"),
    sourceSystem:String(row.source_system) as OutboxEvent["sourceSystem"],
    eventKind:String(row.event_kind),eventKey:String(row.event_key),
    schemaVersion:String(row.schema_version),payload:JSON.parse(String(row.payload)) as Record<string,unknown>,
    attempts:Number(row.attempts),leaseOwner,leaseUntil,
  };
}

/**
 * Atomic SQLite claim: BEGIN IMMEDIATE prevents concurrent selection/writes.
 * External ETL happens AFTER COMMIT; every claim has expiring ownership.
 */
export function claimSqlite(db: SqliteDb, options: ClaimOptions): ClaimedEvent[] {
  checkClaimOptions(options);
  db.exec("BEGIN IMMEDIATE");
  let open=true;
  try {
    // BEGIN IMMEDIATE can wait longer than a short lease.
    const now = options.now ?? new Date();
    const stamp = now.toISOString();
    const leaseUntil = new Date(now.getTime() + options.leaseMs).toISOString();
    const rows=db.prepare(`SELECT * FROM outbox_events
      WHERE processed_at IS NULL AND dead_lettered_at IS NULL
        AND next_attempt_at <= ?
        AND (lease_until IS NULL OR lease_until <= ?)
      ORDER BY id LIMIT ?`).all(stamp,stamp,options.batchSize) as Record<string,unknown>[];
    // Normalize all claimed rows before updating lease ownership. A bad
    // created_at must roll back rather than strand an invisible claim.
    const claimed = rows.map(row=>rowToEvent(row,options.workerId,leaseUntil));
    const stmt=db.prepare(`UPDATE outbox_events SET lease_owner=?,lease_until=? WHERE id=?`);
    for (const row of rows) stmt.run(options.workerId,leaseUntil,row.id);
    db.exec("COMMIT");open=false;
    return claimed;
  } catch(error) {
    if(open) {try{db.exec("ROLLBACK")}catch{/* preserve */}}
    throw error;
  }
}

// A writer can wait for SQLite's lock after the application calls prepare().
// Evaluate real time inside the UPDATE. SQLite keeps 'now' stable for one
// step. An explicit ISO time is only for deterministic callers.
const writeTime = "COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

export function ackSqlite(db: SqliteDb, id: string, owner: string, leaseUntil: string, now?: Date): boolean {
  const stamp = now?.toISOString() ?? null;
  return db.prepare(`UPDATE outbox_events SET processed_at=${writeTime},lease_owner=NULL,lease_until=NULL
    WHERE id=? AND lease_owner=? AND lease_until=? AND lease_until>${writeTime}
    AND processed_at IS NULL AND dead_lettered_at IS NULL`)
    .run(stamp,id,owner,leaseUntil,stamp).changes===1;
}

export function failSqlite(db: SqliteDb, id: string, owner: string, leaseUntil: string, reason: string,
                           nextAttemptAt: Date, now?: Date, maxAttempts=12): boolean {
  if(!Number.isInteger(maxAttempts)||maxAttempts<1) throw new RangeError("maxAttempts");
  const stamp = now?.toISOString() ?? null;
  return db.prepare(`UPDATE outbox_events SET
    attempts=attempts+1,last_error=?,
    dead_lettered_at=CASE WHEN attempts+1 >= ? THEN ${writeTime} ELSE NULL END,
    next_attempt_at=?,lease_owner=NULL,lease_until=NULL
    WHERE id=? AND lease_owner=? AND lease_until=? AND lease_until>${writeTime}
    AND processed_at IS NULL AND dead_lettered_at IS NULL`)
    .run(reason.slice(0,1000),maxAttempts,stamp,nextAttemptAt.toISOString(),id,owner,leaseUntil,stamp).changes===1;
}

/** Extend exactly one live claim, returning its new fencing timestamp. */
export function renewSqlite(
  db: SqliteDb, id: string, owner: string, leaseUntil: string, leaseMs: number,
  now?: Date,
): string | null {
  if (!Number.isInteger(leaseMs) || leaseMs < 1000 || leaseMs > 3_600_000 ||
      (now !== undefined && !Number.isFinite(now.getTime()))) throw new RangeError("Invalid leaseMs/now");
  const prior = new Date(leaseUntil).getTime();
  if (!Number.isFinite(prior)) throw new RangeError("Invalid leaseUntil");
  const stamp = now?.toISOString() ?? null;
  // Even an immediate heartbeat must invalidate the old millisecond token.
  const minimum = new Date(prior + 1).toISOString();
  const result = db.prepare(`UPDATE outbox_events
    SET lease_until=MAX(?, strftime('%Y-%m-%dT%H:%M:%fZ', COALESCE(?, 'now'), ?))
    WHERE id=? AND lease_owner=? AND lease_until=? AND lease_until>${writeTime}
      AND processed_at IS NULL AND dead_lettered_at IS NULL
    RETURNING lease_until`)
    .get(minimum, stamp, "+" + leaseMs / 1000 + " seconds", id, owner, leaseUntil, stamp) as { lease_until: string } | undefined;
  return result?.lease_until ?? null;
}
