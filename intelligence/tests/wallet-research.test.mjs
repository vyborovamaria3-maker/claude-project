import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import forensic from "../../solana-launcher/scripts/blockchain-forensics.cjs";
import { walletHtml } from "../scripts/wallet-html.mjs";
import { launchAnchor,readWalletEvidence } from "../scripts/wallet-evidence.mjs";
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

const launchEvidence={available:true,source:"helius:getTransactionsForAddress+parseTransactions",
  launchSlot:100,earlyWindowMaxSlot:101,coveragePct:100,fetchedAt:now*1000};
const snapshot=(overrides={})=>({full:{mint},quality:{evidence:{launchHistory:{...launchEvidence,...overrides}}}});
const sample=(rows,transfers=[],limit=20,launch=null)=>
  summarizeWallets(mint,now,collectCohort(claims,rows,now),transfers,[],[],limit,launch).patterns;
const sell=(wallet,delta,c,tokens=10)=>({...buy(wallet,delta,c),side:"sell",tokens});

test("receipt of a slot is not launch evidence; require a matching fully parsed chain-full window",()=>{
  assert.throws(()=>launchAnchor(snapshot(),key("F"),now),/mint_mismatch/);
  for (const bad of [{coveragePct:98},{earlyWindowMaxSlot:100},{source:"fixture"},{fetchedAt:now*1000+1000}])
    assert.equal(launchAnchor(snapshot(bad),mint,now),null);
  const rows=[{...buy(buyer,0,"2"),slot:100},{...buy(other,1,"3"),slot:101},
    {...buy(sender,5,"4"),slot:102},buy(key("G"),2,"5")];
  assert.equal(sample(rows).snipers.observedCount,null);
  const anchor=launchAnchor(snapshot(),mint,now);
  const out=sample(rows,[],20,anchor);
  assert.equal(out.snipers.observedCount,2);
  assert.equal(out.snipers.fastBuyerCount,3);
  assert.equal(out.snipers.earlyMissingSlot,1);
  const conflict=sample([...rows,{...buy(key("H"),0,"7"),slot:99}],[],20,anchor);
  assert.equal(conflict.snipers.conflict,true);
  assert.equal(conflict.snipers.observedCount,null);
  const unknown=summarizeWallets(mint,now,collectCohort([],rows,now),[],[],[],20);
  assert.equal(unknown.patterns.snipers.fastBuyerCount,null);
});

test("SQLite slot and tip observations survive the reader; same slot does not prove atomic membership",()=>{
  const db=new Database(":memory:");
  try{
    tables(db);
    db.exec("ALTER TABLE token_trades ADD COLUMN slot INTEGER; UPDATE token_trades SET slot=100;"+
      "ALTER TABLE token_trade_fills ADD COLUMN slot INTEGER; ALTER TABLE token_trade_fills ADD COLUMN jito_tip_lamports INTEGER");
    const stmt=db.prepare("INSERT INTO token_trade_fills VALUES(?,?,?,?,?,?,?,?,?)");
    for (const i of [0,1]) stmt.run(mint,sig("3"),other,start+15,"buy",5,i,100,100);
    const result=readWalletEvidence(db,mint,{now,limit:1,chainFull:snapshot()});
    const p=result.patterns;
    assert.equal(p.transactions,2);
    assert.equal(p.bundles.sameSlotGroups,1);
    assert.equal(p.bundles.examples[0].walletCount,2);
    assert.equal(p.bundles.examples[0].examples.length,1);
    assert.equal(p.bundles.examples[0].tippedTransactions,1);
    assert.equal(p.bundles.atomicMembershipVerified,null);
    assert.equal(p.snipers.observedCount,2);
    assert.ok(walletHtml(result).includes("Слот 100"));
  } finally { db.close(); }
});

test("shared funding is scoped to the actual same-slot subgroup, without unrelated wallets",()=>{
  const rows=[buyer,other,key("F")].map((w,i)=>({...buy(w,1,String(i+2)),slot:101}));
  const links=[payment(buyer,sender,-10,"7"),payment(other,sender,-5,"8")];
  const result=sample(rows,links);
  assert.equal(result.bundles.groupsWithCommonSender,1);
  assert.equal(result.bundles.examples[0].tippedTransactions,null);
  assert.deepEqual(result.bundles.examples[0].sharedFunding,[{sender,members:[buyer,other]}]);
  assert.deepEqual(sample(rows.slice().reverse(),links),result);
  const oneSignature=sample(rows.map(t=>({...t,signature:sig("7")})));
  assert.equal(oneSignature.ambiguousSignatures,1);
  assert.equal(oneSignature.bundles.sameSlotGroups,null);
});

test("matched turnover uses complete distinct transactions; no overlapping alternations or equal-time matches",()=>{
  const rows=[];
  for(let i=0;i<3;i++){
    const t=buy(buyer,i*80,String(2+i));
    rows.push({...t,tokens:4},{...t,tokens:6,leg:1},sell(buyer,i*80+60,String(6+i),9.5));
  }
  rows.push({...buy(other,1,"9"),tokens:41.5});
  const r=sample(rows).roundTrips;
  assert.equal(r.walletCount,1);
  assert.equal(r.examples[0].cycles,3);
  assert.equal(r.matchedTokens,57);
  assert.ok(Math.abs(r.observedTurnoverPct-57)<1e-9);
  for (const change of [{at:start},{at:start+61},{tokens:9.4},{signature:sig("2")}]){
    assert.equal(sample(rows.map((t,i)=>i===2 ? {...t,...change}:t)).roundTrips.walletCount,0);
  }
  assert.equal(sample([]).roundTrips.observedTurnoverPct,null);
});

