import { planMigrations } from "./plan.js";
import { migrationChecksum, validateMigrations, type Migration } from "./migrations.js";

/** Structural interfaces: caller supplies its existing pg Pool, no new pool or driver. */
export type PgClient = {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<{ rows: T[] }>;
  release(destroy?: boolean): void;
};
export type PgPool = { connect(): Promise<PgClient> };

export type MigrationResult = { applied: string[]; unchanged: string[] };

/**
 * All migrations run under one advisory transaction lock on the provided
 * PostgreSQL connection. Never run against legacy X manifests until their
 * ordering/checksums are explicitly reconciled.
 */
export async function migratePostgres(
  pool: PgPool,
  migrations: readonly Migration[],
  advisoryLockId = 75264170,
): Promise<MigrationResult> {
  const list = validateMigrations(migrations);
  const client = await pool.connect();
  let transactionOpen = false;
  let discard = false;
  try {
    await client.query("BEGIN");
    transactionOpen = true;
    await client.query("SELECT pg_advisory_xact_lock($1)", [advisoryLockId]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);

    // Detect changed or removed previously applied migrations before writing.
    const recorded = await client.query<{ name: string; checksum: string }>(
      "SELECT name, checksum FROM schema_migrations ORDER BY name"
    );
    const { unchanged, pending } = planMigrations(list, recorded.rows);
    const applied: string[] = [];
    for (const migration of pending) {
      await client.query(migration.sql);
      await client.query("INSERT INTO schema_migrations(name, checksum) VALUES ($1, $2)", [
        migration.name, migrationChecksum(migration.sql),
      ]);
      applied.push(migration.name);
    }
    await client.query("COMMIT");
    transactionOpen = false;
    return { applied, unchanged };
  } catch (error) {
    if (transactionOpen) {
      try { await client.query("ROLLBACK"); } catch { discard = true; }
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
