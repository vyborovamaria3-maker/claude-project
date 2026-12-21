import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTgOutboxEvent,buildTgDeletionOutboxEvent,telegramOutboxEnabled,
  emitTgMessageOutbox,buildTgAuthorBotScoreOutboxEvent,emitTgAuthorBotScoreOutbox,
} from "../src/persistence/outbox.js";

const now = new Date("2026-10-18T01:30:00Z");
const msg = {
  id: 42,
  date: 1792283400,
  message: "Private channel conversation, should never be exported in outbox.",
  views: 10,
  forwards: 2,
  replies: {replies:1},
};
test("outbox stays off by default; only exact true enables writes",()=>{
  assert.equal(telegramOutboxEnabled({}),false);
  assert.equal(telegramOutboxEnabled({TG_INTELLIGENCE_OUTBOX_ENABLED:"1"}),false);
  assert.equal(telegramOutboxEnabled({TG_INTELLIGENCE_OUTBOX_ENABLED:"true"}),true);
});
test("message evidence uses stable peer, no DB-local surrogate or private text",()=>{
  const e=buildTgOutboxEvent("123456789",msg,now);
  const payload=e.payload as {registryEvent:{
    evidenceRef:{sourceId:string;observedAt:string};entityRefs:{canonicalId:string}[]};
    timelineEvent:{observedAt:string;kind:string}};
  assert.equal(e.sourceSystem,"tg");
  assert.equal(e.schemaVersion,"tg-message-v1");
  assert.equal(payload.registryEvent.evidenceRef.sourceId,"tg:message:123456789:42");
  assert.equal(payload.registryEvent.entityRefs[0]?.canonicalId,"tg:source:123456789");
  assert.equal(payload.timelineEvent.kind,"tg_message_published");
  assert.equal(payload.timelineEvent.observedAt,now.toISOString());
  assert.ok(!JSON.stringify(e).includes(msg.message));
  assert.equal(buildTgOutboxEvent("123456789",msg,new Date("2026-10-18T03:00:00Z")).eventKey,e.eventKey);
  assert.notEqual(buildTgOutboxEvent("123456789",{...msg,views:11},now).eventKey,e.eventKey);
  assert.notEqual(buildTgOutboxEvent("123456789",{...msg,message:"Edited"},now).eventKey,e.eventKey);
});
test("refuse unresolved/mutable channel identity and malformed messages",()=>{
  for(const peer of [null,"@channel","somechannel","0"," 123","-0","+100123"]){
    assert.throws(()=>buildTgOutboxEvent(peer,msg,now),/PEER_UNRESOLVED/);
  }
  assert.throws(()=>buildTgOutboxEvent("123",{...msg,id:0},now),/Invalid Telegram message/);
  assert.throws(()=>buildTgOutboxEvent("123",{...msg,id:1,message:undefined},now),/Invalid Telegram message/);
});
test("delete envelope preserves origin without fabricating timeline publication",()=>{
  const e=buildTgDeletionOutboxEvent("123456789",42,now);
  const payload=e.payload as {registryEvent:{eventKind:string;evidenceRef:{sourceId:string}}};
  assert.equal(e.eventKind,"message_deleted");
  assert.equal(payload.registryEvent.evidenceRef.sourceId,"tg:message:123456789:42");
  assert.ok(!Object.hasOwn(e.payload,"timelineEvent"));
  assert.notEqual(buildTgDeletionOutboxEvent("123456789",42,new Date("2026-10-18T01:30:01Z")).eventKey,e.eventKey);
  assert.equal(buildTgDeletionOutboxEvent("123456789",42,now,"20261018013000123456").eventKey,
    buildTgDeletionOutboxEvent("123456789",42,new Date("2026-10-18T01:30:59Z"),"20261018013000123456").eventKey);
  assert.throws(()=>buildTgDeletionOutboxEvent(null,42,now),/PEER_UNRESOLVED/);
});

test("canonical negative Telegram channel peer ID survives publication and soft-delete",()=>{
  const peer="-100123456789";
  const event=buildTgOutboxEvent(peer,msg,now);
  const registry=event.payload.registryEvent as {
    evidenceRef:{sourceId:string};entityRefs:{canonicalId:string}[];
  };
  assert.equal(registry.evidenceRef.sourceId,"tg:message:-100123456789:42");
  assert.equal(registry.entityRefs[0]?.canonicalId,"tg:source:-100123456789");
  const deleted=buildTgDeletionOutboxEvent(peer,42,now);
  assert.equal((deleted.payload.registryEvent as {
    evidenceRef:{sourceId:string}
  }).evidenceRef.sourceId,"tg:message:-100123456789:42");
});


