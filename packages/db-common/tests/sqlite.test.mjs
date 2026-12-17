import test from "node:test";
import assert from "node:assert/strict";
import { migrateSqlite } from "../dist/index.js";

const { DatabaseSync } = process.getBuiltinModule?.("node:sqlite") ?? {};
const sqliteTest = DatabaseSync ? test : test.skip;

const create = { name: "999_create.sql", sql: "CREATE TABLE items (id INTEGER PRIMARY KEY)" };
const extend = { name: "1000_extend.sql", sql: "ALTER TABLE items ADD COLUMN label TEXT" };

for (const upgrade of [false, true]) {
  sqliteTest("SQLite: numeric order on " + (upgrade ? "upgrade" : "clean install") + " across 999 and 1000", t => {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    if (upgrade) migrateSqlite(db, [create]);
    const manifest = [extend, create];
    const result = migrateSqlite(db, manifest);
    assert.deepEqual(result.applied, upgrade ? [extend.name] : [create.name, extend.name]);
    assert.deepEqual(migrateSqlite(db, manifest).unchanged, [create.name, extend.name]);
    db.exec("INSERT INTO items (label) VALUES ('preserved')");
    const late = { name: "998_late.sql", sql: "DROP TABLE items" };
    assert.throws(() => migrateSqlite(db, [...manifest, late]), /Out-of-order/);
    assert.equal(db.prepare("SELECT label FROM items").get().label, "preserved");
  });
}

sqliteTest("SQLite: a failed upgrade rolls back schema, data and manifest together", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  migrateSqlite(db, [create]);
  db.exec("INSERT INTO items (id) VALUES (7)");
  const bad = { name: "1001_bad.sql", sql: "DELETE FROM items; INSERT INTO missing VALUES (1)" };
  assert.throws(() => migrateSqlite(db, [create, extend, bad]), /no such table: missing/);
  assert.equal(db.prepare("SELECT id FROM items").get().id, 7);
  assert.deepEqual(db.prepare("PRAGMA table_info(items)").all().map(row => row.name), ["id"]);
  assert.deepEqual(db.prepare("SELECT name FROM schema_migrations").all().map(row => row.name), [create.name]);
  assert.deepEqual(migrateSqlite(db, [create, extend]).applied, [extend.name]);
});
