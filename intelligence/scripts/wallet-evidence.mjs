import { isSolanaPublicKey } from "@claude-project/contracts";
import { collectCohort, resolveCreator, summarizeWallets, validTrade, walletPolicy } from "../dist/wallet-research.js";
import { historicalExit,patternPolicy } from "../dist/launch-patterns.js";
import forensic from "../../solana-launcher/scripts/blockchain-forensics.cjs";

const { REVISION, DECODER_VERSION } = forensic;
const maxRows = 50000;
function bounded(stmt, ...args) {
  const rows = stmt.all(...args, maxRows + 1);
  if (rows.length > maxRows) throw new RangeError("wallet_evidence_limit");
  return rows;
}

function readClaims(db,tables,mint) {
  const rows = [];
  if (tables.has("dev_tokens")) rows.push(...db.prepare(
    "SELECT creator,created_at AS created,'dev_tokens' AS origin FROM dev_tokens WHERE mint=?"
  ).all(mint));
  if (tables.has("dev_forensics_analyses")) rows.push(...db.prepare(
    "SELECT DISTINCT creator,NULL AS created,'dev_forensics_analyses' AS origin FROM dev_forensics_analyses WHERE source_mint=?"
  ).all(mint));
  return rows;
}

// Match the native collector's getTokenTrades shadowing semantics. A legacy
// aggregate must never reappear just because a new fill falls outside a window.
function tradeReader(db,tables) {
  // Legacy databases may have neither slot nor Jito-tip columns.
  function optional(table) {
    const fields = new Set(db.prepare("SELECT name FROM pragma_table_info(?)").all(table).map(row=>row.name));
    return [fields.has("slot") ? "slot" : "NULL AS slot",
      fields.has("jito_tip_lamports") ? "jito_tip_lamports AS tipLamports" : "NULL AS tipLamports"].join(",");
  }
  const parts = [];
  if (tables.has("token_trade_fills")) parts.push(`
    SELECT signature,leg_index AS leg,trader AS wallet,type AS side,timestamp AS at,amount_tokens AS tokens,
      ${optional("token_trade_fills")}
    FROM token_trade_fills WHERE mint=? AND timestamp BETWEEN ? AND ? AND type IN ('buy','sell')`);
  if (tables.has("token_trades")) parts.push(`
    SELECT signature,0 AS leg,trader AS wallet,type AS side,timestamp AS at,amount_tokens AS tokens,
      ${optional("token_trades")}
    FROM token_trades l WHERE mint=? AND timestamp BETWEEN ? AND ? AND type IN ('buy','sell')
    ${parts.length ? "AND NOT EXISTS (SELECT 1 FROM token_trade_fills f WHERE f.mint=l.mint AND f.signature=l.signature)" : ""}`);
  if (!parts.length) return null;
  const query = db.prepare(parts.join(" UNION ALL ")+" LIMIT ?");
  return (mint,from,to) => bounded(query,...parts.flatMap(()=>[mint,from,to]));
}

// Require the same current revision as the native wallet decoder. Dirty
// projections, deleted events and undecoded signatures contribute no links.
const verifiedActivity = `
  FROM chain_forensic_activities a
  JOIN chain_forensic_wallet_sync s ON s.wallet=a.wallet AND s.raw_revision_sum>=0
    AND s.revision=? AND s.decoder_version=?
  JOIN chain_forensic_processed_signatures p ON p.wallet=a.wallet AND p.signature=a.signature
    AND p.revision=s.revision AND p.decoder_version=s.decoder_version AND p.undecoded_swap=0
  JOIN chain_seed_events e ON e.kind='wallet' AND e.address=a.wallet
    AND e.signature=a.signature AND e.raw_revision=p.raw_revision
    AND NOT EXISTS (SELECT 1 FROM chain_forensic_activities u WHERE u.wallet=a.wallet
      AND u.signature=a.signature AND u.kind='unpriced')`;

function forensicTrades(db,mint,from,to) {
  return bounded(db.prepare(`SELECT a.signature,a.leg_index AS leg,a.wallet,a.kind AS side,
    a.block_time AS at,a.amount_tokens AS tokens,a.slot ${verifiedActivity}
    WHERE a.mint=? AND a.kind IN ('buy','sell') AND a.block_time BETWEEN ? AND ? LIMIT ?`),
    REVISION,DECODER_VERSION,mint,from,to);
}

