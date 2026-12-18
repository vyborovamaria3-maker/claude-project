import type { PGlite } from "@electric-sql/pglite";

/**
 * PGlite fixtures run in a disposable single-session database. Validate the
 * index definitions without concurrent DDL, which cannot execute in the
 * fixture's transaction. The production migration runner is tested separately
 * and must retain CONCURRENTLY and the original migration checksums.
 */
export async function execFixtureMigration(db: PGlite, sql: string): Promise<void> {
  const fixtureSql = /^\s*--\s*migration:\s*non-transactional\s*$/m.test(sql)
    ? sql.replace(/^(\s*(?:CREATE|DROP)\s+INDEX)\s+CONCURRENTLY\b/gim, "$1")
    : sql;
  await db.exec(fixtureSql);
}
