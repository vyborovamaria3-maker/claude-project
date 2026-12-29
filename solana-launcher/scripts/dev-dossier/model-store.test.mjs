import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {readDossierInputs} from '../../lib/trade/dev-dossier-store.ts';
import {dossierRequest,boundedReader} from '../../lib/trade/dev-dossier-request.ts';
import {HOUR,DAY,noContext,summarizeDossier} from '../../lib/trade/dev-dossier-model.ts';
import {chooseLink,fromReceipt,portalEvent,portalMigration} from '../../lib/trade/dev-dossier-evidence.ts';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const b58=(bytes)=>{const a='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';let n=BigInt('0x'+bytes.toString('hex')),s='';while(n){s=a[Number(n%58n)]+s;n/=58n;}for(const x of bytes){if(x)break;s='1'+s;}return s;};
const key=n=>b58(Buffer.alloc(32,n)),sig=n=>b58(Buffer.alloc(64,n));
const mint=key(60),creator=key(61),relayer=key(62),H=HOUR,D=DAY, A=Date.UTC(2026,0,1,6),NOW=A+120*D;
const link=(m,t,cs=creator,signature=sig(4))=>({mint:m,creator:cs,createdAtMs:t,observedAtMs:t==null?null:t+1,source:'saved-create-event',evidence:'verified',reference:signature,symbol:'TOK'});
const frame=(m,t,price,cap=null,liq=null)=>({mint:m,atMs:t,priceUsd:price,marketCapUsd:cap,liquidityUsd:liq});
const lot=(n,ret=20,t=A+n*D)=>{const m=key(n);return{link:link(m,t),frames:[frame(m,t+2,1,10,20),frame(m,t+H,1.05,15),frame(m,t+D,1+ret/100,30)],migration:null,context:noContext()};};
const input=(lots,extras={})=>({mint,now:NOW,current:link(mint,NOW-D),candidateMints:lots.map(x=>x.link.mint),lots,narrativeRows:[],hasNarratives:false,hasArchive:true,capped:false,...extras});
const pump='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const tx=(m,c,s,t)=>({signature:s,timestamp:t==null?null:t/1000,slot:123,transactionError:null,source:'PUMP_FUN',type:'CREATE',feePayer:relayer,
  instructions:[{programId:pump,parsed:{type:'create',info:{mint:m,creator:c}}}]});
const savedTx=(db,kind,addr,item,observed=NOW)=>{const buf=Buffer.from(JSON.stringify(item)),hash=createHash('sha256').update(buf).digest('hex');
 db.prepare('INSERT OR REPLACE INTO chain_seed_events VALUES (?,?,?,?,?,?,?,?,?)').run(kind,addr,item.signature,item.timestamp,item.slot,gzipSync(buf),buf.length,observed,hash);};