function readTradeWindow(db,read,forensicReady,mint,from,to) {
  const rows=read?read(mint,from,to):[];
  return rows.length || !forensicReady ? rows : forensicTrades(db,mint,from,to);
}

function transferSample(db,mint,cohort,enabled) {
  const ids = new Set(cohort.buyers.keys());
  if (cohort.creator.address) ids.add(cohort.creator.address);
  if (!enabled || !ids.size || cohort.start===null) return {current:[],links:[],available:false};
  const input = JSON.stringify([...ids]);
  const current = db.prepare(`SELECT wallet FROM chain_forensic_wallet_sync
    WHERE wallet IN (SELECT value FROM json_each(?)) AND revision=?
      AND decoder_version=? AND raw_revision_sum>=0`).all(input,REVISION,DECODER_VERSION).map(r=>r.wallet);
  const links = bounded(db.prepare(`SELECT a.wallet,a.counterparty,a.kind,a.block_time AS at,
    a.signature,a.amount_tokens AS quantity,a.mint ${verifiedActivity}
    WHERE a.wallet IN (SELECT value FROM json_each(?))
      AND a.block_time BETWEEN ? AND ?
      AND (a.kind IN ('sol_transfer_in','sol_transfer_out')
        OR (a.mint=? AND a.kind IN ('transfer_in','transfer_out'))) LIMIT ?`),
    REVISION,DECODER_VERSION,input,cohort.start-walletPolicy.fundingLookbackSeconds,
    cohort.start+walletPolicy.earlySeconds,mint);
  return {current,links,available:true};
}

const priorFundingMaxRows = 10000;

function priorFundingSample(db,created,buyerRows,creator,enabled) {
  const tracked=buyerRows.slice(0,walletPolicy.fundingGraphWalletLimit);
  const ids=new Set(tracked.map(b=>b.wallet));
  if(creator && Number.isSafeInteger(created))ids.add(creator);
  const base={candidateBuyerCount:buyerRows.length,trackedBuyerCount:tracked.length,
    trackedWalletCount:ids.size,truncated:buyerRows.length>tracked.length};
  if(!enabled || !ids.size)return {...base,available:false,status:"unavailable",
    currentWalletCount:0,transfers:[]};
  const input=JSON.stringify([...ids]);
  const current=db.prepare(`SELECT wallet FROM chain_forensic_wallet_sync
    WHERE wallet IN (SELECT value FROM json_each(?)) AND revision=?
      AND decoder_version=? AND raw_revision_sum>=0`).all(input,REVISION,DECODER_VERSION);
  const stmt=db.prepare(`SELECT a.wallet,a.counterparty,a.kind,a.block_time AS at,
    a.signature,a.amount_tokens AS quantity,a.mint ${verifiedActivity}
    WHERE a.wallet IN (SELECT value FROM json_each(?))
      AND a.block_time BETWEEN ? AND ? AND a.kind IN ('sol_transfer_in','sol_transfer_out')
    LIMIT ?`);
  const transfers=stmt.all(REVISION,DECODER_VERSION,input,
    created-walletPolicy.fundingLookbackSeconds,created+walletPolicy.earlySeconds,
    priorFundingMaxRows+1);
  if(transfers.length>priorFundingMaxRows)return {...base,available:false,status:"over_limit",
    currentWalletCount:current.length,transfers:[]};
  return {...base,available:true,
    status:current.length===0?"no_current_wallet_projections":
      transfers.length?"observed":"no_observed_links",
    currentWalletCount:current.length,transfers};
}

