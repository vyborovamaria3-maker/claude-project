import test from "node:test";
import assert from "node:assert/strict";
import {
  SQLITE_OUTBOX_DDL, emitSqlite, claimSqlite, renewSqlite, ackSqlite, failSqlite,
} from "../dist/index.js";

const { DatabaseSync } = process.getBuiltinModule?.("node:sqlite") ?? {};
const sqliteTest = DatabaseSync ? test : test.skip;

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(SQLITE_OUTBOX_DDL);
  db.exec("BEGIN IMMEDIATE");
  emitSqlite(db, {
    sourceSystem:"blockchain", eventKind:"wallet_transaction_observed",
    eventKey:"clock:1", schemaVersion:"fixture-v1", payload:{fixture:true},
  }, new Date(0));
  db.exec("COMMIT");
  return db;
}

const options = { workerId:"worker", leaseMs:10000, batchSize:1 };

sqliteTest("even an immediate or shorter renewal replaces the old token", t => {
  const db = fixture(t);
  const now = new Date("2026-03-01T23:59:49.999Z");
  const [first] = claimSqlite(db, {...options, now});
  const args = [db, first.id, first.leaseOwner];
  const next = renewSqlite(...args, first.leaseUntil, options.leaseMs, now);
  assert.equal(next, "2026-03-02T00:00:00.000Z");
  const last = renewSqlite(...args, next, 1000, now);
  assert.equal(last, "2026-03-02T00:00:00.001Z");
  for (const stale of [first.leaseUntil, next]) {
    assert.equal(ackSqlite(...args, stale, now), false);
    assert.equal(failSqlite(...args, stale, "old", now, now), false);
    assert.equal(renewSqlite(...args, stale, 1000, now), null);
  }
  assert.equal(ackSqlite(...args, last, now), true);
});

sqliteTest("claim starts the lease only after acquiring the SQLite write lock", t => {
  const db = fixture(t);
  t.mock.timers.enable({apis:["Date"], now:10000});
  const delayed = {
    exec(sql) {
      db.exec(sql);
      if (sql === "BEGIN IMMEDIATE") t.mock.timers.tick(15000);
    },
    prepare: sql => db.prepare(sql),
  };
  const [event] = claimSqlite(delayed, options);
  assert.equal(Date.parse(event.leaseUntil), Date.now() + options.leaseMs);
});

for (const action of ["ack","fail","renew"]) {
  sqliteTest("SQLite checks expiry at write time for " + action, t => {
    const db = fixture(t);
    // Simulate an application timestamp captured before the write lock is
    // available. SQLite's clock already lies beyond the fixture's expiry.
    t.mock.timers.enable({apis:["Date"], now:10000});
    const [event] = claimSqlite(db, {...options, now:new Date(10000)});
    const args = [db, event.id, event.leaseOwner, event.leaseUntil];
    if (action === "ack") assert.equal(ackSqlite(...args), false);
    if (action === "fail") assert.equal(failSqlite(...args, "stale", new Date()), false);
    if (action === "renew") assert.equal(renewSqlite(...args, 1000), null);
    const row = db.prepare("SELECT * FROM outbox_events").get();
    assert.equal(row.processed_at, null);
    assert.equal(row.attempts, 0);
    assert.equal(row.lease_until, event.leaseUntil);
  });
}

sqliteTest("SQLite returns the exact token persisted by a real-time renewal", t => {
  const db = fixture(t);
  const [event] = claimSqlite(db, options);
  const args = [db, event.id, event.leaseOwner];
  const next = renewSqlite(...args, event.leaseUntil, 20999);
  assert.ok(Date.parse(next) >= Date.parse(event.leaseUntil) + 10999);
  assert.equal(db.prepare("SELECT lease_until FROM outbox_events").get().lease_until, next);
  assert.equal(ackSqlite(...args, event.leaseUntil), false);
  assert.equal(ackSqlite(...args, next), true);
  assert.equal(ackSqlite(...args, next), false);
});

sqliteTest("SQLite persists a terminal failure only for the current lease", t => {
  const db = fixture(t);
  const [event] = claimSqlite(db, options);
  const args = [db, event.id, event.leaseOwner, event.leaseUntil];
  assert.equal(failSqlite(...args, "fixture", new Date(), undefined, 1), true);
  const row = db.prepare("SELECT * FROM outbox_events").get();
  assert.equal(row.attempts, 1);
  assert.ok(Number.isFinite(Date.parse(row.dead_lettered_at)));
  assert.equal(row.lease_until, null);
  assert.equal(renewSqlite(...args, 1000), null);
  assert.deepEqual(claimSqlite(db, options), []);
});