test("rolling exit window crosses bucket boundaries, caps individual sales and excludes creator",()=>{
  const third=key("F");
  const rows=[buy(buyer,0,"2"),buy(other,1,"3"),buy(third,3,"4"),buy(dev,1,"5"),
    sell(buyer,29,"6",1000),sell(other,30,"7",1),sell(third,58,"8",1),sell(dev,50,"9",100)];
  const funding=[payment(buyer,sender,-10,"A"),payment(other,sender,-8,"B")];
  const r=sample(rows,funding,1).selling;
  assert.equal(r.burstObserved,true);
  assert.equal(r.peak.sellerCount,3);
  assert.equal(r.peak.cappedTokens,12);
  assert.equal(r.peak.earlyBuySharePct,40);
  assert.equal(r.peak.sharedFunding[0].sender,sender);
  assert.equal(r.peak.examples.length,1);
  assert.equal(sample(rows.map((t,i)=>i===6 ? {...t,at:start+59}:t)).selling.burstObserved,false);
  assert.equal(sample(rows.filter(t=>t.wallet!==third)).selling.burstObserved,null);
  assert.equal(sample(rows.map(t=>t.side==="sell"?{...t,tokens:1}:t)).selling.burstObserved,false);
});

test("historical comparison excludes sparse and immature launches, with no probability forecast",()=>{
  const db=new Database(":memory:");
  try{
    tables(db);
    const read=()=>readWalletEvidence(db,mint,options).patterns.history;
    function add(char,age,mode){
      const prev=key(char),at=start-age;
      db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(prev,dev,at);
      const insert=db.prepare("INSERT INTO token_trades VALUES(?,?,?,?,?,?)");
      for(const [i,w] of [buyer,other,sender].entries()){
        insert.run(prev,sig(String(i+2)),w,at+10,"buy",10);
        if (mode==="burst") insert.run(prev,sig(String(i+5)),w,at+60+i,"sell",10);
      }
      if (mode!=="sparse") insert.run(prev,sig("9"),dev,at+86390,"sell",1);
    }
    add("F",4000,"burst");add("G",90000,"sparse");
    for(const [i,c] of [..."HJKM"].entries()) add(c,(2+i)*86400,i<2?"burst":"quiet");
    assert.equal(read().observedRate,null);
    add("N",6*86400,"quiet");
    const h=read();
    assert.deepEqual(h,{examined:7,evaluated:5,bursts:2,sparse:1,immature:1,overLimit:0,
      observedRate:0.4,forecastProbability:null});
  } finally { db.close(); }
});

test("read-only CLI imports local chain-full JSON and refuses a different mint",()=>{
  const folder=mkdtempSync(join(tmpdir(),"wallet-slot-"));
  try {
    const file=join(folder,"trade.db"), snapshotPath=join(folder,"chain.json");
    const db=new Database(file);
    tables(db);
    db.exec("ALTER TABLE token_trades ADD COLUMN slot INTEGER; UPDATE token_trades SET slot=101");
    db.close();
    const args=parseWalletArgs(["--mint",mint,"--chain-full",snapshotPath]);
    const env={SOLANA_TRADE_DB_PATH:file};
    writeFileSync(snapshotPath,JSON.stringify(snapshot()));
    assert.equal(localWalletReport(args,env).patterns.snipers.observedCount,1);
    writeFileSync(snapshotPath,JSON.stringify({...snapshot(),full:{mint:other}}));
    assert.throws(()=>localWalletReport(args,env),/mint_mismatch/);
  } finally { rmSync(folder,{recursive:true,force:true}); }
});

test("sliding peak agrees with exhaustive windows on repeated sellers and sparse gaps",()=>{
  let seed=42;
  function random(n){ seed=(Math.imul(seed,1664525)+1013904223)>>>0; return seed%n; }
  const wallets=[buyer,other,sender,key("F"),key("G")];
  for(let run=0;run<40;run++){
    const buys=wallets.map((w,i)=>buy(w,0,String(i+2)));
    const sells=[..."ABCDEFGHJKLMNPQRSTUV"].map(c=>sell(wallets[random(5)],1+random(140),c,1+random(20)));
    let best=null,most=0;
    for(const end of sells){
      const amounts=new Map();
      for(const t of sells) if(t.at<=end.at && t.at>end.at-30)
        amounts.set(t.wallet,Math.min(10,(amounts.get(t.wallet)??0)+t.tokens));
      most=Math.max(most,amounts.size);
      if(amounts.size>=3) best=Math.max(best??0,[...amounts.values()].reduce((a,b)=>a+b,0));
    }
    const r=sample([...sells,...buys]).selling;
    assert.equal(r.mostSellers,most);
    assert.equal(r.peak?.cappedTokens??null,best);
  }
});

test("first observed second with missing slot cannot establish sniper or bundle membership",()=>{
  const anchor=launchAnchor(snapshot(),mint,now);
  const rows=[
    {...buy(buyer,0,"2"),slot:100,tipLamports:100},
    buy(buyer,0,"3"),
    {...buy(other,0,"4"),slot:100,tipLamports:0},
    {...buy(other,0,"5"),slot:100,tipLamports:100},
    {...buy(sender,0,"6"),slot:100,tipLamports:0},
  ];
  const r=sample(rows,[],20,anchor);
  assert.equal(r.snipers.observedCount,2);
  assert.equal(r.snipers.earlyMissingSlot,1);
  assert.equal(r.snipers.fastBuyerCount,3);
  assert.equal(r.bundles.examples[0].walletCount,2);
  assert.equal(r.bundles.examples[0].tipSamples,1);
  assert.equal(r.bundles.examples[0].tippedTransactions,0);
  assert.deepEqual(sample(rows.slice().reverse(),[],20,anchor),r);
  const later=sample(rows.map(t=>t.signature===sig("3")?{...t,at:start+1}:t),[],20,anchor);
  assert.equal(later.snipers.observedCount,3);
});

