import test from "node:test";
import assert from "node:assert/strict";
import {
  migrationChecksum, validateMigrations, migrateSqlite, migratePostgres,
  MigrationChecksumMismatch,
} from "../dist/index.js";
const migrations = [
  { name: "001_init.sql", sql: "CREATE TABLE IF NOT EXISTS example (id INTEGER PRIMARY KEY)" },
  { name: "002_detail.sql", sql: "CREATE TABLE IF NOT EXISTS details (id INTEGER PRIMARY KEY)" },
];

test("deterministic checksums and safe filenames", () => {
  assert.equal(migrationChecksum("x"), migrationChecksum("x"));
  assert.notEqual(migrationChecksum("x"), migrationChecksum("X"));
  assert.throws(() => validateMigrations([migrations[0],migrations[0]]), /Duplicate/);
  assert.throws(() => validateMigrations([{name:"../escape.sql",sql:"SELECT 1"}]), /Invalid migration/);
  assert.throws(() => validateMigrations([{name:"003_empty.sql",sql:" "}]), /Empty migration/);
});

function fakeSqlite() {
  const applied = new Map();
  const statements = [];
  return {
    applied, statements,
    exec(sql) { statements.push(sql); },
    prepare(sql) {
      if (sql.startsWith("SELECT")) return { all: () => [...applied].map(([name,checksum])=>({name,checksum})) };
      if (sql.startsWith("INSERT")) return { run: (name,checksum) => { applied.set(name, checksum); }};
      throw new Error("Unexpected prepared statement " + sql);
    },
  };
}
test("SQLite: apply, idempotent replay, checksum mismatch, rollback", () => {
  const db = fakeSqlite();
  assert.deepEqual(migrateSqlite(db, migrations).applied, ["001_init.sql","002_detail.sql"]);
  assert.deepEqual(migrateSqlite(db, migrations).unchanged, ["001_init.sql","002_detail.sql"]);
  assert.throws(()=>migrateSqlite(db,[migrations[0],{...migrations[1],sql:"SELECT 1"}]),MigrationChecksumMismatch);
  assert.equal(db.statements.at(-1), "ROLLBACK");
  assert.throws(()=>migrateSqlite(db,[migrations[0]]),/missing from manifest/);
});

function fakePg() {
  const applied = new Map();
  const log = [];
  return {
    applied,log,
    async connect() {
      return {
        async query(sql,params=[]) {
          log.push(sql);
          if (sql.startsWith("SELECT name")) return {rows:[...applied].map(([name,checksum])=>({name,checksum}))};
          if (sql.startsWith("INSERT")) applied.set(params[0],params[1]);
          return {rows:[]};
        },
        release(){log.push("RELEASE")},
      };
    },
  };
}
test("Postgres: transactional/idempotent checks with rollback on mismatch", async () => {
  const pool = fakePg();
  assert.deepEqual((await migratePostgres(pool,migrations)).applied,["001_init.sql","002_detail.sql"]);
  assert.deepEqual((await migratePostgres(pool,migrations)).unchanged,["001_init.sql","002_detail.sql"]);
  await assert.rejects(migratePostgres(pool,[migrations[0],{...migrations[1],sql:"SELECT 1"}]),MigrationChecksumMismatch);
  assert.equal(pool.log.at(-2),"ROLLBACK");
  assert.equal(pool.log.at(-1),"RELEASE");
});

const step999 = { name: "999_create.sql", sql: "CREATE TABLE items (id INTEGER PRIMARY KEY)" };
const step1000 = { name: "1000_extend.sql", sql: "ALTER TABLE items ADD COLUMN label TEXT" };

test("numeric prefixes sort independently of width, locale and JS number precision", () => {
  const names = [
    "999_create.sql", "1000_extend.sql", "1000_same-name.sql", "1000_same_name.sql",
    "9007199254740992_z.sql", "9007199254740993_a.sql",
  ];
  const entries = names.map(name => ({ name, sql: "SELECT 1" }));
  assert.deepEqual(validateMigrations(entries.reverse()).map(m => m.name), names);
});

test("PostgreSQL: upgrade across 999, replay, and reject a late older migration before executing SQL", async () => {
  const pool = fakePg();
  await migratePostgres(pool, [step999]);
  const manifest = [step1000, step999];
  assert.deepEqual(await migratePostgres(pool, manifest), {
    applied: [step1000.name], unchanged: [step999.name],
  });
  assert.deepEqual((await migratePostgres(pool, manifest)).unchanged, [step999.name, step1000.name]);
  const late = { name: "998_late.sql", sql: "SELECT 'late'" };
  await assert.rejects(migratePostgres(pool, [step1000, late, step999]), /Out-of-order/);
  assert.ok(!pool.log.includes(late.sql));
  assert.deepEqual(pool.log.slice(-2), ["ROLLBACK", "RELEASE"]);
});

test("PostgreSQL: a previously applied 1000 blocks a late 999", async () => {
  const pool = fakePg();
  await migratePostgres(pool, [{ ...step1000, sql: "SELECT 1" }]);
  await assert.rejects(migratePostgres(pool, [step999, { ...step1000, sql: "SELECT 1" }]), /Out-of-order/);
  assert.ok(!pool.log.includes(step999.sql));
});

test("PostgreSQL: discard the connection if rollback fails, preserving the migration error", async () => {
  const failure = new Error("migration failed");
  const releases = [];
  const pool = { connect: async () => ({
    async query(sql) {
      if (sql === step999.sql) throw failure;
      if (sql === "ROLLBACK") throw new Error("connection lost");
      return { rows: [] };
    },
    release(destroy) { releases.push(destroy); },
  }) };
  await assert.rejects(migratePostgres(pool, [step999]), error => error === failure);
  assert.deepEqual(releases, [true]);
});
