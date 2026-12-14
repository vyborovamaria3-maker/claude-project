"use strict";

// Bounded, read-only graph over locally retained parsed native SOL transfers.
// A shared sender or temporal cycle is a lead for review, never proof of control,
// laundering, wash trading, or profitability.
const { gunzipSync } = require("node:zlib");
const { createHash } = require("node:crypto");
const { isSolanaAddress } = require("./blockchain-seed-core.cjs");

const MAX_PAYLOAD = 512 * 1024;
const MAX_TRANSFERS = 50000;
const MAX_PAIRS = 20000;
const MAX_NODES = 10000;
const MAX_CYCLE_SEARCH_STEPS = 100000;
const MAX_CYCLES = 50;
const MAX_FUNDING_COHORTS = 50;
const LAMPORTS_PER_SOL = 1000000000n;
const MIN_CYCLE_LAMPORTS = 10000000n; // 0.01 SOL; explicit dust filter, not a risk threshold.
const MIN_FUNDING_LAMPORTS = 10000000n;

function integer(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  return typeof value === "string" && /^\d{1,30}$/.test(value) ? BigInt(value) : null;
}

function sol(lamports) {
  const whole = lamports / LAMPORTS_PER_SOL;
  const fraction = (lamports % LAMPORTS_PER_SOL).toString().padStart(9, "0").replace(/0+$/, "");
  return fraction ? whole.toString() + "." + fraction : whole.toString();
}

function decodeWalletEvent(row) {
  if (!Buffer.isBuffer(row.payload_gzip) || row.payload_gzip.length > MAX_PAYLOAD
      || !Number.isSafeInteger(row.payload_bytes) || row.payload_bytes < 1 || row.payload_bytes > MAX_PAYLOAD) {
    throw new Error("invalid payload size");
  }
  const raw = gunzipSync(row.payload_gzip, { maxOutputLength: row.payload_bytes });
  if (raw.length !== row.payload_bytes) throw new Error("payload size mismatch");
  const tx = JSON.parse(raw.toString("utf8"));
  if (!tx || typeof tx !== "object" || Array.isArray(tx) || tx.signature !== row.signature) {
    throw new Error("signature mismatch");
  }
  if (tx.nativeTransfers !== undefined && (!Array.isArray(tx.nativeTransfers)
      || tx.nativeTransfers.some(leg => !leg || typeof leg !== "object" || Array.isArray(leg)))) {
    throw new Error("invalid native transfers");
  }
  const hash = typeof row.payload_hash === "string" && /^[a-f0-9]{64}$/i.test(row.payload_hash)
    ? row.payload_hash.toLowerCase()
    : createHash("sha256").update(raw).digest("hex");
  return { tx, hash };
}

function timeReason(target, now, staleMs) {
  const reasons = [];
  if (target.last_success_at == null) reasons.push("never_collected");
  if (!target.backfill_complete) reasons.push("backfill_pending");
  if (target.possible_gap || target.forward_cursor) reasons.push("catchup_gap");
  if (target.last_error) reasons.push("collector_error");
  if (target.last_success_at != null && now - target.last_success_at > staleMs) reasons.push("stale");
  return reasons;
}