test("oversized prior early cohort is omitted without losing the current token report",()=>{
  const db=new Database(":memory:");
  try {
    tables(db);
    const prior=key("F");
    db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(prior,dev,start-90000);
    db.prepare(`WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM seq WHERE n<50000)
      INSERT INTO token_trade_fills SELECT ?,?,?,?,'buy',1,n FROM seq`)
      .run(prior,sig("7"),buyer,start-89999);
    const r=readWalletEvidence(db,mint,options);
    assert.equal(r.observed.buyerCount,1);
    assert.equal(r.buyers[0].priorMints.length,0);
    assert.equal(r.patterns.history.examined,1);
    assert.equal(r.patterns.history.overLimit,1);
    assert.equal(r.patterns.history.evaluated,0);
    assert.equal(r.sources.priorLaunchesWithObservedBuys,0);
    assert.equal(r.sources.priorLaunchesQueryable,true);
    assert.equal(r.sources.priorLaunchesOverLimit,1);
    assert.equal(r.repeatHistory.priorLaunchesOverLimit,1);
  } finally { db.close(); }
});

test("observed purchase concentration counts overlapping funding evidence only once before display limits",()=>{
  const third=key("F"), funder=key("G");
  const rows=[
    {...buy(dev,1,"2"),tokens:40},{...buy(buyer,2,"3"),tokens:30},
    {...buy(other,3,"4"),tokens:20},{...buy(third,4,"5"),tokens:10},
  ];
  const links=[payment(buyer,dev,-10,"6"),payment(buyer,sender,-9,"7"),
    payment(other,sender,-8,"8"),payment(other,funder,-7,"9"),payment(third,funder,-6,"A")];
  const report=limit=>summarizeWallets(mint,now,collectCohort(claims,rows,now),links,[],[],limit);
  const r=report(1), k=r.concentration;
  assert.equal(k.topOneBuySharePct,40);
  assert.equal(k.topTenBuySharePct,100);
  assert.ok(Math.abs(k.buyHhi-0.3)<1e-12);
  assert.ok(Math.abs(k.effectiveBuyingAddresses-10/3)<1e-12);
  assert.equal(k.creatorBuySharePct,40);
  assert.equal(k.directCreatorRecipients,1);
  assert.equal(k.directCreatorRecipientBuySharePct,30);
  assert.equal(k.narrowSenderRecipients,3);
  assert.equal(k.narrowSenderRecipientBuySharePct,60);
  assert.equal(k.directAndNarrowOverlap,1);
  assert.equal(k.linkedRecipientCount,3);
  assert.equal(k.linkedRecipientBuySharePct,60);
  assert.equal(k.holderConcentrationPct,null);
  assert.equal(k.capitalConcentrationPct,null);
  assert.deepEqual(report(100).concentration,k);
  assert.deepEqual(report(100).fundingGroups.map(g=>g.observedBuySharePct),[50,30]);
  assert.equal(r.fundingGroups[0].members.length,1);
  assert.ok(walletHtml(r).includes("Концентрация наблюдаемых покупок"));
});

test("broad common senders do not inflate narrow group shares; unknown creator is not zero",()=>{
  const wallets=[buyer,other,key("F"),key("G"),key("H")];
  const rows=wallets.map((w,i)=>buy(w,1,String(i+2)));
  const links=wallets.map((w,i)=>payment(w,sender,-10,"ABCDE"[i]));
  const r=summarizeWallets(mint,now,collectCohort([],rows,now),links,[],[],20);
  const k=r.concentration;
  assert.equal(k.broadSenderRecipients,5);
  assert.equal(k.narrowSenderRecipients,0);
  assert.equal(k.narrowSenderRecipientBuySharePct,null);
  assert.equal(k.directCreatorRecipients,null);
  assert.equal(k.directAndNarrowOverlap,null);
  assert.equal(k.linkedRecipientBuySharePct,null);
  assert.equal(r.fundingGroups[0].broad,true);
  assert.equal(r.fundingGroups[0].observedBuySharePct,100);
  assert.ok(Math.abs(k.effectiveBuyingAddresses-5)<1e-12);
});

test("no valid observed purchases leaves concentration unavailable",()=>{
  const r=summarizeWallets(mint,now,collectCohort(claims,[],now),[],[],[],20);
  for (const name of ["topOneBuySharePct","topTenBuySharePct","buyHhi","effectiveBuyingAddresses",
    "creatorBuySharePct","directCreatorRecipientBuySharePct","linkedRecipientBuySharePct"])
    assert.equal(r.concentration[name],null,name);
  assert.equal(r.concentration.linkedRecipientCount,0);
});

