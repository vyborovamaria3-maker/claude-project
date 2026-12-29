import test from 'node:test';
import assert from 'node:assert/strict';
import {
  narrativeConfig,narrativeWindows,readSavedNarrativeWindows,lookupSavedNarratives,SAVED_NARRATIVE_SQL
} from '../../lib/trade/dev-dossier-narratives.ts';

const mint = '2'.repeat(44);
const now = Date.parse('2026-12-29T15:00:00Z');
const launch = now - 60*60*1000;
const windows = narrativeWindows([{mint,createdAtMs:launch}],now);
const channels=[{peer:'7654321098',username:'fixture_public_channel'}];
const row=(extra={})=>({mint,label:'ai_agent',posted_at_ms:launch,
  classified_at_ms:launch+2000,confidence:0.71,...extra});
const env={
  DEV_DOSSIER_TG_READONLY_DATABASE_URL:'postgres://potapoff_dev_dossier_reader:placeholder@127.0.0.1:5432/archive',
  DEV_DOSSIER_TG_PUBLIC_CHANNELS:'7654321098:fixture_public_channel'
};
const get = (rows,w=windows)=>readSavedNarrativeWindows(async()=>({rows}),w,channels);

test('default disabled; no implicit privileged collector DSN', async()=>{
  assert.equal(narrativeConfig({TG_COLLECTOR_DATABASE_URL:env.DEV_DOSSIER_TG_READONLY_DATABASE_URL}),null);
  const old=process.env.DEV_DOSSIER_TG_READONLY_DATABASE_URL;
  delete process.env.DEV_DOSSIER_TG_READONLY_DATABASE_URL;
  try { assert.deepEqual(await lookupSavedNarratives([{mint,createdAtMs:launch}]),{available:false,rows:[]}) }
  finally { if(old!==undefined) process.env.DEV_DOSSIER_TG_READONLY_DATABASE_URL=old }
});
test('dedicated role, explicit pinned public pair, local-only host and no override parameters',()=>{
  assert.deepEqual(narrativeConfig(env)?.channels,channels);
  for(const dsn of [
    env.DEV_DOSSIER_TG_READONLY_DATABASE_URL.replace('127.0.0.1','example.com'),
    env.DEV_DOSSIER_TG_READONLY_DATABASE_URL.replace('potapoff_dev_dossier_reader','postgres'),
    env.DEV_DOSSIER_TG_READONLY_DATABASE_URL+'?host=example.com',
    env.DEV_DOSSIER_TG_READONLY_DATABASE_URL+'#anything'
  ]) assert.equal(narrativeConfig({...env,DEV_DOSSIER_TG_READONLY_DATABASE_URL:dsn}),null);
  for(const list of ['','@fixture_public_channel','7654321098:fixture_public_channel,7654321098:othersource','7654321098:fixture_public_channel,9876:fixture_public_channel','1234:+privatehash'])
    assert.equal(narrativeConfig({...env,DEV_DOSSIER_TG_PUBLIC_CHANNELS:list}),null);
});
test('invalid, future and duplicate launch entries cannot enlarge bounded input',()=>{
  assert.equal(narrativeWindows([{mint,createdAtMs:launch},{mint,createdAtMs:launch},{mint:'bad',createdAtMs:launch},{mint,createdAtMs:now+1}],now).length,1);
  assert.equal(narrativeWindows([{mint,createdAtMs:now-100}],now)[0].cutoff,now);
  const many=Array.from({length:300},(_,i)=>({mint:'2'.repeat(30)+i.toString(10).replace(/0/g,'A'),createdAtMs:launch}));
  assert.ok(narrativeWindows(many,now).length<=120);
});
test('parameterized SQL uses active exact mint mention and current pinned public channel; not later edited evidence',async()=>{
  const result=await readSavedNarrativeWindows(async(sql,args)=>{
    assert.equal(sql,SAVED_NARRATIVE_SQL);
    assert.deepEqual(args[0],[mint]);
    assert.deepEqual(args[3],['7654321098']);
    assert.deepEqual(args[4],['fixture_public_channel']);
    assert.match(sql,/tm\.mention_type='mint'/);
    assert.match(sql,/tm\.source_id=nm\.source_id AND tm\.message_id=nm\.message_id/);
    assert.match(sql,/tm\.resolution_status='confirmed'/);
    assert.match(sql,/tm\.orphaned=FALSE/);
    assert.match(sql,/m\.deleted_at IS NULL/);
    assert.match(sql,/m\.text ~ .*A-HJ-NP-Za-km-z/);
    assert.match(sql,/lower\(s\.current_username\)=allowed\.username/);
    assert.match(sql,/tm\.observed_at <= l\.cutoff_at/);
    assert.match(sql,/m\.edited_at <= nm\.analyzed_at/);
    assert.match(sql,/nm\.analyzed_at <= l\.cutoff_at/);
    assert.match(sql,/m\.collected_at <= nm\.analyzed_at/);
    assert.match(sql,/mention\.first_observed_at\)\)/);
    assert.match(sql,/DISTINCT ON \(n\.narrative_name\)/);
    assert.match(sql,/LIMIT 4/);
    return {rows:[row({text:'private fixture',source_id:1,message_id:2,reference:'private-url'})]};
  },windows,channels);
  assert.deepEqual(result,{available:true,rows:[{mint,label:'ai_agent',postedAtMs:launch,classifiedAtMs:launch+2000,confidence:.71,source:'tg-keyword-v1',reference:null}]});
});
test('no-lookahead, no unknown dates, wrong mint/label or insufficient confidence fail closed',async()=>{
  for(const bad of [
    {classified_at_ms:launch+15*60*1000+1},
    {posted_at_ms:launch-2000000000},
    {posted_at_ms:null},
    {classified_at_ms:launch-1},
    {confidence:.5},{confidence:NaN},{confidence:2},{label:'made_up'},{mint:'2'.repeat(32)}
  ]) assert.deepEqual(await get([row(bad)]),{available:false,rows:[]});
});
test('database unavailable, empty archive, and malformed duplicate/oversized rows differ',async()=>{
  assert.deepEqual(await readSavedNarrativeWindows(async()=>{throw Error('do not reveal');},windows,channels),{available:false,rows:[]});
  assert.deepEqual(await get([]),{available:true,rows:[]});
  assert.deepEqual(await get([row(),row()]),{available:false,rows:[]});
  assert.deepEqual(await get(new Array(5).fill(row())),{available:false,rows:[]});
});

test('PG microseconds round conservatively only after raw horizon validation',async()=>{
  const result=await get([row({posted_at_ms:launch+0.125,classified_at_ms:launch+1.625})]);
  assert.equal(result.available,true);
  assert.equal(result.rows[0].postedAtMs,launch);
  assert.equal(result.rows[0].classifiedAtMs,launch+2);
  assert.equal((await get([row({classified_at_ms:windows[0].cutoff+0.125})])).available,false);
  assert.equal((await get([row({classified_at_ms:windows[0].cutoff-0.125})])).rows[0].classifiedAtMs,windows[0].cutoff);
});
