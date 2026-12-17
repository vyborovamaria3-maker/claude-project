import { migrationChecksum, MigrationChecksumMismatch, type Migration } from "./migrations.js";

// Both engines must use the same order as validateMigrations, regardless of
// the database collation. The recorded set must be a prefix of that list.
export function planMigrations(
  list: readonly Migration[],
  recorded: readonly { name: string; checksum: string }[],
) {
  const current = new Map(list.map(m => [m.name, migrationChecksum(m.sql)]));
  for (const row of recorded) {
    if (!current.has(row.name)) throw new Error("Applied migration missing from manifest: " + row.name);
    if (current.get(row.name) !== row.checksum) throw new MigrationChecksumMismatch(row.name);
  }

  const previous = new Set(recorded.map(row => row.name));
  const unchanged = list.slice(0, previous.size).map(m => m.name);
  for (const name of unchanged) {
    if (!previous.has(name)) throw new Error("Out-of-order migration: " + name);
  }
  return { unchanged, pending: list.slice(previous.size) };
}