test("repeat cohorts compare current early buyers against prior launches without truncating aggregates",()=>{
  const third=key("F"),priorA=key("G"),priorB=key("H"),priorC=key("I"),over=key("J");
  const rows=[
    {...buy(dev,1,"2"),tokens:40},{...buy(buyer,2,"3"),tokens:30},
    {...buy(other,3,"4"),tokens:20},{...buy(third,4,"5"),tokens:10},
  ];
  const prior=[
    {mint:priorA,created:start-1000,buyers:[dev,buyer,other,third],exit:"no_observed_burst"},
    {mint:priorB,created:start-2000,buyers:[buyer,third],exit:"sparse"},
    {mint:priorC,created:start-3000,buyers:[other],exit:"sparse"},
    {mint:over,created:start-4000,buyers:[buyer],exit:"over_limit",cohortAvailable:false},
    {mint:key("K"),created:start-5000,buyers:[buyer],exit:"over_limit",cohortAvailable:true},
  ];
  const report=limit=>summarizeWallets(mint,now,collectCohort(claims,rows,now),[],[],prior,limit);
  const r=report(1),h=r.repeatHistory;
  assert.equal(h.priorLaunchesExamined,5);
  assert.equal(h.priorLaunchesWithObservedBuyers,4);
  assert.equal(h.priorLaunchesOverLimit,1);
  assert.equal(h.repeatBuyerCount,3);
  assert.equal(h.repeatBuyerCurrentBuySharePct,100);
  assert.equal(h.multiLaunchBuyerCount,3);
  assert.equal(h.multiLaunchBuyerCurrentBuySharePct,100);
  assert.equal(h.cohorts.length,4);
  assert.equal(h.cohorts[0].mint,priorA);
  assert.equal(h.cohorts[0].repeatBuyerCount,3);
  assert.equal(h.cohorts[0].priorBuyerCount,3);
  assert.equal(h.cohorts[0].currentBuyTokens,60);
  assert.equal(h.cohorts[0].currentBuySharePct,100);
  assert.equal(h.cohorts[0].members.length,1);
  assert.equal(h.cohorts[0].members[0].wallet,buyer);
  assert.ok(!report(100).buyers.find(b=>b.wallet===buyer).priorMints.includes(over),
    "a partially read prior cohort must never contribute repeat-buyer evidence");
  assert.ok(!h.cohorts.some(g=>g.mint===over));
  assert.equal(h.cohorts.find(g=>g.mint===key("K")).repeatBuyerCount,1,
    "an over-limit 24h exit tail must not erase a successfully read early cohort");
  const full=report(100).repeatHistory;
  assert.equal(full.repeatBuyerCurrentBuySharePct,h.repeatBuyerCurrentBuySharePct);
  assert.equal(full.multiLaunchBuyerCurrentBuySharePct,h.multiLaunchBuyerCurrentBuySharePct);
  assert.deepEqual(full.cohorts.map(g=>[g.mint,g.repeatBuyerCount,g.currentBuyTokens,g.currentBuySharePct]),
    h.cohorts.map(g=>[g.mint,g.repeatBuyerCount,g.currentBuyTokens,g.currentBuySharePct]));
  assert.ok(walletHtml({...r,sources:{priorLaunchesQueryable:true}}).includes("Повторяющиеся группы покупателей"));
  assert.ok(walletHtml({...r,sources:{priorLaunchesQueryable:true}}).includes(priorA));
});


test("SOL transfer graph finds time-ordered two- and three-wallet cycles and repeat funder groups",()=>{
  const third=key("F"),funder=key("G"),priorMint=key("H");
  const rows=[
    {...buy(dev,1,"2"),tokens:40},{...buy(buyer,10,"3"),tokens:30},
    {...buy(other,20,"4"),tokens:20},{...buy(third,30,"5"),tokens:10},
  ];
  const links=[
    payment(buyer,funder,1,"6"),payment(other,funder,2,"7"),
    payment(other,buyer,3,"8"),payment(third,other,4,"9"),
    payment(buyer,third,5,"A"),payment(buyer,other,6,"B"),
  ];
  const prior=[{mint:priorMint,buyers:[buyer,other]}];
  const r=summarizeWallets(mint,now,collectCohort(claims,rows,now),links,
    [dev,buyer,other,third],prior,20);
  const g=r.fundingGraph;
  assert.equal(g.available,true);
  assert.equal(g.status,"observed");
  assert.equal(g.trackedBuyerCount,3);
  assert.equal(g.currentWalletProjectionCount,4);
  assert.equal(g.observedInboundTransferCount,6);
  assert.equal(g.internalTransferCount,4);
  assert.equal(g.internalObservedSol,4);
  assert.equal(g.externalFundingTransferCount,2);
  assert.equal(g.externalFunderCount,1);
  assert.equal(g.externallyFundedBuyerCount,2);
  assert.equal(g.externalObservedSol,2);
  assert.equal(g.cycle2Count,1);
  assert.equal(g.cycle3Count,1);
  const three=g.cycles.find(c=>c.length===3);
  assert.deepEqual(three.wallets,[buyer,other,third,buyer]);
  assert.equal(three.spanSeconds,2);
  const two=g.cycles.find(c=>c.length===2);
  assert.equal(two.spanSeconds,3);
  assert.equal(g.edges.length,4);
  const group=r.fundingGroups.find(x=>x.sender===funder);
  assert.equal(group.repeatRecipientCount,2);
  assert.equal(group.repeatRecipientBuySharePct,50);
  assert.equal(group.repeatRecipientGroupBuySharePct,100);
  assert.equal(group.repeatPriorLaunchCount,1);
  assert.ok(walletHtml(r).includes("Граф переводов SOL"));
  assert.ok(walletHtml(r).includes("Повторные покупатели среди получателей"));
});

test("conflicting mirrored SOL transfer amounts are excluded from funding graph",()=>{
  const first=payment(buyer,sender,-10,"6");
  const conflicting={...first,quantity:2};
  const rows=[buy(dev,1,"2"),buy(buyer,10,"3")];
  const r=summarizeWallets(mint,now,collectCohort(claims,rows,now),
    [first,conflicting],[buyer],[],20);
  assert.equal(r.coverage.conflictingTransfers,1);
  assert.equal(r.buyers[0].directTransferCount,0);
  assert.equal(r.fundingGraph.observedInboundTransferCount,0);
  assert.equal(r.fundingGraph.externalFundingTransferCount,0);
});