function buildWalletFlowGraph(db, input = {}) {
  const options = {
    since: null, until: null, maxWallets: 100, maxEventsPerWallet: 1000,
    maxBytes: 16 * 1024 * 1024, now: Date.now(), staleMs: 24 * 3600000,
    cycleWindowSec: 86400, ...input,
  };
  for (const [key, min, max] of [
    ["maxWallets", 1, 100], ["maxEventsPerWallet", 1, 1000],
    ["maxBytes", 1, 16 * 1024 * 1024], ["now", 0, Number.MAX_SAFE_INTEGER],
    ["staleMs", 1, 30 * 86400000], ["cycleWindowSec", 60, 7 * 86400],
  ]) {
    if (!Number.isSafeInteger(options[key]) || options[key] < min || options[key] > max) {
      throw new Error("Invalid wallet graph option: " + key);
    }
  }
  for (const key of ["since", "until"]) {
    if (options[key] !== null && (!Number.isSafeInteger(options[key]) || options[key] < 0)) {
      throw new Error("Invalid wallet graph option: " + key);
    }
  }
  if (options.since !== null && options.until !== null && options.since >= options.until) {
    throw new Error("since must precede until");
  }

  const totalWalletTargets = db.prepare(
    "SELECT COUNT(*) AS n FROM chain_seed_targets WHERE kind='wallet' AND source_mask<>0"
  ).get().n;
  const targets = db.prepare(
    "SELECT * FROM chain_seed_targets WHERE kind='wallet' AND source_mask<>0 ORDER BY priority DESC,address LIMIT ?"
  ).all(options.maxWallets);
  const tracked = new Set(targets.map(row => row.address).filter(isSolanaAddress));
  const events = new Map();
  const conflictingSignatures = new Set();
  const coverageReasons = new Set();
  const coverage = {
    source: "stored_provider_wallet_address_history",
    chainComplete: false,
    totalWalletTargets,
    scannedWalletTargets: targets.length,
    omittedWalletTargets: Math.max(0, totalWalletTargets - targets.length),
    targetsWithBackfillPending: 0,
    targetsWithCatchupGaps: 0,
    targetsStaleOrNeverCollected: 0,
    eventsInWindow: 0,
    scannedEventRows: 0,
    uniqueSignatures: 0,
    duplicateEventRows: 0,
    conflictingSignatures: 0,
    failedTransactions: 0,
    corruptEvents: 0,
    unknownTimeEvents: 0,
    invalidTransferLegs: 0,
    ignoredSelfTransfers: 0,
    omittedEvents: 0,
    payloadBytesRead: 0,
    payloadBudgetReached: false,
    transferLimitReached: false,
    edgeLimitReached: false,
    cycleSearchTruncated: false,
    cycleSearchSteps: 0,
    invalidWalletTargets: 0,
    nodeLimitReached: false,
    reasons: [],
  };
  coverage.invalidWalletTargets = targets.length - tracked.size;
  if (coverage.invalidWalletTargets) coverageReasons.add("invalid_wallet_target");
  if (coverage.omittedWalletTargets) coverageReasons.add("wallet_target_limit");

  let remainingBytes = options.maxBytes;
  const rowsByWallet = db.prepare(
    "SELECT signature,block_time,slot,payload_gzip,payload_bytes,payload_hash FROM chain_seed_events " +
    "WHERE kind='wallet' AND address=? AND (? IS NULL OR block_time>=?) AND (? IS NULL OR block_time<?) " +
    "ORDER BY block_time DESC,signature LIMIT ?"
  );
  const countsByWallet = db.prepare(
    "SELECT COUNT(*) AS n FROM chain_seed_events WHERE kind='wallet' AND address=? " +
    "AND (? IS NULL OR block_time>=?) AND (? IS NULL OR block_time<?)"
  );
  const unknownByWallet = db.prepare(
    "SELECT COUNT(*) AS n FROM chain_seed_events WHERE kind='wallet' AND address=? AND block_time IS NULL"
  );

  for (const target of targets) {
    const reasons = timeReason(target, options.now, options.staleMs);
    for (const reason of reasons) coverageReasons.add(reason);
    if (reasons.includes("backfill_pending")) coverage.targetsWithBackfillPending++;
    if (reasons.includes("catchup_gap")) coverage.targetsWithCatchupGaps++;
    if (reasons.includes("stale") || reasons.includes("never_collected")) coverage.targetsStaleOrNeverCollected++;

    const count = countsByWallet.get(target.address, options.since, options.since, options.until, options.until).n;
    coverage.eventsInWindow += count;
    coverage.unknownTimeEvents += unknownByWallet.get(target.address).n;
    let scannedForWallet = 0;
    for (const row of rowsByWallet.iterate(
      target.address, options.since, options.since, options.until, options.until, options.maxEventsPerWallet
    )) {
      if (!Number.isSafeInteger(row.payload_bytes) || row.payload_bytes < 1 || row.payload_bytes > MAX_PAYLOAD) {
        coverage.scannedEventRows++;
        scannedForWallet++;
        coverage.corruptEvents++;
        continue;
      }
      if (row.payload_bytes > remainingBytes) {
        coverage.payloadBudgetReached = true;
        coverageReasons.add("graph_payload_budget");
        break;
      }
      remainingBytes -= row.payload_bytes;
      coverage.payloadBytesRead += row.payload_bytes;
      coverage.scannedEventRows++;
      scannedForWallet++;
      let decoded;
      try {
        decoded = decodeWalletEvent(row);
      } catch {
        coverage.corruptEvents++;
        continue;
      }
      if (conflictingSignatures.has(row.signature)) continue;
      const existing = events.get(row.signature);
      if (existing) {
        if (existing.hash !== decoded.hash || existing.blockTime !== row.block_time || existing.slot !== row.slot) {
          events.delete(row.signature);
          conflictingSignatures.add(row.signature);
          coverage.conflictingSignatures++;
        } else {
          existing.observedWallets.add(target.address);
          coverage.duplicateEventRows++;
        }
      } else {
        events.set(row.signature, {
          hash: decoded.hash, tx: decoded.tx, blockTime: row.block_time,
          slot: row.slot, observedWallets: new Set([target.address]),
        });
      }
    }
    coverage.omittedEvents += Math.max(0, count - scannedForWallet);
    if (count > scannedForWallet && !coverage.payloadBudgetReached) coverageReasons.add("graph_event_limit");
  }
  coverage.uniqueSignatures = events.size;
  if (coverage.unknownTimeEvents) coverageReasons.add("undated_events_excluded");
  if (coverage.corruptEvents) coverageReasons.add("corrupt_evidence");
  if (coverage.conflictingSignatures) coverageReasons.add("conflicting_raw_revisions");

  const transfers = [];
  for (const [signature, event] of events) {
    const tx = event.tx;
    if (tx.transactionError != null) {
      coverage.failedTransactions++;
      continue;
    }
    if (!Number.isSafeInteger(event.blockTime) || event.blockTime < 0) continue;
    for (let legIndex = 0; legIndex < (tx.nativeTransfers || []).length; legIndex++) {
      const leg = tx.nativeTransfers[legIndex];
      const from = leg.fromUserAccount, to = leg.toUserAccount, amount = integer(leg.amount);
      if (!event.observedWallets.has(from) && !event.observedWallets.has(to)) continue;
      if (!isSolanaAddress(from) || !isSolanaAddress(to) || amount === null || amount <= 0n) {
        coverage.invalidTransferLegs++;
        continue;
      }
      if (from === to) {
        coverage.ignoredSelfTransfers++;
        continue;
      }
      // Retain only legs touching the address whose history supplied this transaction.
      if (!event.observedWallets.has(from) && !event.observedWallets.has(to)) continue;
      if (transfers.length >= MAX_TRANSFERS) {
        coverage.transferLimitReached = true;
        coverageReasons.add("graph_transfer_limit");
        break;
      }
      transfers.push({
        from, to, lamports: amount, signature, legIndex,
        blockTime: event.blockTime, slot: Number.isSafeInteger(event.slot) ? event.slot : null,
      });
    }
    if (coverage.transferLimitReached) break;
  }

  const edgeMap = new Map();
  const nodeMap = new Map();
  function node(address) {
    let row = nodeMap.get(address);
    if (!row && nodeMap.size < MAX_NODES) {
      row = { wallet: address, tracked: tracked.has(address), inCount: 0, outCount: 0, inLamports: 0n, outLamports: 0n };
      nodeMap.set(address, row);
    }
    return row;
  }
  for (const transfer of transfers) {
    const key = transfer.from + "\0" + transfer.to;
    let edge = edgeMap.get(key);
    if (!edge && edgeMap.size < MAX_PAIRS) {
      edge = {
        from: transfer.from, to: transfer.to, transferCount: 0,
        totalLamports: 0n, signatures: new Set(), firstBlockTime: transfer.blockTime,
        lastBlockTime: transfer.blockTime, examples: [],
      };
      edgeMap.set(key, edge);
    } else if (!edge) {
      coverage.edgeLimitReached = true;
      coverageReasons.add("graph_edge_limit");
      continue;
    }
    edge.transferCount++;
    edge.totalLamports += transfer.lamports;
    edge.signatures.add(transfer.signature);
    edge.firstBlockTime = Math.min(edge.firstBlockTime, transfer.blockTime);
    edge.lastBlockTime = Math.max(edge.lastBlockTime, transfer.blockTime);
    if (edge.examples.length < 5) edge.examples.push({
      signature: transfer.signature, legIndex: transfer.legIndex,
      blockTime: transfer.blockTime, amountLamports: transfer.lamports.toString(),
      amountSol: sol(transfer.lamports),
    });
    const fromNode = node(transfer.from), toNode = node(transfer.to);
    if (!fromNode || !toNode) { coverage.nodeLimitReached = true; coverageReasons.add("graph_node_limit"); }
    if (fromNode) { fromNode.outCount++; fromNode.outLamports += transfer.lamports; }
    if (toNode) { toNode.inCount++; toNode.inLamports += transfer.lamports; }
  }

  const edges = [...edgeMap.values()].map(edge => ({
    from: edge.from, to: edge.to, fromTracked: tracked.has(edge.from), toTracked: tracked.has(edge.to),
    transferCount: edge.transferCount, uniqueSignatures: edge.signatures.size,
    totalLamports: edge.totalLamports.toString(), totalSol: sol(edge.totalLamports),
    firstBlockTime: edge.firstBlockTime, lastBlockTime: edge.lastBlockTime,
    examples: edge.examples,
  })).sort((a, b) => {
    const left = BigInt(a.totalLamports), right = BigInt(b.totalLamports);
    return left === right ? a.from.localeCompare(b.from) || a.to.localeCompare(b.to) : left > right ? -1 : 1;
  });

  const fundingBySender = new Map();
  for (const transfer of transfers) {
    if (!tracked.has(transfer.to) || transfer.lamports < MIN_FUNDING_LAMPORTS) continue;
    let sender = fundingBySender.get(transfer.from);
    if (!sender) {
      sender = { recipients: new Map(), transferCount: 0, totalLamports: 0n, firstBlockTime: transfer.blockTime, lastBlockTime: transfer.blockTime, signatures: new Set() };
      fundingBySender.set(transfer.from, sender);
    }
    let recipient = sender.recipients.get(transfer.to);
    if (!recipient) recipient = { lamports: 0n, transferCount: 0, signatures: new Set() };
    recipient.lamports += transfer.lamports;
    recipient.transferCount++;
    recipient.signatures.add(transfer.signature);
    sender.recipients.set(transfer.to, recipient);
    sender.transferCount++;
    sender.totalLamports += transfer.lamports;
    sender.firstBlockTime = Math.min(sender.firstBlockTime, transfer.blockTime);
    sender.lastBlockTime = Math.max(sender.lastBlockTime, transfer.blockTime);
    sender.signatures.add(transfer.signature);
  }
  const fundingCohorts = [...fundingBySender.entries()]
    .filter(([, row]) => row.recipients.size >= 3)
    .map(([sender, row]) => ({
      sender, senderTracked: tracked.has(sender), trackedRecipientCount: row.recipients.size,
      transferCount: row.transferCount, uniqueSignatures: row.signatures.size,
      totalLamports: row.totalLamports.toString(), totalSol: sol(row.totalLamports),
      firstBlockTime: row.firstBlockTime, lastBlockTime: row.lastBlockTime,
      recipients: [...row.recipients.entries()].map(([wallet, value]) => ({
        wallet, transferCount: value.transferCount, uniqueSignatures: value.signatures.size,
        lamports: value.lamports.toString(), sol: sol(value.lamports),
      })).sort((a, b) => {
        const left = BigInt(a.lamports), right = BigInt(b.lamports);
        return left === right ? a.wallet.localeCompare(b.wallet) : left > right ? -1 : 1;
      }).slice(0, 20),
      exampleSignatures: [...row.signatures].slice(0, 10),
      classification: "shared_funding_source_candidate",
    }))
    .sort((a, b) => b.trackedRecipientCount - a.trackedRecipientCount ||
      (BigInt(a.totalLamports) === BigInt(b.totalLamports) ? a.sender.localeCompare(b.sender) :
        BigInt(a.totalLamports) > BigInt(b.totalLamports) ? -1 : 1))
    .slice(0, MAX_FUNDING_COHORTS);

  const adjacency = new Map();
  for (const transfer of transfers) {
    if (!tracked.has(transfer.from) || !tracked.has(transfer.to) || transfer.lamports < MIN_CYCLE_LAMPORTS) continue;
    let list = adjacency.get(transfer.from);
    if (!list) { list = []; adjacency.set(transfer.from, list); }
    list.push(transfer);
  }
  for (const list of adjacency.values()) list.sort((a, b) =>
    a.blockTime - b.blockTime || a.signature.localeCompare(b.signature) || a.legIndex - b.legIndex);

  const cycles = [];
  const seenCycles = new Set();
  let searchTruncated = false;
  function dfs(start, current, wallets, path, firstTime) {
    if (path.length >= 4 || searchTruncated || cycles.length >= MAX_CYCLES) return;
    for (const transfer of adjacency.get(current) || []) {
      coverage.cycleSearchSteps++;
      if (coverage.cycleSearchSteps > MAX_CYCLE_SEARCH_STEPS) {
        searchTruncated = true;
        return;
      }
      if (path.some(previous => previous.signature === transfer.signature)) continue;
      if (path.length && transfer.blockTime <= path[path.length - 1].blockTime) continue;
      if (transfer.blockTime - firstTime > options.cycleWindowSec) continue;
      if (transfer.to === start) {
        if (path.length + 1 < 2) continue;
        const fullPath = [...path, transfer];
        const key = fullPath.map(edge => edge.signature + ":" + edge.legIndex).join("|");
        if (seenCycles.has(key)) continue;
        seenCycles.add(key);
        const allAmounts = fullPath.map(edge => edge.lamports);
        const minAmount = allAmounts.reduce((a, b) => a < b ? a : b);
        const maxAmount = allAmounts.reduce((a, b) => a > b ? a : b);
        cycles.push({
          wallets, hopCount: fullPath.length,
          firstBlockTime: fullPath[0].blockTime, lastBlockTime: fullPath[fullPath.length - 1].blockTime,
          windowSec: fullPath[fullPath.length - 1].blockTime - fullPath[0].blockTime,
          minTransferLamports: minAmount.toString(), maxTransferLamports: maxAmount.toString(),
          transfers: fullPath.map(edge => ({
            from: edge.from, to: edge.to, signature: edge.signature, legIndex: edge.legIndex,
            blockTime: edge.blockTime, amountLamports: edge.lamports.toString(), amountSol: sol(edge.lamports),
          })),
          classification: "temporal_cycle_candidate",
        });
        if (cycles.length >= MAX_CYCLES) searchTruncated = true;
      } else if (!wallets.includes(transfer.to) && path.length + 1 < 4) {
        dfs(start, transfer.to, [...wallets, transfer.to], [...path, transfer], firstTime);
      }
      if (searchTruncated) return;
    }
  }
  for (const start of [...tracked].sort()) {
    if (searchTruncated || cycles.length >= MAX_CYCLES) break;
    for (const first of adjacency.get(start) || []) {
      dfs(start, first.to, [start, first.to], [first], first.blockTime);
      if (searchTruncated || cycles.length >= MAX_CYCLES) break;
    }
  }
  if (searchTruncated) {
    coverage.cycleSearchTruncated = true;
    coverageReasons.add("cycle_search_budget");
  }

  const nodes = [...nodeMap.values()].map(row => ({
    wallet: row.wallet, tracked: row.tracked,
    inCount: row.inCount, outCount: row.outCount,
    inLamports: row.inLamports.toString(), inSol: sol(row.inLamports),
    outLamports: row.outLamports.toString(), outSol: sol(row.outLamports),
  })).sort((a, b) => (b.inCount + b.outCount) - (a.inCount + a.outCount) || a.wallet.localeCompare(b.wallet));

  coverage.reasons = [...coverageReasons].sort();
  return {
    version: 1,
    generatedAtMs: options.now,
    window: { sinceInclusiveSeconds: options.since, untilExclusiveSeconds: options.until },
    policy: {
      maxWallets: options.maxWallets, maxEventsPerWallet: options.maxEventsPerWallet,
      maxBytes: options.maxBytes, cycleWindowSec: options.cycleWindowSec,
      minimumCycleTransferLamports: MIN_CYCLE_LAMPORTS.toString(),
      minimumFundingTransferLamports: MIN_FUNDING_LAMPORTS.toString(),
      minimumSharedFundingRecipients: 3,
      maxCycleHops: 4,
    },
    coverage: {
      ...coverage,
      omittedWalletTargets: Math.max(0, totalWalletTargets - targets.length),
      payloadBytesRemaining: remainingBytes,
    },
    summary: {
      trackedWallets: tracked.size, observedTransferLegs: transfers.length,
      directedEdges: edgeMap.size, externalCounterparties: nodes.filter(node => !node.tracked).length,
      sharedFundingSourceCandidates: fundingCohorts.length,
      temporalCycleCandidates: cycles.length,
    },
    nodes: nodes.slice(0, 500),
    edges: edges.slice(0, 500),
    fundingCohorts,
    cycles,
    limitations: [
      "Only parsed nativeTransfers found in retained wallet-address histories are considered; this is not a complete Solana ledger.",
      "The same transaction is deduplicated by signature and conflicting raw revisions are excluded.",
      "A shared sender does not prove common ownership, coordination, or malicious intent.",
      "Temporal cycles are candidate transfer paths, not proof of returned capital, wash trading, laundering, or artificial volume.",
      "Native transfer amounts are gross lamports; fees, rent, swaps, token transfers, balances, and PnL are separate.",
      "Provider observations have not been independently reconciled against an archival RPC or complete finalized ledger.",
    ],
  };
}

module.exports = { buildWalletFlowGraph, integer, sol, decodeWalletEvent };
