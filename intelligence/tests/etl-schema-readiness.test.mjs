import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {readFile} from "node:fs/promises";
import pg from "pg";
import {assertEnvelopeFingerprintContract,checkDestination} from "../scripts/etl-connections.mjs";

test("delivery readiness fails closed when token-link migration 004 is missing",async()=>{
  const calls=[];
  const canonicalDef="CHECK (envelope_sha256 IS NULL OR (length(envelope_sha256) = 64 AND envelope_sha256 ~ '^[0-9a-f]+$'))";
  const makePool=row=>({
    query:async sql=>{
      calls.push(sql);
      return {rows:[row]};
    },
  });
  const baseRow={
    inbox:true,registry:true,evidence:true,timeline:true,token_links:true,
    inbox_fingerprint:true,inbox_envelope_fingerprint:true,
    inbox_envelope_fingerprint_constraint:true,
    inbox_envelope_fingerprint_definition:canonicalDef,
  };
  await assert.rejects(checkDestination(makePool({
    inbox:true,registry:true,evidence:true,timeline:true,token_links:false,
    inbox_fingerprint:true,inbox_envelope_fingerprint:true,
  })),/001\+002\+004/);
  assert.match(calls[0],/token_link_observations/);
  await assert.doesNotReject(checkDestination(makePool(baseRow)));
  await assert.rejects(checkDestination(makePool({
    ...baseRow,blockchain_revisions:false,
  }),{requireBlockchainRevisions:true}),/migration 005/);
  await assert.rejects(checkDestination(makePool({
    ...baseRow,inbox_fingerprint:false,
  })),/migration 017/);
  await assert.rejects(checkDestination(makePool({
    ...baseRow,inbox_envelope_fingerprint:false,
  }),{requireEnvelopeFingerprint:true}),/migration 019/);
  await assert.rejects(checkDestination(makePool({
    ...baseRow,inbox_envelope_fingerprint_constraint:false,
  }),{requireEnvelopeFingerprint:true}),/migration 019/,
  "a partially applied or unvalidated migration 019 must not pass readiness");
  // A constraint flag without a usable definition must fail closed.
  await assert.rejects(checkDestination(makePool({
    ...baseRow,inbox_envelope_fingerprint_definition:undefined,
  }),{requireEnvelopeFingerprint:true}),/019 envelope fingerprint contract violated/,
  "readiness must not trust a validated CHECK it cannot behaviorally verify");
});
const definition = "CHECK (envelope_sha256 IS NULL OR envelope_sha256 ~ '^[0-9a-f]{64}$')";

function probePool(rejectInvalid, failDrop = false) {
  const calls = [];
  const releases = [];
  const client = {
    async query(sql, params) {
      calls.push(sql);
      if (sql.startsWith("INSERT")) {
        const value = params[0];
        if (value !== null && !/^[0-9a-f]{64}$/.test(value)) rejectInvalid();
      }
      if (sql.startsWith("DROP") && failDrop) throw new Error("drop failed");
      return { rows: [] };
    },
    release(destroy) { releases.push(Boolean(destroy)); },
  };
  return {
    calls, releases,
    async connect() { return client; },
    async query() { throw new Error("temporary tables require a dedicated client"); },
  };
}

function checkViolation() {
  throw Object.assign(new Error("check violation"), {
    code:"23514", constraint:"intelligence_inbox_envelope_probe_check",
  });
}

test("all migration 019 probes stay on one client and cleanup is limited to pg_temp", async () => {
  const pool = probePool(checkViolation);
  await assertEnvelopeFingerprintContract(pool, definition);
  assert.equal(pool.calls.filter(sql => sql.startsWith("INSERT")).length, 6);
  assert.match(pool.calls.at(-1), /^DROP TABLE pg_temp\.intelligence_inbox_envelope_probe$/);
  assert.deepEqual(pool.releases, [false]);
});

test("migration 019 refuses unrelated SQL errors on invalid inputs", async () => {
  for (const error of [
    Object.assign(new Error("timeout"), {code:"57014"}),
    Object.assign(new Error("wrong check"), {code:"23514", constraint:"other"}),
  ]) {
    const pool = probePool(() => { throw error; });
    await assert.rejects(assertEnvelopeFingerprintContract(pool, definition), e => e === error);
    assert.deepEqual(pool.releases, [true]);
  }
});

test("failed probes cannot leak session state back into the pool", async () => {
  const loose = probePool(() => {});
  await assert.rejects(assertEnvelopeFingerprintContract(loose, definition), /accepts a value/);
  assert.deepEqual(loose.releases, [true]);
  const dirty = probePool(checkViolation, true);
  await assert.rejects(assertEnvelopeFingerprintContract(dirty, definition), /drop failed/);
  assert.deepEqual(dirty.releases, [true]);
});

