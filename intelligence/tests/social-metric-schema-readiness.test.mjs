import test from "node:test";
import assert from "node:assert/strict";
import { checkDestination } from "../scripts/etl-connections.mjs";

function poolFixture(overrides={}) {
  const calls=[];
  return {
    calls,
    async query(sql) {
      calls.push(sql);
      if(sql.includes("to_regclass('intelligence_inbox')")) return {rows:[{
        inbox:true,registry:true,evidence:true,timeline:true,token_links:true,
        blockchain_revisions:true,social_metric_observations:true,model_registry:true,
        inbox_fingerprint:true,inbox_envelope_fingerprint:true,
        inbox_envelope_fingerprint_constraint:true,
        inbox_envelope_fingerprint_definition:"CHECK (envelope_sha256 ~ '^[a-f0-9]{64}$')",
        ...overrides,
      }]};
      if(sql.includes("SELECT EXISTS (") && sql.includes("tg-author-bot-score")) return {rows:[{present:true}]};
      if(sql.includes("SELECT EXISTS (SELECT 1 FROM intelligence_inbox")) return {rows:[{pending:false}]};
      throw new Error("unexpected query: "+sql);
    },
  };
}

test("source claims fail closed when social metric migration 022 is absent",async()=>{
  const pool=poolFixture({social_metric_observations:false});
  await assert.rejects(
    checkDestination(pool,{requireEnvelopeFingerprint:true,requireSocialMetricEvidence:true}),
    /migration 022/,
  );
  assert.equal(pool.calls.length,1,"must reject before any source event can be claimed");
});

test("Telegram bot claims fail closed when model registry identity is absent",async()=>{
  const pool=poolFixture();
  pool.query=async function(sql){
    this.calls.push(sql);
    if(sql.includes("to_regclass('intelligence_inbox')")) return {rows:[{
      inbox:true,registry:true,evidence:true,timeline:true,token_links:true,
      blockchain_revisions:true,social_metric_observations:true,model_registry:true,
      inbox_fingerprint:true,inbox_envelope_fingerprint:true,
      inbox_envelope_fingerprint_constraint:true,
      inbox_envelope_fingerprint_definition:"CHECK (envelope_sha256 ~ '^[a-f0-9]{64}$')",
    }]};
    if(sql.includes("SELECT EXISTS (") && sql.includes("tg-author-bot-score")) return {rows:[{present:false}]};
    throw new Error("unexpected query: "+sql);
  };
  await assert.rejects(
    checkDestination(pool,{requireEnvelopeFingerprint:true,requireSocialMetricEvidence:true,requireTgBotScoreModel:true}),
    /migration 023/,
  );
  assert.equal(pool.calls.length,2,"model contract is checked before source claims");
});

test("Telegram bot claims pass only with the registered source-versioned shadow model",async()=>{
  const pool=poolFixture();
  await checkDestination(pool,{
    requireEnvelopeFingerprint:true,
    requireSocialMetricEvidence:true,
    requireTgBotScoreModel:true,
  });
  assert.equal(pool.calls.length,3);
  assert.match(pool.calls[1],/tg-author-bot-score/);
});
