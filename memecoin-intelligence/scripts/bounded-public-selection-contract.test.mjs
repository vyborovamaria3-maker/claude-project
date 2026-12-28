import test from 'node:test';
import assert from 'node:assert/strict';
import {readPublicScope,rankableScope} from '../dist/src/server/telegram-ai/bounded-public-highlights.js';
import {decodeHighlights,renderHighlights,makeHighlightPrompt} from '../dist/src/server/telegram-ai/partial-chain-highlights.js';
const PUBLIC_KEY='local.public.selection.v1';
const scoped={v:1,tg:{state:'checked_subset',checked:1,configured:1,matches:0},x:{state:'unavailable',exact:null,context:null,other:null,truncated:null}};
const feat=v=>({key:PUBLIC_KEY,missing:false,source:'derived',value:JSON.stringify(v)});
test('metadata must be route-reserved and typed: reject fabricated counts, extra text, counter > cap',()=>{assert.deepEqual(readPublicScope([feat(scoped)]),scoped);for(const edit of [v=>v.x.exact=0,v=>v.x.text='raw',v=>v.tg.matches=6,v=>v.tg.checked=0,v=>v.tg.state='all_verified',v=>v.x=null]){const v=structuredClone(scoped);edit(v);if(v.x===null){v.tg=null;}assert.throws(()=>readPublicScope([feat(v)]));}});
test('provider never invents source types or writes model prose; distinguishes unavailable vs zero',()=>{assert.deepEqual(rankableScope(scoped),['telegram_scope','x_archive_scope']);assert.throws(()=>decodeHighlights('{"highlights":["telegram_scope"]}'));assert.throws(()=>decodeHighlights('{"highlights":["all_x_positive"]}',scoped));const f={rows:3,page:10,versions:0,unsupported:3,sol:0,other:0,malformed:0,more:false,publicScope:scoped};const v=renderHighlights(f,['telegram_scope']);assert.match(v.summary,/не ноль упоминаний/);assert.match(v.summary,/не всего Telegram/);assert(!JSON.stringify(makeHighlightPrompt(f)).includes('https://'));assert.equal(readPublicScope([]),null);});