function previousLaunches(db,tables,read,mint,cohort,now,forensicReady) {
  const dev = cohort.creator.address;
  if ((!read && !forensicReady) || !dev || cohort.creator.created===null || cohort.launchTimeConflict) return [];
  const rows = db.prepare(`SELECT d.mint,d.created_at AS created FROM dev_tokens d
    WHERE d.creator=? AND d.mint<>? AND d.created_at>0 AND d.created_at<?
      AND NOT EXISTS (SELECT 1 FROM dev_tokens t WHERE t.mint=d.mint AND t.creator<>d.creator)
      ${tables.has("dev_forensics_analyses") ? "AND NOT EXISTS (SELECT 1 FROM dev_forensics_analyses f WHERE f.source_mint=d.mint AND f.creator<>d.creator)" : ""}
    ORDER BY d.created_at DESC,d.mint LIMIT ?`).all(dev,mint,cohort.creator.created,walletPolicy.priorLaunchLimit);
  return rows.filter(r=>isSolanaPublicKey(r.mint) && Number.isSafeInteger(r.created)).map(r=>{
    const completeEarlyEnd=r.created+walletPolicy.earlySeconds;
    if(completeEarlyEnd>cohort.creator.created)return {
      mint:r.mint,created:r.created,buyers:[],exit:"immature",cohortAvailable:false,
      cohortStatus:"incomplete_early_window",fundingAvailable:false,
      fundingStatus:"incomplete_early_window",fundingCandidateBuyerCount:0,
      fundingTrackedWalletCount:0,fundingCurrentWalletCount:0,fundingTruncated:false,
    };
    const end=completeEarlyEnd;
    let early;
    try {
      early = readTradeWindow(db,read,forensicReady,r.mint,r.created,end-1).filter(t=>validTrade(t,now));
    } catch (error) {
      if (error.message!=="wallet_evidence_limit") throw error;
      // The prior launch is omitted entirely rather than letting a partial
      // cohort create repeat-buyer evidence or abort the current report.
      return {mint:r.mint,created:r.created,buyers:[],exit:"over_limit",cohortAvailable:false,cohortStatus:"over_limit"};
    }
    const orderedEarly=early.slice().sort((a,b)=>a.at-b.at ||
      a.signature.localeCompare(b.signature) || a.leg-b.leg);
    const buyers = [...new Set(orderedEarly.filter(t=>t.side==="buy").map(t=>t.wallet))].sort();
    const firstBuys=new Map();
    for(const trade of orderedEarly){
      if(trade.side!=="buy" || trade.wallet===dev)continue;
      const row=firstBuys.get(trade.wallet)??{wallet:trade.wallet,first:trade.at,
        firstSignature:trade.signature,tokens:0};
      row.tokens+=trade.tokens;
      if(trade.at<row.first || (trade.at===row.first && trade.signature.localeCompare(row.firstSignature)<0)){
        row.first=trade.at;row.firstSignature=trade.signature;
      }
      firstBuys.set(trade.wallet,row);
    }
    const fundingBuyers=[...firstBuys.values()].sort((a,b)=>b.tokens-a.tokens ||
      a.first-b.first || a.wallet.localeCompare(b.wallet));
    const funding=priorFundingSample(db,r.created,fundingBuyers,dev,forensicReady);
    let exit = "immature";
    const horizon = r.created+walletPolicy.followSeconds;
    // The historical comparison must have ended before this launch.
    if (horizon<=cohort.creator.created) {
      exit = "sparse";
      if (buyers.filter(wallet=>wallet!==dev).length>=patternPolicy.minimumSellers) {
        try {
          const tail = readTradeWindow(db,read,forensicReady,r.mint,end,horizon-1).filter(t=>validTrade(t,now));
          exit = early.length+tail.length>maxRows ? "over_limit" :
            historicalExit([...early,...tail],r.created,dev,walletPolicy.earlySeconds,walletPolicy.followSeconds);
        } catch (error) {
          if (error.message!=="wallet_evidence_limit") throw error;
          exit="over_limit";
        }
      }
    }
    return {mint:r.mint,created:r.created,buyers,exit,cohortAvailable:true,
      fundingAvailable:funding.available,fundingStatus:funding.status,
      fundingBuyers:fundingBuyers.slice(0,walletPolicy.fundingGraphWalletLimit),
      fundingTransfers:funding.transfers,
      fundingCandidateBuyerCount:funding.candidateBuyerCount,
      fundingTrackedWalletCount:funding.trackedWalletCount,
      fundingCurrentWalletCount:funding.currentWalletCount,
      fundingTruncated:funding.truncated};
  });
}