test("SOL funding graph distinguishes unavailable projections from an observed empty graph",()=>{
  const rows=[buy(buyer,10,"2")];
  const cohort=collectCohort(claims,rows,now);
  const unavailable=summarizeWallets(mint,now,cohort,[],[],[],20,null,false);
  assert.equal(unavailable.fundingGraph.status,"unavailable");
  const noProjection=summarizeWallets(mint,now,cohort,[],[],[],20,null,true);
  assert.equal(noProjection.fundingGraph.status,"no_current_wallet_projections");
  assert.equal(noProjection.fundingGraph.currentWalletProjectionPct,0);
});


test("cross-launch funding recognizes the same source and relay root with different buyer wallets",()=>{
  const db=new Database(":memory:");
  try{
    tables(db);rawTables(db);
    const priorMint=key("H"),priorCreated=start-100000;
    const priorVia=key("F"),priorTarget=key("G");
    db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(priorMint,dev,priorCreated);
    const insert=db.prepare("INSERT INTO token_trades VALUES(?,?,?,?,?,?)");
    insert.run(priorMint,sig("7"),priorVia,priorCreated+15,"buy",20);
    insert.run(priorMint,sig("8"),priorTarget,priorCreated+40,"buy",10);
    insert.run(mint,sig("3"),other,start+40,"buy",10);

    const currentSource=transfer(sender,buyer,"5",start+5);
    const currentPreBuyRelay=transfer(buyer,other,"B",start+10);
    const currentRelay=transfer(buyer,other,"6",start+25);
    const priorSource=transfer(sender,priorVia,"9",priorCreated+5);
    const priorRelay=transfer(priorVia,priorTarget,"A",priorCreated+25);
    observe(db,sender,currentSource);observe(db,buyer,currentSource);
    observe(db,buyer,currentPreBuyRelay);observe(db,other,currentPreBuyRelay);
    observe(db,buyer,currentRelay);observe(db,other,currentRelay);
    observe(db,sender,priorSource);observe(db,priorVia,priorSource);
    observe(db,priorVia,priorRelay);observe(db,priorTarget,priorRelay);

    const r=readWalletEvidence(db,mint,options);
    const x=r.crossLaunchFunding;
    assert.equal(r.repeatHistory.repeatBuyerCount,0);
    assert.equal(r.crossDeveloperFunding.status,"no_other_developer_launches");
    assert.equal(r.sources.crossDeveloperLaunchesExamined,0);
    assert.equal(r.sources.priorLaunchesWithFundingEvidence,1);
    assert.equal(x.launchesExamined,2);
    assert.equal(x.launchesWithFundingEvidence,2);
    assert.equal(x.fundingEvidenceCoveragePct,100);
    assert.equal(x.status,"partial_recurrence_observed");
    const recurring=x.recurrentFunders.find(row=>row.sender===sender);
    assert.ok(recurring);
    assert.equal(recurring.launchCount,2);
    assert.equal(recurring.presentInCurrentLaunch,true);
    assert.equal(recurring.uniqueRecipientCount,2);
    assert.deepEqual(new Set(recurring.launches.flatMap(row=>row.recipients)),
      new Set([buyer,priorVia]));
    const relay=x.recurrentRelayRoots.find(row=>row.root===sender);
    assert.ok(relay);
    assert.equal(relay.launchCount,2);
    assert.equal(relay.pathCount,2);
    assert.equal(relay.viaWalletCount,2);
    assert.equal(relay.recipientWalletCount,2);
    const currentPath=r.fundingGraph.relayPaths.find(row=>row.root===sender &&
      row.via===buyer && row.recipient===other);
    assert.ok(currentPath);
    assert.equal(currentPath.relayTransferCount,1);
    assert.equal(currentPath.relayObservedSol,0.5);
    assert.equal(currentPath.relayAt,start+25);
    assert.ok(walletHtml(r).includes("Повторяющиеся цепочки финансирования"));
  }finally{db.close();}
});


test("cross-developer launch sampling caps each creator so one prolific creator cannot crowd out others",()=>{
  const db=new Database(":memory:");
  try{
    tables(db);rawTables(db);
    const creatorA=key("V"),creatorB=key("W");
    const mints=[key("K"),key("L"),key("M"),key("N"),key("P")];
    const created=[start-300000,start-400000,start-500000,start-600000,start-700000];
    const buyers=[key("Q"),key("R"),key("S"),key("T"),key("U")];
    const insertToken=db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)");
    const insertTrade=db.prepare("INSERT INTO token_trades VALUES(?,?,?,?,?,?)");
    for(let i=0;i<4;i++){
      insertToken.run(mints[i],creatorA,created[i]);
      insertTrade.run(mints[i],sig(String(i+3)),buyers[i],created[i]+15,"buy",10);
    }
    insertToken.run(mints[4],creatorB,created[4]);
    insertTrade.run(mints[4],sig("8"),buyers[4],created[4]+15,"buy",10);

    const r=readWalletEvidence(db,mint,options);
    assert.equal(r.sources.crossDeveloperLaunchesQueryable,true);
    assert.equal(r.sources.crossDeveloperLaunchesExamined,4);
    assert.equal(r.sources.crossDeveloperLaunchesTruncated,false);
    assert.equal(r.crossDeveloperFunding.otherDeveloperCount,2);
    assert.equal(r.crossDeveloperFunding.launchesExamined,4);
    assert.equal(r.crossDeveloperFunding.launchesFundingUnavailable,0);
  }finally{db.close();}
});

