import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { normalizeFullTransaction } from "../blockchain-alchemy-provider.cjs";
import { readLaunchContext } from "../../lib/trade/dev-dossier-context.ts";

const fixture=JSON.parse(readFileSync(new URL("../fixtures/alchemy-saved-swaps.json",import.meta.url),"utf8"));
const mint="DWvZqqQKR2GejFVoc2Vcywg2GKLkdTqpCzWhZ2sKpump";
const creator="2Z6iGHiHxNeH1YUDtmJdGyvgTAJdfdQECwYDRUY8trDt";
const from="QveyMpvkws5YohyhQfCEb2ppjwP5e9TfRyqYKnV9kRN";
const outsideMint="So11111111111111111111111111111111111111112";
const first=fixture.find(x=>x.blockTime===1779530600);
const launch=(first.blockTime-60)*1000;
const cutoff=launch+24*60*60*1000;
const sys="11111111111111111111111111111111";
const b58=(bytes)=>{const a="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";let n=BigInt("0x"+Buffer.from(bytes).toString("hex")),s="";while(n){s=a[Number(n%58n)]+s;n/=58n;}for(const x of bytes){if(x)break;s="1"+s;}return s;};
const sig=n=>b58(Buffer.alloc(64,n));
function archive(){
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE chain_seed_events(kind TEXT,address TEXT,signature TEXT,block_time INTEGER,slot INTEGER,payload_gzip BLOB,payload_bytes INTEGER,payload_hash TEXT,PRIMARY KEY(kind,address,signature)); CREATE INDEX idx_chain_seed_events_latest ON chain_seed_events(kind,address,block_time DESC)");
  return db;
}
function add(db,raw,kind="token",address=mint,custom={}){
  const payload=normalizeFullTransaction(raw);
  assert.ok(payload);
  const bytes=Buffer.from(JSON.stringify({...payload,...custom.payload}));
  const hash=createHash("sha256").update(bytes).digest("hex");
  db.prepare("INSERT INTO chain_seed_events VALUES(?,?,?,?,?,?,?,?)").run(
    kind,address,custom.signature??payload.signature,custom.blockTime??payload.timestamp,
    payload.slot,custom.gzip??gzipSync(bytes),custom.bytes??bytes.length,custom.hash??hash
  );
}
function fund(n=9,when=launch/1000-60){
  return {slot:421613000,blockTime:when,transaction:{signatures:[sig(n)],message:{
    accountKeys:[{pubkey:from,signer:true},{pubkey:creator,signer:false}],
    instructions:[{programId:sys,parsed:{type:"transfer",info:{source:from,destination:creator,lamports:2_000_000_000}}}]}},
    meta:{err:null,preTokenBalances:[],postTokenBalances:[],fee:5000,preBalances:[3_000_000_000,1],postBalances:[999_995_000,2_000_000_001]}}
}
const capture=(body)=>{const db=archive();try{return body(db)}finally{db.close()}};
const read=(db,budget)=>readLaunchContext(db,mint,creator,launch,cutoff,budget);
test("real finalized saved Pump swaps decode at same-mint signed owner; duplicates do not inflate sample",()=>capture(db=>{
  for(const raw of fixture)add(db,raw);
  add(db,first,"wallet",creator);
  db.exec("PRAGMA query_only=ON");
  const x=read(db);
  assert.equal(x.buys.length,5);assert.equal(x.sells.length,5);
  assert.equal(x.sells[0].wallet,creator);
  assert.equal(x.sells[0].atMs,launch+60_000);
  assert.equal(x.earlyWindowComplete,false);
  assert.equal(x.priorMarketVolumeUsd,null);
}));
test("unsigned, failed, malformed, wrong signature, wrong mint and out-of-window rows are not creator sales",()=>capture(db=>{
  const variants=[
    v=>{v.transaction.message.accountKeys.forEach(k=>k.signer=false)},
    v=>{v.meta.err={custom:"failed"}},
    v=>{v.meta.logMessages=[]},
    v=>{v.transaction.signatures[0]="not-a-signature"},
    v=>{v.blockTime=launch/1000-1},
    v=>{v.blockTime=cutoff/1000+1},
  ];
  for(const [i,mutate] of variants.entries()){
    const raw=structuredClone(first);raw.transaction.signatures[0]=sig(i+20);mutate(raw);add(db,raw)
  }
  add(db,first,"token",outsideMint);
  assert.equal(read(db).sells.length,0);
}));
test("wrong exact-mint query cannot consume a stored row's unrelated sale",()=>capture(db=>{
  add(db,first,"token",outsideMint);
  const x=readLaunchContext(db,outsideMint,creator,launch,cutoff);
  assert.deepEqual(x.sells,[]);
}));
test("signed, prelaunch top-level native transfers are contextual facts; exclude unsigned, late and CPI transfers",()=>capture(db=>{
  const good=fund(), unsigned=fund(10);unsigned.transaction.message.accountKeys[0].signer=false;
  const late=fund(11,launch/1000+5), earlier=fund(12,launch/1000-86401);
  const cpi=fund(13);cpi.meta.innerInstructions=[{index:0,instructions:cpi.transaction.message.instructions}];cpi.transaction.message.instructions=[{programId:outsideMint}];
  const failed=fund(14);failed.meta.err={fail:true};
  const seed=fund(15);seed.transaction.message.instructions[0].parsed.type="transferWithSeed";
  for(const raw of [good,unsigned,late,earlier,cpi,failed,seed])add(db,raw,"creator",creator);
  add(db,good,"wallet",creator);
  const x=read(db);
  assert.equal(x.funding.length,1);
  assert.equal(x.funding[0].signature,good.transaction.signatures[0]);
  assert.equal(x.funding[0].from,from);assert.equal(x.funding[0].to,creator);assert.equal(x.funding[0].amountSol,2);
}));
test("conflicting raw copies do not create a false repeated fact",()=>capture(db=>{
  add(db,first);
  const changed=structuredClone(first);changed.meta.fee++;
  add(db,changed,"creator",creator);
  assert.deepEqual(read(db).sells,[]);
}));
test("hash mismatch/invalid gzip/oversize and provider spoof are excluded",()=>capture(db=>{
  for(const [i,custom] of [{hash:"0".repeat(64)},{gzip:Buffer.from("not gzip")},{bytes:1},{bytes:524289},{payload:{source:"helius"}}].entries()){
    const raw=structuredClone(first);raw.transaction.signatures[0]=sig(i+31);add(db,raw,"token",mint,custom);
  }
  assert.deepEqual(read(db).sells,[]);
}));
test("row and byte budgets shared across launches; zero sample never means complete",()=>capture(db=>{
  for(const raw of fixture)add(db,raw);
  const shared={remaining:1,remainingBytes:512*1024};
  const x=read(db,shared);
  assert.equal(shared.remaining,0);assert.equal(x.capped,true);assert.ok(x.sells.length+x.buys.length<=1);
  assert.equal(read(db,shared).capped,true);assert.equal(read(db,shared).buys.length,0);
  const small=read(db,{remaining:100,remainingBytes:1});
  assert.equal(small.capped,true);assert.equal(small.sells.length,0);assert.equal(small.earlyWindowComplete,false);
}));
test("missing index/table and malformed input are unavailable, never fallback-scanned, never inferred zeros",()=>{
  const db=new DatabaseSync(":memory:");
  try{const x=read(db);assert.deepEqual(x.sells,[]);assert.equal(x.earlyWindowComplete,false);assert.equal(x.priorMarketVolumeUsd,null);
    assert.deepEqual(readLaunchContext(db,"bad",creator,launch,cutoff).funding,[]);}
  finally{db.close();}
});

test("24h activity context inspects a separate +24..27h bounded window",()=>capture(db=>{
  add(db,first);
  const oldLaunch=first.blockTime*1000-25*60*60*1000;
  const x=readLaunchContext(db,mint,creator,oldLaunch,oldLaunch+27*60*60*1000);
  assert.equal(x.sells.length,1);assert.equal(x.sells[0].atMs,oldLaunch+25*60*60*1000);
  assert.deepEqual(readLaunchContext(db,mint,creator,oldLaunch,oldLaunch+24*60*60*1000).sells,[]);
}));