// Local import of the existing chain-full response. Never infer the launch
// slot from the earliest trade surviving in this database.
export function launchAnchor(snapshot,mint,now) {
  if (snapshot===undefined) return null;
  if (snapshot?.full?.mint!==mint) throw new TypeError("launch_mint_mismatch");
  const evidence=snapshot.quality?.evidence?.launchHistory;
  if (!evidence || evidence.available!==true ||
      evidence.source!=="helius:getTransactionsForAddress+parseTransactions" ||
      !Number.isSafeInteger(evidence.launchSlot) || evidence.launchSlot<=0 ||
      !Number.isSafeInteger(evidence.earlyWindowMaxSlot) || evidence.earlyWindowMaxSlot<=evidence.launchSlot ||
      !Number.isSafeInteger(evidence.fetchedAt) || evidence.fetchedAt<=0 || evidence.fetchedAt>now*1000+999 ||
      evidence.coveragePct!==100) return null;
  return {slot:evidence.launchSlot,fetchedAt:evidence.fetchedAt};
}

export function readWalletEvidence(db,mint,{now=Math.floor(Date.now()/1000),limit=20,chainFull}={}) {
  if (!isSolanaPublicKey(mint)) throw new TypeError("invalid_mint");
  if (!Number.isInteger(limit) || limit<1 || limit>100) throw new RangeError("invalid_limit");
  if (!Number.isSafeInteger(now) || now<1 || now>8640000000000) throw new TypeError("invalid_clock");
  const launch=launchAnchor(chainFull,mint,now);
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name));
  const forensicReady = ["chain_forensic_wallet_sync","chain_forensic_processed_signatures",
    "chain_seed_events","chain_forensic_activities"].every(t=>tables.has(t));
  const read = tradeReader(db,tables);
  if (!read && !forensicReady) throw new Error("trade_schema_unavailable");
  const claims = readClaims(db,tables,mint);
  // Retain earlier rows to detect a conflicting creation time. Do not read
  // years of unrelated turnover after the end of the follow-up window.
  const created = resolveCreator(claims,now).created;
  const cutoff = created === null ? now : Math.min(now,created+walletPolicy.followSeconds-1);
  let trades = readTradeWindow(db,read,forensicReady,mint,1,cutoff);
  let tradeSource = trades.length ? "token_trade_tables" : "none";
  if (!trades.length && forensicReady) {
    trades = forensicTrades(db,mint,cutoff);
    if (trades.length) tradeSource = "current_forensic_activities";
  }
  const cohort = collectCohort(claims,trades,now);
  const {links,current,available:transferEvidenceAvailable} = transferSample(db,mint,cohort,forensicReady);
  const priorLaunchesQueryable=Boolean((read || forensicReady) && cohort.creator.address &&
    cohort.creator.created!==null && !cohort.launchTimeConflict);
  const prior = previousLaunches(db,tables,read,mint,cohort,now,forensicReady);
  return {
    ...summarizeWallets(mint,now,cohort,links,current,prior,limit,launch,transferEvidenceAvailable,priorLaunchesQueryable),
    sources:{launchEvidenceSupplied:chainFull!==undefined,tradeSource,tradeRows:trades.length,forensicSchemaPresent:forensicReady,
      creatorTables:["dev_tokens","dev_forensics_analyses"].filter(t=>tables.has(t)),
      priorLaunchesQueryable,
      priorLaunchesOverLimit:prior.filter(p=>p.cohortStatus==="over_limit").length,
      priorLaunchesIncompleteEarlyWindow:prior.filter(p=>p.cohortStatus==="incomplete_early_window").length,
      priorLaunchesWithObservedBuys:prior.filter(p=>p.cohortAvailable!==false && p.buyers.some(wallet=>wallet!==cohort.creator.address)).length,
      priorLaunchesWithFundingEvidence:prior.filter(p=>p.cohortAvailable!==false && p.fundingAvailable===true).length,
      priorLaunchesFundingUnavailable:prior.filter(p=>p.cohortAvailable!==false && p.fundingAvailable!==true).length},
  };
}