test("cross-developer funding links distinct creators through a shared source without treating same-creator launches as cross-developer",()=>{
  const db=new Database(":memory:");
  try{
    tables(db);rawTables(db);
    const otherDev=key("V"),priorMint=key("H"),priorBuyer=key("J");
    const sameDevMint=key("K"),sameDevBuyer=key("L");
    const ambiguousMint=key("M"),conflictingDev=key("N");
    const priorCreated=start-100000,sameDevCreated=start-200000;
    db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(priorMint,otherDev,priorCreated);
    db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(sameDevMint,dev,sameDevCreated);
    db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(ambiguousMint,otherDev,priorCreated-10000);
    db.prepare("INSERT INTO dev_forensics_analyses VALUES(?,?)").run(ambiguousMint,conflictingDev);
    const insert=db.prepare("INSERT INTO token_trades VALUES(?,?,?,?,?,?)");
    insert.run(priorMint,sig("7"),priorBuyer,priorCreated+15,"buy",20);
    insert.run(sameDevMint,sig("8"),sameDevBuyer,sameDevCreated+15,"buy",20);
    insert.run(ambiguousMint,sig("9"),key("P"),priorCreated-9990,"buy",20);

    const currentTransfer=transfer(sender,buyer,"A",start+5);
    const priorTransfer=transfer(sender,priorBuyer,"B",priorCreated+5);
    for(const wallet of [dev,buyer])observe(db,wallet,currentTransfer);
    for(const wallet of [otherDev,priorBuyer])observe(db,wallet,priorTransfer);

    const r=readWalletEvidence(db,mint,options);
    const x=r.crossDeveloperFunding;
    assert.equal(r.sources.crossDeveloperLaunchesQueryable,true);
    assert.equal(r.sources.crossDeveloperLaunchesExamined,1);
    assert.equal(r.sources.crossDeveloperLaunchesWithFundingEvidence,1);
    assert.equal(x.launchesExamined,1);
    assert.equal(x.launchesWithFundingEvidence,1);
    assert.equal(x.fundingEvidenceCoveragePct,100);
    assert.equal(x.otherDeveloperCount,1);
    assert.equal(x.sharedFundingSourceCount,1);
    assert.equal(x.currentDeveloperSharedFundingSourceCount,1);
    assert.equal(x.currentDeveloperConnectedCreatorCount,1);
    assert.equal(x.currentDeveloperCreatorPairCount,1);
    const shared=x.currentDeveloperSharedSources.find(row=>row.root===sender);
    assert.ok(shared);
    assert.equal(shared.creatorCount,2);
    assert.equal(shared.currentDeveloperIncluded,true);
    assert.equal(shared.directCreatorCount,2);
    assert.equal(shared.launchCount,2);
    const pair=x.currentDeveloperCreatorPairs[0];
    assert.deepEqual(new Set([pair.creatorA,pair.creatorB]),new Set([dev,otherDev]));
    assert.equal(pair.sharedRootCount,1);
    assert.equal(pair.sharedDirectSourceCount,1);
    assert.equal(x.status,"connections_observed");
    const html=walletHtml(r);
    assert.ok(html.includes("Финансирование между разными разработчиками"));
    assert.ok(html.includes("Общие источники с текущим разработчиком"));
    assert.ok(html.includes("не доказывает общего владельца"));
  }finally{db.close();}
});

test("multi-hop funding finds four-edge time-ordered routes recurring across disjoint buyer cohorts",()=>{
  const db=new Database(":memory:");
  try{
    tables(db);rawTables(db);
    const priorMint=key("H"),priorCreated=start-100000;
    const priorBuyers=[key("K"),key("L"),key("M"),key("N")];
    const currentBuyers=[buyer,other,key("F"),key("G")];
    db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(priorMint,dev,priorCreated);
    const insert=db.prepare("INSERT INTO token_trades VALUES(?,?,?,?,?,?)");
    for(const [i,wallet] of currentBuyers.slice(1).entries())
      insert.run(mint,sig(String(i+3)),wallet,start+[40,60,80][i],"buy",10);
    for(const [i,wallet] of priorBuyers.entries())
      insert.run(priorMint,sig(String(i+6)),wallet,priorCreated+[15,40,60,80][i],"buy",10);

    const edges=[
      [sender,buyer,"A",start+5],
      [buyer,other,"B",start+25],
      [other,currentBuyers[2],"C",start+45],
      [currentBuyers[2],currentBuyers[3],"D",start+65],
      [sender,priorBuyers[0],"E",priorCreated+5],
      [priorBuyers[0],priorBuyers[1],"F",priorCreated+25],
      [priorBuyers[1],priorBuyers[2],"G",priorCreated+45],
      [priorBuyers[2],priorBuyers[3],"H",priorCreated+65],
    ];
    for(const [from,to,signature,at] of edges){
      const tx=transfer(from,to,signature,at);
      observe(db,from,tx);observe(db,to,tx);
    }

    const r=readWalletEvidence(db,mint,options);
    const multi=r.crossLaunchFunding.recurrentMultiHopRoots.find(row=>row.root===sender);
    assert.ok(multi);
    assert.equal(multi.launchCount,2);
    assert.equal(multi.pathCount,2);
    assert.equal(multi.maxHopCount,4);
    assert.equal(multi.intermediateWalletCount,6);
    assert.equal(multi.recipientWalletCount,2);
    const current=r.fundingGraph.multiHopPaths.find(row=>row.root===sender && row.hopCount===4);
    assert.ok(current);
    assert.deepEqual(current.wallets,[sender,buyer,other,currentBuyers[2],currentBuyers[3]]);
    assert.equal(current.edges.length,4);
    assert.deepEqual(current.edges.map(e=>e.firstSignature),["A","B","C","D"].map(sig));
    assert.equal(r.fundingGraph.threeHopPathCount,1);
    const three=r.crossLaunchFunding.recurrentThreeHopRoots[0];
    assert.equal(three.root,sender);
    assert.equal(three.launchCount,2);
    assert.equal(three.maxHopCount,3);
    assert.equal(three.presentInCurrentLaunch,true);
    assert.equal(three.recipientWalletCount,2);
    assert.equal(r.fundingGraph.threeHopPathsTruncated,false);
    assert.ok(walletHtml(r).includes("Повторяющиеся цепочки из трёх переводов"));
    assert.deepEqual(current.edges.map(edge=>edge.firstAt),[start+5,start+25,start+45,start+65]);
    assert.equal(current.sourceAt,start+5);
    assert.equal(current.lastAt,start+65);
    assert.equal(r.fundingGraph.multiHopPathsTruncated,false);
    assert.ok(walletHtml(r).includes("Многошаговые маршруты"));
  }finally{db.close();}
});