test("temporary PostgreSQL target requires additive 004, 005, 017 and 019 before V2-capable source claims",{
  skip:!process.env.INTELLIGENCE_TEST_DB_URL,
},async()=>{
  const url=process.env.INTELLIGENCE_TEST_DB_URL;
  const schema="gate_"+randomBytes(5).toString("hex");
  const admin=new pg.Client({connectionString:url});
  let pool;
  await admin.connect();
  try{
    await admin.query('CREATE SCHEMA "'+schema+'"');
    await admin.query('SET search_path TO "'+schema+'"');
    for(const name of ["001_entity_registry.sql","002_timeline.sql"]){
      await admin.query(await readFile(new URL("../migrations/"+name,import.meta.url),"utf8"));
    }
    pool=new pg.Pool({connectionString:url,options:"-c search_path="+schema,max:2});
    await assert.rejects(checkDestination(pool),/001\+002\+004/);
    await admin.query(await readFile(new URL(
      "../migrations/004_token_link_observations.sql",import.meta.url),"utf8"));
    await assert.rejects(checkDestination(pool),/migration 017/);
    await admin.query(await readFile(new URL(
      "../migrations/017_inbox_payload_fingerprint.sql",import.meta.url),"utf8"));
    await assert.rejects(
      checkDestination(pool,{requireEnvelopeFingerprint:true}),/migration 019/,
      "V2-capable delivery must fail before claiming when migration 019 is missing",
    );
    const migration019=await readFile(new URL(
      "../migrations/019_inbox_envelope_fingerprint.sql",import.meta.url),"utf8");
    // A validated, same-named but incorrect CHECK must not masquerade as 019.
    await admin.query("ALTER TABLE intelligence_inbox ADD COLUMN envelope_sha256 TEXT");
    await admin.query("ALTER TABLE intelligence_inbox ADD CONSTRAINT intelligence_inbox_envelope_sha256_check CHECK (envelope_sha256 IS NULL) NOT VALID");
    await admin.query("ALTER TABLE intelligence_inbox VALIDATE CONSTRAINT intelligence_inbox_envelope_sha256_check");
    await assert.rejects(checkDestination(pool,{requireEnvelopeFingerprint:true}),/migration 019/);
    await assert.rejects(admin.query(migration019),/unexpected definition/);
    await admin.query("ALTER TABLE intelligence_inbox DROP CONSTRAINT intelligence_inbox_envelope_sha256_check");
    await admin.query(migration019);
    await assert.doesNotReject(checkDestination(pool,{requireEnvelopeFingerprint:true}));
    // More concurrent probes than pool slots must never share a temporary table.
    await Promise.all(Array.from({length:6}, () =>
      checkDestination(pool,{requireEnvelopeFingerprint:true})));
    // The readiness gate must reject every weakened CHECK variant by behavior:
    // wrong length, wrong regex, OR instead of AND, inverted NULL logic.
    const weakenedVariants=[
      "CHECK (envelope_sha256 IS NULL OR length(envelope_sha256)=63)",
      "CHECK (envelope_sha256 IS NULL OR (length(envelope_sha256)=64 "
        +"AND envelope_sha256 ~ '^[0-9a-fA-F]+$'))",
      "CHECK (envelope_sha256 IS NULL OR length(envelope_sha256)=64 "
        +"OR envelope_sha256 ~ '^[0-9a-f]+$')",
      "CHECK (envelope_sha256 IS NOT NULL AND length(envelope_sha256)=64 "
        +"AND envelope_sha256 ~ '^[0-9a-f]+$')",
    ];
    for(const variantDef of weakenedVariants){
      await admin.query(
        "ALTER TABLE intelligence_inbox DROP CONSTRAINT intelligence_inbox_envelope_sha256_check",
      );
      await admin.query(
        "ALTER TABLE intelligence_inbox ADD CONSTRAINT "
        +"intelligence_inbox_envelope_sha256_check "+variantDef,
      );
      await assert.rejects(
        checkDestination(pool,{requireEnvelopeFingerprint:true}),
        /019 envelope fingerprint contract violated/,
        "weakened CHECK must not pass readiness: "+variantDef,
      );
    }
    // A NOT VALID constraint must fail closed even when its definition is exact.
    await admin.query(
      "ALTER TABLE intelligence_inbox DROP CONSTRAINT intelligence_inbox_envelope_sha256_check",
    );
    await admin.query(
      "ALTER TABLE intelligence_inbox ADD CONSTRAINT "
      +"intelligence_inbox_envelope_sha256_check CHECK (envelope_sha256 IS NULL "
      +"OR (length(envelope_sha256)=64 AND envelope_sha256 ~ '^[0-9a-f]+$')) NOT VALID",
    );
    await assert.rejects(
      checkDestination(pool,{requireEnvelopeFingerprint:true}),
      /migration 019/,
      "NOT VALID constraint must not pass readiness",
    );
    await admin.query(
      "ALTER TABLE intelligence_inbox DROP CONSTRAINT intelligence_inbox_envelope_sha256_check",
    );
    await admin.query(migration019);
    await assert.rejects(checkDestination(pool,{
      requireBlockchainRevisions:true,requireEnvelopeFingerprint:true,
    }),/migration 005/);
    await admin.query(await readFile(new URL(
      "../migrations/005_blockchain_swap_evidence_revisions.sql",import.meta.url),"utf8"));
    await admin.query("INSERT INTO intelligence_inbox(source_system,event_kind,event_key,schema_version,evidence_source_id) VALUES('x','tweet_observed','snapshot-1','x-unattributed-snapshot-v1','x:tweet:1')");
    await assert.doesNotReject(checkDestination(pool,{
      requireBlockchainRevisions:true,requireEnvelopeFingerprint:true,
    }),"destination-only unattributed snapshots are not source-outbox fingerprint backfill candidates");
    await admin.query("INSERT INTO intelligence_inbox(source_system,event_kind,event_key,schema_version,evidence_source_id) VALUES('tg','message_observed','legacy-1','tg-message-v1','tg:message:1')");
    await assert.rejects(checkDestination(pool),/legacy Intelligence inbox fingerprints pending/);
  }finally{
    if(pool)await pool.end();
    await admin.query("SET search_path TO public");
    await admin.query('DROP SCHEMA IF EXISTS "'+schema+'" CASCADE');
    await admin.end();
  }
});