const idx=(db,m,c,s,t)=>db.prepare('INSERT INTO chain_pumpfun_creator_launches VALUES(?,?,?,?,?,?,?,?)').run('seed-token:'+mint,c,m,s,123,t==null?0:t/1000,'helius_enhanced_pump_fun_create_instruction',JSON.stringify({programId:pump,transactionSource:'PUMP_FUN',transactionType:'CREATE'}));
const schema=`
CREATE TABLE dev_tokens(mint TEXT, creator TEXT, symbol TEXT, last_updated_at INTEGER, created_at INTEGER,PRIMARY KEY(mint,creator));
CREATE INDEX idx_dev_tokens_creator ON dev_tokens(creator);
CREATE TABLE chain_pumpfun_creator_launches(scope_id TEXT,creator TEXT,mint TEXT,signature TEXT,slot INTEGER,timestamp INTEGER,evidence_source TEXT,evidence_json TEXT,PRIMARY KEY(scope_id,creator,mint));
CREATE INDEX idx_chain_pumpfun_launch_creator ON chain_pumpfun_creator_launches(scope_id,creator,timestamp DESC);
CREATE TABLE chain_collection_scope_members(scope_id TEXT,kind TEXT,address TEXT,PRIMARY KEY(scope_id,kind,address));
CREATE TABLE chain_seed_events(kind TEXT,address TEXT,signature TEXT,block_time INTEGER,slot INTEGER,payload_gzip BLOB,payload_bytes INTEGER,observed_at INTEGER,payload_hash TEXT,PRIMARY KEY(kind,address,signature));
CREATE INDEX idx_chain_seed_events_latest ON chain_seed_events(kind,address,block_time DESC);
CREATE TABLE market_events(mint TEXT,source TEXT,kind TEXT,trader TEXT,tx_type TEXT,event_id TEXT,observed_at INTEGER,payload_json TEXT);
CREATE INDEX idx_market_events_mint_time ON market_events(mint,observed_at DESC);
CREATE INDEX idx_market_events_migration_mint ON market_events(mint) WHERE kind='migration' AND mint IS NOT NULL;
CREATE TABLE chain_temporal_snapshots(mint TEXT,observed_at INTEGER,payload TEXT,PRIMARY KEY(mint,observed_at));`;
const db=()=>{const d=new DatabaseSync(':memory:');d.exec(schema);return d;};
test('no legacy creator inference: verified admission requires the requested mint and explicit creator field, successful receipt, known timestamp not guessed',()=>{
 const s=sig(5),v=tx(mint,creator,s,A);
 assert.equal(fromReceipt(v,mint,creator,null,A,NOW).creator,creator);
 for(const bad of [{...v,transactionError:{}},{...v,source:'PUMP_SWAP'},{...v,type:'TRANSFER'},tx(key(7),creator,s,A),tx(mint,relayer,s,A),
 {...v,instructions:[{programId:pump,parsed:{type:'create',info:{mint,owner:creator,user:creator}}}]},
 {...v,instructions:[{programId:pump,parsed:{type:'buy',info:{mint,creator}}}]}])assert.equal(fromReceipt(bad,mint,creator,null,A,NOW),null);
 assert.equal(fromReceipt({...v,timestamp:0},mint,creator,null,A,NOW).createdAtMs,null);
 assert.equal(chooseLink([link(mint,A),link(mint,A,relayer,sig(9))],mint),null);
});
test('PumpPortal receiver time and traderPublicKey never become verified creation, pooled trade is not a migration',()=>{
 const r={mint,kind:'launch',source:'pumpportal',tx_type:'create',trader:relayer,event_id:'launch:'+mint+':'+sig(5)+':create',observed_at:NOW,
   js:JSON.stringify({txType:'create',mint,signature:sig(5),traderPublicKey:relayer,blockTime:A/1000})};
 const v=portalEvent(r,mint,NOW);assert.equal(v.evidence,'observed');assert.equal(v.createdAtMs,null);assert.equal(v.observedAtMs,NOW);
 const nonsense={...r,kind:'migration',tx_type:'buy',js:JSON.stringify({txType:'buy',mint,pool:'pool',signature:sig(5)} )};assert.equal(portalMigration(nonsense,mint,NOW),null);
});
test('SQLite real read-only entry: current excluded; exact held source + USD windows; unsigned legacy/corrupt proof unknown, cached route never updates DB',async()=>{
 const folder=mkdtempSync(join(tmpdir(),'dev-readonly-fixture-')),file=join(folder,'history.db'), d=new DatabaseSync(file);d.exec(schema);
 try{const m=key(2),u=key(3),wrong=key(4);idx(d,mint,creator,sig(8),NOW-D);savedTx(d,'token',mint,tx(mint,creator,sig(8),NOW-D));
 idx(d,m,creator,sig(9),A);savedTx(d,'creator',creator,tx(m,creator,sig(9),A));
 idx(d,u,creator,sig(10),A+D);idx(d,wrong,creator,sig(11),A+2*D);savedTx(d,'token',wrong,tx(wrong,relayer,sig(11),A+2*D));
 for(const k of [m,u,wrong])d.prepare('INSERT INTO dev_tokens VALUES(?,?,?,?,?)').run(k,creator,'TOK',NOW,A/1000);
 for(const [tm,px] of [[A,1],[A+H,.75],[A+D,1.5]])d.prepare('INSERT INTO chain_temporal_snapshots VALUES(?,?,?)').run(m,tm,JSON.stringify({schemaVersion:1,observedAt:tm,priceUsd:px,liquidityUsd:4,marketCapUsd:100*px}));
 // No connections to the real DB, no getDb()/schema init, no RPC. Same request function as the Next route.
 d.close();const before=createHash('sha256').update(readFileSync(file)).digest('hex'), ro=new DatabaseSync(file,{readOnly:true});
 const request=new Request('https://localhost/api/trade/dev-history?mint='+mint+'&view=dossier',{headers:{'Sec-Fetch-Site':'same-origin'}});
 try{const out=await dossierRequest(request,{authorize:async()=>null,allow:()=>true,read:async k=>summarizeDossier(readDossierInputs(ro,ro,k,NOW,noContext))});
 assert.equal(out.status,200);assert.match(out.headers.get('cache-control'),/no-store/);const v=await out.json();
 assert.equal(v.creator.address,creator);assert.equal(v.coverage.candidates,3);assert.equal(v.coverage.verified,1);assert.equal(v.coverage.unverified,2);
 assert.equal(v.launches[0].mint,m);assert.equal(v.launches[0].return1hPct,-25);assert.equal(v.launches[0].return24hPct,50);assert.equal(v.launches[0].observedPeakCapUsd,150);
 assert.equal(v.status,'partial');assert.equal(JSON.stringify(v).includes('payload_gzip'),false);}finally{ro.close();}
 assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),before);
 }finally{if(d.isOpen)d.close();rmSync(folder,{recursive:true,force:true});}
});
test('inactive legacy dev_tokens does not run other-wallet history or silently become verified',()=>{
 const d=db();try{d.prepare('INSERT INTO dev_tokens VALUES(?,?,?,?,?)').run(mint,relayer,'M',NOW,A/1000);
 const v=summarizeDossier(readDossierInputs(d,d,mint,NOW,()=>assert.fail()));assert.equal(v.creator.evidence,'heuristic');assert.equal(v.launches.length,0);
 assert.equal(v.coverage.known24h,0);assert.equal(v.baseline.returns24h.median,null);}finally{d.close();}
});
test('canonical signatures and corpus exclusion: wrong creator, same mint duplicates, conflicting proofs, source unavailable',()=>{
 const a=lot(1),b=lot(2);const v=summarizeDossier(input([a,a,{...a,link:{...a.link,mint}}, {...b,link:{...b.link,creator:relayer}}, { ...b,link:{...b.link,evidence:'heuristic'}}]));
 assert.equal(v.coverage.verified,1);const c=summarizeDossier(input([a,{...a,link:{...a.link,reference:sig(12)}}]));assert.equal(c.coverage.verified,0);
 assert.equal(summarizeDossier(input([],{current:null,hasArchive:false})).status,'unavailable');
});
test('price horizon censoring, late price/labels, same-mint join, unknown ATH not zero',()=>{
 const t=NOW-D-4*H, a=lot(2,20,t);a.frames=[frame(a.link.mint,t,1),frame(a.link.mint,t+H-1,2),frame(key(7),t+H,9),frame(a.link.mint,t+H+16*60_000,4),frame(a.link.mint,t+D,30)];
 const v=summarizeDossier(input([a],{narrativeRows:[{mint:a.link.mint,label:'cat',postedAtMs:t+30_000,classifiedAtMs:t+16*60_000,confidence:.95,source:'tg-keyword-v1',reference:null}]}));
 assert.equal(v.coverage.mature1h,1);assert.equal(v.coverage.known1h,0);assert.equal(v.coverage.mature24h,0);assert.equal(v.coverage.known24h,0);
 assert.equal(v.launches[0].narrative,null);assert.equal(v.launches[0].observedPeakCapUsd,null);assert.equal(v.launches[0].active24h,null);
});
test('UTC bins carry individual n, maturity, quantiles, raw denominator, fixed baseline and small-n suppression',()=>{
 const at=Date.UTC(2026,0,5,11,59),lots=Array.from({length:11},(_,n)=>lot(n+1,n<8?30:-25,at+n*7*D)); // Mondays, 06–12 UTC.
 lots[10].frames.pop();lots.push(lot(23,200,at+H));
 const v=summarizeDossier(input(lots));const b=v.timeBins.find(x=>x.weekdayUtc===1&&x.hourFromUtc===6);const little=v.timeBins.find(x=>x.weekdayUtc===1&&x.hourFromUtc===12);
 assert.equal(v.timeBins.length,28);assert.equal(b.total,11);assert.equal(b.known24h,10);assert.equal(b.up,8);assert.equal(b.down,2);assert.equal(b.returns24h.median,30);assert.equal(b.strength,'larger-sample');assert.equal(b.baselineMedian24h,v.baseline.returns24h.median);
 assert.equal(little.known24h,1);assert.equal(little.returns24h.median,null);assert.equal(little.riseInterval95Pct,null);assert.ok(b.riseInterval95Pct[0]<80&&b.riseInterval95Pct[1]>80);
});
test('one early exact-mint historical label, no lookahead, no duplicate votes; missing follows unknown not loss',()=>{
 const a=lot(2),m=a.link.mint,t=a.link.createdAtMs, z={mint:m,label:'cat',postedAtMs:t,classifiedAtMs:t+10_000,confidence:.71,source:'tg-keyword-v1',reference:null};
 const v=summarizeDossier(input([a],{hasNarratives:true,narrativeRows:[z,z,{...z,label:'frog',confidence:.63},{...z,label:'dog',confidence:.95,classifiedAtMs:t+16*60_000},{...z,label:'gaming',confidence:.95,mint:key(9)}]}));
 assert.equal(v.launches[0].narrative,'cat');assert.equal(v.narratives.length,1);assert.equal(v.narratives[0].total,1);
});
test('creator sales/early recurrent wallets/funding require attribution; active24h requires observed trade there',()=>{
 const a=lot(2,25), b=lot(3,-30),m=a.link.mint,t=a.link.createdAtMs;
 a.context={...noContext(),buys:[{wallet:relayer,signature:sig(4),atMs:t+12}],sells:[{wallet:creator,signature:sig(5),atMs:t+10*60_000},{wallet:relayer,signature:sig(7),atMs:t+D+60_000}],funding:[{mint:m,from:key(7),to:creator,signature:sig(9),amountSol:2,atMs:t-6000}]};
 b.context={...noContext(),buys:[{wallet:relayer,signature:sig(8),atMs:b.link.createdAtMs+60}],sells:[{wallet:key(7),signature:sig(9),atMs:b.link.createdAtMs+20}]};
 const v=summarizeDossier(input([a,b]));const pos=v.launches.find(x=>x.mint===m), neg=v.launches.find(x=>x.mint===b.link.mint);
 assert.equal(pos.earlySell,true);assert.equal(pos.firstObservedSellMinutes,10);assert.equal(pos.active24h,true);assert.equal(neg.earlySell,null);assert.equal(neg.active24h,null);
 assert.deepEqual(v.recurringBuyers,[{wallet:relayer,launches:2}]);assert.equal(v.funding.length,1);
 assert.deepEqual(v.cases.map(c=>c.outcome),['growth','decline']);const ev=v.cases[0].events;assert.equal(ev[0].kind,'funding');assert.deepEqual(ev.map(x=>x.atMs),ev.map(x=>x.atMs).sort((a,b)=>a-b));assert.ok(v.limits.some(x=>x.includes('не устанавливают причину')));
});
test('unknown creation time remains in inventory, not UTC or cohort denominators; issued timestamps are not ATH',()=>{
 const a=lot(9);a.link.createdAtMs=null;a.frames.push(frame(a.link.mint,A,10,10000));const v=summarizeDossier(input([a]));
 assert.equal(v.coverage.verified,1);assert.equal(v.coverage.timed,0);assert.equal(v.timeBins.reduce((a,b)=>a+b.total,0),0);assert.equal(v.launches[0].observedPeakCapUsd,null);
});
test('privacy/auth/subscription before any archive: same-site/cross-site, duplicate params, refresh, rate limit, invalid canonical mint and errors',async()=>{
 const base='https://localhost/api/trade/dev-history?mint='+mint+'&view=dossier';
 const services={authorize:async()=>null,allow:()=>true,read:()=>assert.fail('forbidden DB read')};
 for(const [url,headers,override,code] of [[base,{}, {authorize:async()=>new Response('auth',{status:401})},401],[base,{}, {authorize:async()=>new Response('subscription',{status:403})},403],
 [base,{'Sec-Fetch-Site':'same-site'},{},403],[base,{origin:'https://outside.example'},{},403],[base+'&creator='+creator,{},{},400],[base+'&refresh=1',{},{},400],[base+'&view=other',{},{},400],
 [base.replace(mint,'111111111111111111111111111111111'),{},{},400],[base,{}, {allow:()=>false},429],[base,{}, {read:()=>{throw Error('SECRET');}},503]]){
 const out=await dossierRequest(new Request(url,{headers}),{...services,...override});assert.equal(out.status,code);assert.ok(!((await out.text()).includes('SECRET')));}
});
const archiveFixture=(name)=>JSON.parse(readFileSync(new URL('../fixtures/alchemy-'+name+'-create-v2.json',import.meta.url),'utf8'));
const mundo='DSARkkwtiLGmPYgQQjYNommoUCkVjPHLXXgUsFKwzSNU',operator='ioH8AXUJyzNKzJ9tYu93XpZDHTrkjogLcSxMFoofAWy';
const gracias='LURCbaJ4ejcbyVNUAUcKGzpvEnmSGBaEATq6g1Qpump',mbc='5dBB7trtJaHKrRhnDzPrbmZny3QJNeEGVMaBSBa8pump';
const FUTURE=Date.UTC(2026,11,30);
test('two actual archived Alchemy receipts: creator can differ from launcher; raw primary signature, slot and exact mint bound',()=>{
 for(const [name,m,who] of [['gracias',gracias,mundo],['mbc',mbc,operator]]){
  const receipt=archiveFixture(name),l=fromReceipt(receipt,m,null,null,FUTURE-1,FUTURE);assert.equal(l.creator,who);
  assert.equal(l.createdAtMs,receipt.raw.blockTime*1000);assert.equal(l.reference,receipt.raw.transaction.signatures[0]);assert.equal(l.evidence,'verified');
  assert.equal(fromReceipt(receipt,m,who===operator?mundo:operator,null,FUTURE,FUTURE),null);
  assert.equal(fromReceipt({...receipt,signature:sig(24)},m,who,null,FUTURE,FUTURE),null);
  assert.equal(fromReceipt({...receipt,slot:receipt.slot+1},m,who,null,FUTURE,FUTURE),null);
  assert.equal(fromReceipt({...receipt,raw:{...receipt.raw,meta:{...receipt.raw.meta,err:{InstructionError:[0,'Custom']}}}},m,who,null,FUTURE,FUTURE),null);
  assert.equal(fromReceipt({...receipt,timestamp:receipt.timestamp+1},m,who,null,FUTURE,FUTURE).createdAtMs,null);
  assert.equal(fromReceipt(receipt,mint,who,null,FUTURE,FUTURE),null);
 }
});
test('genuine signed history in actual archive schema: outside current launch creator cohort remains excluded',()=>{
 const d=db();try{const old=archiveFixture('gracias'),wrong=archiveFixture('mbc');const now=FUTURE,when=now-D;
 idx(d,mint,mundo,sig(42),when);savedTx(d,'token',mint,tx(mint,mundo,sig(42),when),now);
 for(const [r,m] of [[old,gracias],[wrong,mbc]]){
  d.prepare('INSERT INTO chain_pumpfun_creator_launches VALUES(?,?,?,?,?,?,?,?)').run('seed-token:'+mint,mundo,m,r.signature,r.slot,r.timestamp,'alchemy_raw_pump_fun_create_v2_and_event',
   JSON.stringify({programId:pump,instructionName:'create_v2',eventCreator:mundo}));
  savedTx(d,'creator',mundo,r,now);
 }
 const v=summarizeDossier(readDossierInputs(d,d,mint,now,noContext));assert.equal(v.creator.address,mundo);
 assert.deepEqual(v.launches.map(x=>x.mint),[gracias]);assert.equal(v.coverage.unverified,1);assert.equal(v.launches[0].createdAtMs,old.timestamp*1000);
 assert.equal(v.launches[0].return24hPct,null);assert.equal(v.launches[0].observedPeakCapUsd,null);
 }finally{d.close();}
});
test('conflicting or corrupted active duplicate revision prevents a strong proof from another archive target being promoted',()=>{
 for(const mode of ['bad-payload-hash','different-signer','new-failed','contradictory-slot','contradictory-time']){
  const d=db();try{const t=NOW-D,r=tx(mint,creator,sig(8),t);
    idx(d,mint,creator,r.signature,t);savedTx(d,'token',mint,r);
    savedTx(d,'creator',creator,mode==='different-signer'?tx(mint,relayer,r.signature,t):mode==='new-failed'?{...r,transactionError:'failed'}:r);
    if(mode==='bad-payload-hash')d.prepare("UPDATE chain_seed_events SET payload_hash='bad' WHERE kind='creator'").run();
    if(mode==='contradictory-slot')d.prepare("UPDATE chain_seed_events SET slot=777 WHERE kind='creator'").run();
    if(mode==='contradictory-time')d.prepare("UPDATE chain_seed_events SET block_time=block_time+1 WHERE kind='creator'").run();
    const v=summarizeDossier(readDossierInputs(d,d,mint,NOW,noContext));
    assert.notEqual(v.creator.evidence,'verified',mode);assert.equal(v.coverage.verified,0,mode);
  }finally{d.close();}
 }
 assert.equal(chooseLink([link(mint,null),link(mint,A),link(mint,A+1)],mint),null);
});