test("cross-launch funding reports zero projection coverage as incomplete, not as no recurrence",()=>{
  const db=new Database(":memory:");
  try{
    tables(db);rawTables(db);
    const priorMint=key("H"),priorCreated=start-100000;
    db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(priorMint,dev,priorCreated);
    db.prepare("INSERT INTO token_trades VALUES(?,?,?,?,?,?)")
      .run(priorMint,sig("7"),other,priorCreated+15,"buy",10);
    const r=readWalletEvidence(db,mint,options);
    assert.equal(r.fundingGraph.status,"no_current_wallet_projections");
    assert.equal(r.crossLaunchFunding.walletProjectionCoveragePct,0);
    assert.equal(r.crossLaunchFunding.status,"partial_coverage");
    assert.equal(r.crossLaunchFunding.recurrentFundingSourceCount,0);
    assert.equal(r.crossLaunchFunding.priorLaunchesFundingUnavailable,0);
  }finally{db.close();}
});



test("prior launch cohorts use verified forensic trades when legacy trade tables are absent",()=>{
  const db=new Database(":memory:");
  try{
    db.exec(`CREATE TABLE dev_tokens(mint TEXT,creator TEXT,created_at INTEGER,
      PRIMARY KEY(mint,creator));
      CREATE TABLE dev_forensics_analyses(source_mint TEXT,creator TEXT);`);
    rawTables(db);
    const priorMint=key("H"),priorCreated=start-100000;
    db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(mint,dev,start);
    db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(priorMint,dev,priorCreated);
    const swap=(wallet,tokenMint,at,signature)=>{
      const leg={userAccount:wallet,mint:tokenMint,
        rawTokenAmount:{tokenAmount:"30",decimals:0}};
      return {signature,timestamp:at,type:"SWAP",feePayer:wallet,fee:5000,
        accountData:[{account:wallet,nativeBalanceChange:-1000005000,tokenBalanceChanges:[leg]}],
        events:{swap:{nativeInput:{account:wallet,amount:"1000000000"},tokenOutputs:[leg]}}};
    };
    observe(db,buyer,swap(buyer,mint,start+15,sig("2")));
    observe(db,other,swap(other,priorMint,priorCreated+15,sig("3")));
    const r=readWalletEvidence(db,mint,options);
    assert.equal(r.sources.tradeSource,"current_forensic_activities");
    assert.equal(r.sources.priorLaunchesQueryable,true);
    assert.equal(r.sources.priorLaunchesWithObservedBuys,1);
    assert.equal(r.repeatHistory.priorLaunchesWithObservedBuyers,1);
    assert.equal(r.crossLaunchFunding.priorLaunchesWithFundingEvidence,1);
    assert.equal(r.crossLaunchFunding.fundingEvidenceCoveragePct,100);
    assert.equal(r.crossLaunchFunding.walletProjectionCoveragePct,50);
    assert.equal(r.crossLaunchFunding.status,"partial_coverage");
  }finally{db.close();}
});

test("a prior launch with an incomplete five-minute cohort window is excluded from recurrence",()=>{
  const db=new Database(":memory:");
  try{
    tables(db);rawTables(db);
    const priorMint=key("H"),priorCreated=start-100;
    db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(priorMint,dev,priorCreated);
    db.prepare("INSERT INTO token_trades VALUES(?,?,?,?,?,?)")
      .run(priorMint,sig("7"),buyer,priorCreated+15,"buy",10);
    const r=readWalletEvidence(db,mint,options);
    assert.equal(r.repeatHistory.priorLaunchesExamined,1);
    assert.equal(r.repeatHistory.repeatBuyerCount,0);
    assert.equal(r.repeatHistory.priorLaunchesOverLimit,0);
    assert.equal(r.repeatHistory.priorLaunchesIncompleteEarlyWindow,1);
    assert.equal(r.crossLaunchFunding.priorLaunchesFundingUnavailable,1);
  }finally{db.close();}
});

test("recurrent wallet history keeps unavailable percentages null when no prior launches were supplied",()=>{
  const rows=[buy(buyer,1,"2"),buy(other,2,"3")];
  const r=summarizeWallets(mint,now,collectCohort(claims,rows,now),[],[],[],20);
  assert.equal(r.repeatHistory.priorLaunchesExamined,0);
  assert.equal(r.repeatHistory.repeatBuyerCount,0);
  assert.equal(r.repeatHistory.repeatBuyerCurrentBuySharePct,null);
  assert.equal(r.repeatHistory.multiLaunchBuyerCurrentBuySharePct,null);
  assert.deepEqual(r.repeatHistory.cohorts,[]);
});

