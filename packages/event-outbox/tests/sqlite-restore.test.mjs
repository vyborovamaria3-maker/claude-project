import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SQLITE_OUTBOX_DDL, emitSqlite, claimSqlite, ackSqlite, failSqlite,
} from "../dist/index.js";

const { DatabaseSync } = process.getBuiltinModule?.("node:sqlite") ?? {};

test("SQLite backup preserves pending, leased, processed and dead-letter state", {
  skip: !DatabaseSync,
}, () => {
  const dir = mkdtempSync(join(tmpdir(), "outbox-restore-"));
  const file = join(dir, "snapshot.db");
  const source = new DatabaseSync(":memory:");
  let restored;
  try {
    source.exec(SQLITE_OUTBOX_DDL);
    const now = new Date("2026-03-01T10:00:00.000Z");
    const options = { workerId:"worker", batchSize:1000, leaseMs:1000, now };
    source.exec("BEGIN IMMEDIATE");
    for (let i=0; i<1000; i++) {
      const event = {
        sourceSystem:"blockchain", eventKind:"wallet_transaction_observed",
        eventKey:"restore:" + i, schemaVersion:"fixture-v1", payload:{index:i},
      };
      emitSqlite(source, event, now);
      emitSqlite(source, event, now);
    }
    source.exec("COMMIT");
    const [done, dead, leased] = claimSqlite(source, {...options, batchSize:3});
    assert.ok(ackSqlite(source, done.id, done.leaseOwner, done.leaseUntil, now));
    assert.ok(failSqlite(source, dead.id, dead.leaseOwner, dead.leaseUntil, "fixture", now, now, 1));
    source.prepare("VACUUM INTO ?").run(file);
    restored = new DatabaseSync(file);
    assert.equal(restored.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    const rows = db => db.prepare("SELECT * FROM outbox_events ORDER BY id").all();
    assert.deepEqual(rows(restored), rows(source));
    const pending = claimSqlite(restored, options);
    assert.equal(pending.length, 997);
    assert.ok(pending.every(e => ![done.id, dead.id, leased.id].includes(e.id)));
    restored.exec("BEGIN IMMEDIATE");
    for (const e of pending) assert.ok(ackSqlite(restored, e.id, e.leaseOwner, e.leaseUntil, now));
    restored.exec("COMMIT");

    const expiry = new Date(leased.leaseUntil);
    const reclaimed = claimSqlite(restored, {...options, now:expiry});
    assert.deepEqual(reclaimed.map(e => e.id), [leased.id]);
    assert.equal(ackSqlite(restored, leased.id, leased.leaseOwner, leased.leaseUntil, expiry), false);
    assert.ok(ackSqlite(restored, leased.id, leased.leaseOwner, reclaimed[0].leaseUntil, expiry));
    assert.deepEqual(claimSqlite(restored, {...options, now:new Date(expiry.getTime()+2000)}), []);
    assert.equal(rows(restored).filter(row => row.processed_at !== null).length, 999);
    assert.equal(rows(restored).filter(row => row.dead_lettered_at !== null).length, 1);
  } finally {
    restored?.close();
    source.close();
    rmSync(dir, {recursive:true, force:true});
  }
});
