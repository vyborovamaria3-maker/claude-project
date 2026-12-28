import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyTelegramTimeline, telegramArchiveWarning } from "../lib/trade/telegram-source-state.mjs";
const response = { mentions: 0, platforms: {}, origin: null, timeline: [], meta: { telegramCollector: { configured: false, session_configured: false, public_web_configured: false, running: false } } };
test("actual local empty/unconfigured response is not a scored social source", () => {
  const x = classifyTelegramTimeline(response);
  assert.equal(x.status, "stored_empty"); assert.equal(x.collectorConfigured, false);
  assert.equal(x.timeline, null); assert.match(telegramArchiveWarning(x), /в этой выборке нет сохранённых упоминаний/); assert.doesNotMatch(telegramArchiveWarning(x), /сборщик не настроен|сборщик не подключён/i);
});
test("configured empty archive remains partial observation, not absence", () => {
  const x=classifyTelegramTimeline({...response,meta:{telegramCollector:{configured:true,running:true}}});
  assert.equal(x.status,"stored_empty");assert.equal(x.collectorConfigured,true);assert.equal(x.timeline,null);assert.match(telegramArchiveWarning(x),/не результат поиска по публичным каналам/);
});
test("transport failure distinct from empty archive", () => {
  for(const v of [null,undefined,{}, {mentions:-1,timeline:[]}]) {const x=classifyTelegramTimeline(v);assert.equal(x.status,"unavailable");assert.equal(x.timeline,null);}
});
test("stored records preserved, never claim live completeness",()=>{
  const data={...response,mentions:1,timeline:[{platform:"telegram",text:"public record",occurred_at:"2026-01-01T00:00:00Z"}]};
  const x=classifyTelegramTimeline(data);assert.equal(x.status,"stored_records");assert.equal(x.timeline,data);assert.match(telegramArchiveWarning(x),/показаны ранее сохранённые записи/);
});
test("nonzero summary with no retained records never invents sample",()=>{
  const x=classifyTelegramTimeline({...response,mentions:2});assert.equal(x.status,"stored_no_rows");assert.equal(x.timeline,null);
});
test("archive flags are background-only and tri-state", () => {
  for (const flags of [{configured:false}, {configured:false,session_configured:"false",public_web_configured:false}, {}]) {
    const x=classifyTelegramTimeline({...response,meta:{telegramCollector:flags}});
    assert.equal(x.collectorConfigured,null); assert.equal(x.status,"stored_empty");
  }
  assert.equal(telegramArchiveWarning(classifyTelegramTimeline(response)),
               telegramArchiveWarning(classifyTelegramTimeline({...response,meta:{telegramCollector:{configured:true,running:true}}})));
});
test("wrong platform or impossible returned row counts are not Telegram evidence", () => {
  for(const rows of [[{platform:"x"}],[{platform:"telegram"},{platform:"telegram"}],[null]]) {
    assert.equal(classifyTelegramTimeline({...response,mentions:1,timeline:rows}).status,"unavailable");
  }
});