test("three transfers are visible without a longer route and only post-buy relays count",()=>{
  const db=new Database(":memory:");
  try{
    tables(db);rawTables(db);
    const third=key("F");
    const insert=db.prepare("INSERT INTO token_trades VALUES(?,?,?,?,?,?)");
    insert.run(mint,sig("3"),other,start+40,"buy",10);
    insert.run(mint,sig("4"),third,start+60,"buy",10);
    const add=(from,to,c,delta)=>observe(db,to,transfer(from,to,c,start+delta));
    add(sender,buyer,"A",5);
    add(buyer,other,"B",15);
    add(other,third,"C",45);
    const read=()=>readWalletEvidence(db,mint,{...options,limit:1}).fundingGraph;
    assert.equal(read().threeHopPathCount,0);
    add(buyer,other,"D",25);
    add(buyer,other,"E",29);
    const g=read();
    assert.equal(g.threeHopPathCount,1);
    assert.equal(g.multiHopPathCount,0);
    assert.deepEqual(g.threeHopPaths[0].edges.map(e=>e.firstSignature),["A","D","C"].map(sig));
    assert.equal(g.threeHopPaths[0].edges[1].transferCount,2);
    assert.ok(walletHtml(readWalletEvidence(db,mint,options)).includes(sig("D")));
  } finally { db.close(); }
});

test("three-hop evidence survives cross-developer aggregation and result limits",()=>{
  const db=new Database(":memory:");
  try{
    tables(db);rawTables(db);
    const old=key("H"),past=start-100000;
    db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(old,key("V"),past);
    const insert=db.prepare("INSERT INTO token_trades VALUES(?,?,?,?,?,?)");
    for(const [token,time,addresses,chars] of [
      [mint,start,[buyer,other,key("F")],"ABC"],
      [old,past,[key("K"),key("L"),key("M")],"DEF"],
    ]){
      for(const [i,wallet] of addresses.entries()){
        if(i || token!==mint) insert.run(token,sig(String(i+4)),wallet,time+15+20*i,"buy",10);
        const tx=transfer(i?addresses[i-1]:sender,wallet,chars[i],time+5+20*i);
        observe(db,wallet,tx);
      }
    }
    const report=readWalletEvidence(db,mint,{now,limit:1});
    const x=report.crossDeveloperFunding;
    assert.equal(x.sharedThreeHopRootCount,1);
    assert.equal(x.currentDeveloperSharedThreeHopRootCount,1);
    assert.equal(x.creatorPairs[0].sharedThreeHopRootCount,1);
    assert.equal(x.sharedMultiHopRootCount,0);
    assert.equal(report.crossLaunchFunding.recurrentThreeHopRootCount,0);
    assert.ok(walletHtml(report).includes("Общих источников трёхшаговых"));
  }finally{db.close();}
});

test("smart money uses mature priced round trips and withholds scores without funding",()=>{
  const db=new Database(":memory:");
  try{
    tables(db);
    db.exec("ALTER TABLE token_trades ADD COLUMN amount_sol REAL");
    const insert=db.prepare("INSERT INTO token_trades VALUES(?,?,?,?,?,?,?)");
    for(const [i,c] of [..."FGH"].entries()){
      const at=start-(i+1)*86400;
      db.prepare("INSERT INTO dev_tokens VALUES(?,?,?)").run(key(c),dev,at);
      for(const [j,w] of [buyer,other,sender].entries())
        insert.run(key(c),sig(String(j+2)),w,at+3,"buy",10,1);
      insert.run(key(c),sig("6"),buyer,at+301,"sell",10,i===2?0.5:2);
    }
    const read=()=>readWalletEvidence(db,mint,options);
    const r=read();
    assert.equal(r.smartMoney.qualifiedCount,1);
    assert.equal(r.smartMoney.examples[0].grossSol,1.5);
    assert.equal(r.smartMoney.score,null);
    assert.equal(r.smartMoney.status,"incomplete_funding");
    assert.match(walletHtml(r),/Smart Money/);
    for(const change of ["amount_sol=NULL","amount_tokens=9","timestamp="+(start-86400+3),
      "timestamp="+start]){
      db.exec("SAVEPOINT sample");
      db.prepare("UPDATE token_trades SET "+change+" WHERE mint=? AND type='sell'").run(key("F"));
      assert.equal(read().smartMoney.evaluatedCount,0);
      db.exec("ROLLBACK TO sample");
      db.exec("RELEASE sample");
    }
  }finally{db.close();}
});

test("smart money removes overlapping funding links once before display limits",()=>{
  const cohort=collectCohort(claims,[buy(buyer,10),buy(other,12,"3"),buy(sender,14,"4")],now);
  const history=[..."FGH"].map(c=>({mint:key(c),created:start-86400,buyers:[buyer,other,sender],
    closed:[buyer,other,sender].map(wallet=>({wallet,grossSol:1}))}));
  const links=[payment(buyer,dev,-4,"5"),payment(buyer,key("K"),-3,"6"),payment(other,key("K"),-2,"7")];
  const read=(prior,current=[dev,buyer,other,sender])=>
    summarizeWallets(mint,now,cohort,links,current,prior,1).smartMoney;
  const s=read(history);
  assert.equal(s.examples.length,1);
  assert.equal(s.qualifiedCount,3);
  assert.equal(s.linkedCount,2);
  assert.ok(Math.abs(s.score-100/3)<1e-9);
  assert.equal(read(history,[dev,buyer]).score,null);
  const losses=history.map((p,i)=>({...p,closed:p.closed.map(s=>({...s,grossSol:i===2?-2:1}))}));
  assert.equal(read(losses).score,0);
  assert.equal(read(losses).qualifiedCount,0);
  assert.equal(read([history[0],history[1],history[1]]).score,null);
  assert.equal(read([...history.slice(0,2),{...history[2],created:start-10}]).score,null);
});