test('cache coalesces the same mint, bounds concurrent builds, expires and never elevates a denial on cache hit',async()=>{
 const v=summarizeDossier(input([],{current:null,hasArchive:false}));let now=0,calls=0;
 let release;const barrier=new Promise(r=>release=r);
 const get=boundedReader(async m=>{calls++;await barrier;return {...v,mint:m};},()=>now);
 const a=get(mint),b=get(mint),other=get(key(4));await assert.rejects(get(key(5)),/busy/);release();
 const [first,duplicate]=await Promise.all([a,b,other]);assert.equal(first,duplicate);assert.equal(calls,2);
 now=4999;assert.equal(await get(mint),first);
 const r=await dossierRequest(new Request('https://localhost/api/trade/dev-history?mint='+mint+'&view=dossier'),{authorize:async()=>new Response(null,{status:403}),allow:()=>true,read:get});assert.equal(r.status,403);assert.equal(calls,2);
 now=5000;assert.notEqual(await get(mint),first);assert.equal(calls,3);
});
test('confirmed but undated origin remains listed as undated, excluded from all prior comparison denominators',()=>{
 const a=lot(1),undated=lot(2);undated.link.createdAtMs=null;
 const v=summarizeDossier(input([a,undated]));assert.equal(v.coverage.verified,2);assert.equal(v.coverage.timed,1);
 assert.equal(v.baseline.total,1);assert.equal(v.narratives.reduce((s,n)=>s+n.total,0),1);assert.equal(v.timeBins.reduce((s,n)=>s+n.total,0),1);
 assert.equal(v.launches.find(x=>x.mint===undated.link.mint).return24hPct,null);
});
