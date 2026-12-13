import { isSolanaPublicKey } from "@claude-project/contracts";
import { collectCohort, resolveCreator, summarizeWallets, validTrade, walletPolicy } from "../dist/wallet-research.js";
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
  const parts = [];
  if (tables.has("token_trade_fills")) parts.push(`
    SELECT signature,leg_index AS leg,trader AS wallet,type AS side,timestamp AS at,amount_tokens AS tokens
    FROM token_trade_fills WHERE mint=? AND timestamp BETWEEN ? AND ? AND type IN ('buy','sell')`);
  if (tables.has("token_trades")) parts.push(`
    SELECT signature,0 AS leg,trader AS wallet,type AS side,timestamp AS at,amount_tokens AS tokens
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

function forensicTrades(db,mint,now) {
  return bounded(db.prepare(`SELECT a.signature,a.leg_index AS leg,a.wallet,a.kind AS side,
    a.block_time AS at,a.amount_tokens AS tokens ${verifiedActivity}
    WHERE a.mint=? AND a.kind IN ('buy','sell') AND a.block_time<=? LIMIT ?`),
    REVISION,DECODER_VERSION,mint,now);
}

function transferSample(db,mint,cohort,enabled) {
  const ids = new Set(cohort.buyers.keys());
  if (cohort.creator.address) ids.add(cohort.creator.address);
  if (!enabled || !ids.size || cohort.start===null) return {current:[],links:[]};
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
  return {current,links};
}

function previousLaunches(db,tables,read,mint,cohort,now) {
  const dev = cohort.creator.address;
  if (!read || !dev || cohort.creator.created===null || cohort.launchTimeConflict) return [];
  const rows = db.prepare(`SELECT d.mint,d.created_at AS created FROM dev_tokens d
    WHERE d.creator=? AND d.mint<>? AND d.created_at>0 AND d.created_at<?
      AND NOT EXISTS (SELECT 1 FROM dev_tokens t WHERE t.mint=d.mint AND t.creator<>d.creator)
      ${tables.has("dev_forensics_analyses") ? "AND NOT EXISTS (SELECT 1 FROM dev_forensics_analyses f WHERE f.source_mint=d.mint AND f.creator<>d.creator)" : ""}
    ORDER BY d.created_at DESC,d.mint LIMIT ?`).all(dev,mint,cohort.creator.created,walletPolicy.priorLaunchLimit);
  return rows.filter(r=>isSolanaPublicKey(r.mint) && Number.isSafeInteger(r.created)).map(r=>{
    const end = Math.min(r.created+walletPolicy.earlySeconds,cohort.creator.created);
    const buys = read(r.mint,r.created,end-1).filter(t=>t.side==="buy" && validTrade(t,now));
    return {mint:r.mint,buyers:[...new Set(buys.map(t=>t.wallet))]};
  });
}

export function readWalletEvidence(db,mint,{now=Math.floor(Date.now()/1000),limit=20}={}) {
  if (!isSolanaPublicKey(mint)) throw new TypeError("invalid_mint");
  if (!Number.isInteger(limit) || limit<1 || limit>100) throw new RangeError("invalid_limit");
  if (!Number.isSafeInteger(now) || now<1 || now>8640000000000) throw new TypeError("invalid_clock");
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
  let trades = read ? read(mint,1,cutoff) : [];
  let tradeSource = trades.length ? "token_trade_tables" : "none";
  if (!trades.length && forensicReady) {
    trades = forensicTrades(db,mint,cutoff);
    if (trades.length) tradeSource = "current_forensic_activities";
  }
  const cohort = collectCohort(claims,trades,now);
  const {links,current} = transferSample(db,mint,cohort,forensicReady);
  const prior = previousLaunches(db,tables,read,mint,cohort,now);
  return {
    ...summarizeWallets(mint,now,cohort,links,current,prior,limit),
    sources:{tradeSource,tradeRows:trades.length,forensicSchemaPresent:forensicReady,
      creatorTables:["dev_tokens","dev_forensics_analyses"].filter(t=>tables.has(t)),
      priorLaunchesWithObservedBuys:prior.filter(p=>p.buyers.length).length},
  };
}
