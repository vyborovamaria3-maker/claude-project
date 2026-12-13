import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { mkdtempSync,readFileSync,rmSync,existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import forensic from "../../solana-launcher/scripts/blockchain-forensics.cjs";
import { walletHtml } from "../scripts/wallet-html.mjs";
import { readWalletEvidence } from "../scripts/wallet-evidence.mjs";
import { parseWalletArgs,localWalletReport } from "../scripts/wallet-report.mjs";
import { collectCohort,summarizeWallets } from "../dist/wallet-research.js";

const key = c=>"1".repeat(31)+c;
const sig = c=>"1".repeat(63)+c;
const mint=key("A"), dev=key("B"), buyer=key("C"), other=key("D"), sender=key("E");
const start=1700000000, now=start+86400;
const options={now,limit:20};
const claims=[{creator:dev,created:start,origin:"dev_tokens"}];
const buy=(wallet,delta,c="2")=>({wallet,at:start+delta,signature:sig(c),tokens:10,side:"buy",leg:0});
const payment=(wallet,from,delta,c)=>({wallet,counterparty:from,kind:"sol_transfer_in",
  at:start+delta,signature:sig(c),mint:"So11111111111111111111111111111111111111112",quantity:1});

function tables(db) {
  db.exec(`
    CREATE TABLE dev_tokens(mint TEXT,creator TEXT,created_at INTEGER,PRIMARY KEY(mint,creator));
    CREATE TABLE dev_forensics_analyses(source_mint TEXT,creator TEXT);
    CREATE TABLE token_trades(mint TEXT,signature TEXT,trader TEXT,timestamp INTEGER,
      type TEXT,amount_tokens REAL,PRIMARY KEY(mint,signature));
    CREATE TABLE token_trade_fills(mint TEXT,signature TEXT,trader TEXT,timestamp INTEGER,
      type TEXT,amount_tokens REAL,leg_index INTEGER,PRIMARY KEY(mint,signature,leg_index));
  `);
  db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(mint,dev,start);
  db.prepare("INSERT INTO token_trades VALUES(?,?,?,?,?,?)").run(mint,sig("2"),buyer,start+15,"buy",99);
}
function rawTables(db) {
  db.exec(`
    CREATE TABLE chain_seed_targets(kind TEXT,address TEXT,backfill_complete INTEGER,possible_gap INTEGER,
      forward_cursor TEXT,last_success_at INTEGER,last_error TEXT,PRIMARY KEY(kind,address));
    CREATE TABLE chain_seed_events(kind TEXT,address TEXT,signature TEXT,observed_at INTEGER,slot INTEGER,
      payload_gzip BLOB,payload_hash TEXT,raw_revision INTEGER DEFAULT 1,PRIMARY KEY(kind,address,signature));
  `);
  forensic.initForensics(db);
}
function observe(db,wallet,tx) {
  db.prepare("INSERT OR IGNORE INTO chain_seed_targets VALUES('wallet',?,0,1,NULL,123,NULL)").run(wallet);
  db.prepare("INSERT INTO chain_seed_events(kind,address,signature,observed_at,slot,payload_gzip) VALUES('wallet',?,?,?,?,?)")
    .run(wallet,tx.signature,now,200000000,gzipSync(Buffer.from(JSON.stringify({...tx,slot:200000000}))));
  forensic.rebuildWallet(db,wallet);
}
const transfer=(from,to,c,time)=>({signature:sig(c),timestamp:time,type:"TRANSFER",
  nativeTransfers:[{fromUserAccount:from,toUserAccount:to,amount:500000000}]});

test("indexed fills shadow legacy aggregates; exact endpoints and visible volume survive truncation",()=>{
  const db=new Database(":memory:");
  try {
    tables(db);
    const fill=db.prepare("INSERT INTO token_trade_fills VALUES(?,?,?,?,?,?,?)");
    fill.run(mint,sig("2"),buyer,start+15,"buy",10,0);
    fill.run(mint,sig("2"),buyer,start+15,"buy",20,1);
    fill.run(mint,sig("3"),other,start+299,"buy",70,0);
    fill.run(mint,sig("4"),key("F"),start+300,"buy",100,0);
    fill.run(mint,sig("5"),buyer,start+15,"sell",5,0);
    fill.run(mint,sig("6"),buyer,start+100,"sell",7,0);
    fill.run(mint,sig("7"),dev,start+86399,"sell",12,0);
    fill.run(mint,sig("8"),dev,start+86400,"sell",50,0);
    const r=readWalletEvidence(db,mint,{now,limit:1});
    assert.equal(r.observed.buyerCount,2);
    assert.equal(r.observed.earlyBuyTokens,100);
    assert.equal(r.buyers[0].observedBuySharePct,30);
    assert.equal(r.buyers[0].earlyBuyFills,2);
    assert.equal(r.buyers[0].laterSales.tokens,7);
    assert.equal(r.creator.observedSales.tokens,12);
    assert.equal(r.buyersTruncated,true);
    assert.equal(r.sources.forensicSchemaPresent,false);
    assert.equal(r.coverage.historyComplete,null);
  } finally { db.close(); }
});

test("mirrored SOL observations produce one direct link; invalidated revisions cannot support it",()=>{
  const db=new Database(":memory:");
  try {
    tables(db);rawTables(db);
    const tx=transfer(dev,buyer,"4",start-30);
    observe(db,dev,tx); observe(db,buyer,tx);
    const r=readWalletEvidence(db,mint,options);
    assert.equal(r.buyers[0].directTransferCount,1);
    assert.equal(r.buyers[0].directTransfers[0].signature,tx.signature);
    assert.equal(r.observed.reviewCount,1);
    assert.equal(r.observed.reviewBuySharePct,100);
    assert.equal(r.coverage.insiderStatus,"unverified");
    db.prepare("UPDATE chain_seed_events SET raw_revision=2 WHERE signature=?").run(tx.signature);
    const dirty=readWalletEvidence(db,mint,options);
    assert.equal(dirty.observed.reviewCount,0);
    assert.equal(dirty.observed.reviewBuySharePct,null);
    assert.equal(dirty.coverage.buyerProjectionsCurrent,0);
    assert.equal(dirty.coverage.historyComplete,null);
  } finally { db.close(); }
});

test("shared sender alone is weak; earlier launches must be from the same unambiguous creator",()=>{
  const db=new Database(":memory:");
  try {
    tables(db);rawTables(db);
    observe(db,dev,transfer(sender,dev,"5",start-100));
    observe(db,buyer,transfer(sender,buyer,"6",start-90));
    const read=()=>readWalletEvidence(db,mint,options).buyers[0];
    assert.deepEqual(read().evidence,["common_sol_sender"]);
    assert.equal(read().review,false);
    const prior=key("H");
    db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(prior,dev,start-1000);
    db.prepare("INSERT INTO token_trades VALUES(?,?,?,?,?,?)").run(prior,sig("7"),buyer,start-999,"buy",5);
    assert.deepEqual(read().priorMints,[prior]);
    assert.equal(read().review,true);
    db.prepare("INSERT INTO dev_forensics_analyses VALUES(?,?)").run(prior,other);
    assert.equal(read().review,false);
    db.prepare("INSERT INTO dev_forensics_analyses VALUES(?,?)").run(mint,other);
    const r=readWalletEvidence(db,mint,options);
    assert.equal(r.creator.status,"conflict");
    assert.equal(r.creator.address,null);
    assert.equal(r.window.anchor,"first_observed_buy");
    assert.equal(r.buyers[0].sharedTransferCount,0);
  } finally { db.close(); }
});

test("exclude the creator, dust, future transfers and ambiguous directions in time",()=>{
  const cohort=collectCohort(claims,[buy(buyer,5),buy(dev,1,"3")],now);
  const links=[payment(buyer,dev,5,"4"),payment(buyer,dev,6,"5"),payment(buyer,dev,-86400,"6"),
    {...payment(buyer,dev,-3,"7"),quantity:1e-7},payment(buyer,dev,-1,"8"),payment(buyer,dev,-2,"8")];
  const r=summarizeWallets(mint,now,cohort,links,[],[],10);
  assert.equal(r.buyers.length,1);
  assert.equal(r.creator.earlyBuyTokens,10);
  assert.equal(r.buyers[0].directTransferCount,0);
  assert.equal(r.coverage.conflictingTransfers,1);
  assert.equal(r.coverage.discardedTransfers,1);
});

test("popular sender does not promote a repeat buyer to the review queue",()=>{
  const wallets=[buyer,other,key("F"),key("G"),key("H")];
  const cohort=collectCohort(claims,wallets.map((w,i)=>buy(w,1,String(i+2))),now);
  const links=[payment(dev,sender,-30,"7"),...wallets.map((w,i)=>payment(w,sender,-10,String(i+2)))];
  const r=summarizeWallets(mint,now,cohort,links.map((l,i)=>({...l,signature:sig("ABCDEFG"[i])})),[],
    [{mint:key("J"),buyers:[buyer]}],10);
  assert.equal(r.fundingGroups[0].recipientCount,5);
  assert.equal(r.buyers[0].sharedSenders[0].broad,true);
  assert.equal(r.observed.reviewCount,0);
});

test("forensic fallback uses attributable buys only and respects decoder changes",()=>{
  const db=new Database(":memory:");
  try {
    rawTables(db);
    const leg={userAccount:buyer,mint,rawTokenAmount:{tokenAmount:"30",decimals:0}};
    observe(db,buyer,{signature:sig("4"),timestamp:start,type:"SWAP",feePayer:buyer,fee:5000,
      accountData:[{account:buyer,nativeBalanceChange:-1000005000,tokenBalanceChanges:[leg]}],
      events:{swap:{nativeInput:{account:buyer,amount:"1000000000"},tokenOutputs:[leg]}}});
    const r=readWalletEvidence(db,mint,options);
    assert.equal(r.sources.tradeSource,"current_forensic_activities");
    assert.equal(r.observed.earlyBuyTokens,30);
    assert.equal(r.creator.address,null);
    db.exec("UPDATE chain_forensic_processed_signatures SET decoder_version='obsolete'");
    assert.equal(readWalletEvidence(db,mint,options).observed.buyerCount,0);
  } finally { db.close(); }
});

test("unknown times, broken addresses and invalid amounts never manufacture a launch",()=>{
  const cohort=collectCohort([], [buy("bad",0),{...buy(buyer,5),tokens:NaN},buy(other,90000)],now);
  assert.equal(cohort.anchor,"missing");
  assert.equal(cohort.invalidTrades,3);
  const r=summarizeWallets(mint,now,cohort,[],[],[],20);
  assert.equal(r.observed.topFiveBuySharePct,null);
  assert.equal(r.window.followElapsed,null);
  assert.equal(collectCohort(claims,[buy(buyer,-2)],now).launchTimeConflict,true);
});

test("CLI accepts canonical IDs, rejects ambiguity and does not create or mutate databases",()=>{
  const folder=mkdtempSync(join(tmpdir(),"wallet-report-"));
  try {
    const file=join(folder,"trade.db"),env={SOLANA_TRADE_DB_PATH:file};
    const args=parseWalletArgs(["--mint","solana:"+mint,"--limit","2","--json"]);
    assert.equal(args.mint,mint);
    assert.throws(()=>parseWalletArgs(["--mint","bad"]));
    assert.throws(()=>parseWalletArgs(["--mint",mint,"--limit","101"]));
    assert.throws(()=>parseWalletArgs(["--mint",mint,"--mint",mint]));
    assert.throws(()=>localWalletReport(args,env));
    assert.equal(existsSync(file),false);
    const db=new Database(file);
    tables(db);db.close();
    const before=readFileSync(file);
    assert.equal(localWalletReport(args,env).creator.address,dev);
    assert.deepEqual(readFileSync(file),before);
  } finally { rmSync(folder,{recursive:true,force:true}); }
});

test("mobile report links transaction evidence to its wallet, without external resources",()=>{
  const cohort=collectCohort(claims,[buy(buyer,5)],now);
  const report=summarizeWallets(mint,now,cohort,[payment(buyer,dev,-1,"8")],[],[],20);
  const html=walletHtml(report);
  assert.ok(html.includes("<details>") && html.includes(sig("8")) && html.includes(buyer));
  assert.doesNotMatch(html,/<script|https?:\/\//i);
  assert.equal(parseWalletArgs(["--mint",mint,"--html"]).html,true);
  assert.throws(()=>parseWalletArgs(["--mint",mint,"--html","--json"]),/choose_one_format/);
});