test("Telegram outbox writer stamps created_at with the actual insert clock",async()=>{
  const old=process.env.TG_INTELLIGENCE_OUTBOX_ENABLED;
  const calls:{sql:string;params:unknown[]}[]=[];
  const tx={query:async(sql:string,params:unknown[]=[]):Promise<{rows:unknown[]}>=>{
    calls.push({sql,params});
    if(sql.includes("SELECT peer_id FROM tg_sources"))return {rows:[{peer_id:"123456789"}]};
    return {rows:[]};
  }} as any;
  try{
    process.env.TG_INTELLIGENCE_OUTBOX_ENABLED="true";
    await emitTgMessageOutbox(tx,"source-1",msg,now);
    const insert=calls.find(call=>call.sql.includes("INSERT INTO outbox_events"));
    assert.ok(insert);
    assert.match(insert!.sql,/created_at/);
    assert.match(insert!.sql,/clock_timestamp\(\)/,
      "TG created_at must be the source outbox insertion time, not transaction-start NOW()");
  }finally{
    if(old===undefined)delete process.env.TG_INTELLIGENCE_OUTBOX_ENABLED;
    else process.env.TG_INTELLIGENCE_OUTBOX_ENABLED=old;
  }
});


test("Telegram bot-score evidence requires stable author IDs and exports no profile data",()=>{
  const input={authorId:"123456789",botScore:0.73,modelVersion:"heuristic-v1",
    computedAt:now,evidenceCount:24};
  const event=buildTgAuthorBotScoreOutboxEvent(input);
  assert.equal(event.eventKind,"social_metric_observed");
  assert.equal(event.schemaVersion,"social-metric-v1");
  assert.equal(event.eventKey,(event.payload.observation as {observationId:string}).observationId);
  const observation=event.payload.observation as Record<string,unknown>;
  assert.equal(observation.sourceSystem,"tg");
  assert.equal(observation.metric,"bot_ratio");
  assert.equal(observation.scope,"author_lifetime");
  assert.equal(observation.subjectRef,"tg:author:123456789");
  assert.equal(observation.valueKind,"probability");
  assert.equal(observation.value,0.73);
  assert.equal(observation.modelId,"tg-author-bot-score");
  assert.equal(observation.coverageStatus,"unknown");
  assert.equal(observation.evidenceCount,24);
  assert.equal(observation.windowStart,null);
  assert.equal(observation.windowEnd,null);
  assert.doesNotMatch(JSON.stringify(event),/handle|username|features|text|password/i);
  assert.throws(()=>buildTgAuthorBotScoreOutboxEvent({...input,authorId:"@alice"}),/Invalid Telegram author bot score/);
  assert.throws(()=>buildTgAuthorBotScoreOutboxEvent({...input,botScore:1.2}),/Invalid Telegram author bot score/);
  assert.throws(()=>buildTgAuthorBotScoreOutboxEvent({...input,evidenceCount:-1}),/Invalid Telegram author bot score/);
  assert.notEqual(
    buildTgAuthorBotScoreOutboxEvent({...input,botScore:0.74}).eventKey,
    event.eventKey,
  );
});

test("Telegram bot-score outbox emission is opt-in and uses source insert clock",async()=>{
  const old=process.env.TG_INTELLIGENCE_OUTBOX_ENABLED;
  const calls:{sql:string;params:unknown[]}[]=[];
  const tx={query:async(sql:string,params:unknown[]=[]):Promise<{rows:unknown[]}>=>{
    calls.push({sql,params});return {rows:[]};
  }} as any;
  try{
    delete process.env.TG_INTELLIGENCE_OUTBOX_ENABLED;
    assert.equal(await emitTgAuthorBotScoreOutbox(tx,{
      authorId:"123456789",botScore:0.5,modelVersion:"heuristic-v1",
      computedAt:now,evidenceCount:10,
    }),false);
    assert.equal(calls.length,0);
    process.env.TG_INTELLIGENCE_OUTBOX_ENABLED="true";
    assert.equal(await emitTgAuthorBotScoreOutbox(tx,{
      authorId:"123456789",botScore:0.5,modelVersion:"heuristic-v1",
      computedAt:now,evidenceCount:10,
    }),true);
    const insert=calls.find(call=>call.sql.includes("INSERT INTO outbox_events"));
    assert.ok(insert);
    assert.match(insert!.sql,/clock_timestamp\(\)/);
    assert.equal(insert!.params[1],"social_metric_observed");
    assert.equal(insert!.params[3],"social-metric-v1");
  }finally{
    if(old===undefined)delete process.env.TG_INTELLIGENCE_OUTBOX_ENABLED;
    else process.env.TG_INTELLIGENCE_OUTBOX_ENABLED=old;
  }
});
