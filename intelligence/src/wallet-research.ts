import { isSolanaPublicKey, isSolanaSignature } from "@claude-project/contracts";

import { analyzeLaunchPatterns, type HistoricalExit, type LaunchAnchor, type PatternTrade } from "./launch-patterns.js";

export const walletPolicy = {
  version: "wallet-research-v1",
  earlySeconds: 300, followSeconds: 86400, fundingLookbackSeconds: 86400,
  minimumSolTransfer: 0.0001, priorLaunchLimit: 20,
  commonSenderThreshold: 5,
} as const;

type Claim = { creator: string; created: number | null; origin: string };
type Trade = PatternTrade;
type Transfer = {
  wallet: string; counterparty: string; kind: string; at: number; signature: string;
  quantity: number; mint: string;
};
type Link = { from: string; to: string; asset: "SOL" | "token"; at: number; signature: string };
type PriorLaunch = { mint: string; created?: number; buyers: string[]; exit?: HistoricalExit; cohortAvailable?: boolean };
type Buyer = { wallet: string; first: number; firstSignature: string; tokens: number; fills: number };
const validTime = (n: number, now: number) => Number.isSafeInteger(n) && n > 0 && n <= now;
const positive = (n: number) => Number.isFinite(n) && n > 0;
const byTime = (a: Trade, b: Trade) => a.at - b.at || a.signature.localeCompare(b.signature) || a.leg - b.leg;
const wsol = "So11111111111111111111111111111111111111112";

export function resolveCreator(rows: Claim[], now: number) {
  const claims = rows.filter(row => isSolanaPublicKey(row.creator));
  const addresses = new Set(claims.map(c => c.creator));
  const address = addresses.size === 1 ? claims[0]!.creator : null;
  const times = new Set(claims.flatMap(c => c.created !== null && validTime(c.created,now) ? [c.created] : []));
  return {
    address, status: addresses.size > 1 ? "conflict" : address ? "stored_claim" : "missing",
    claims: claims.map(c => ({ address:c.creator, origin:c.origin })),
    invalidClaims:rows.length-claims.length,
    created:address && times.size === 1 ? [...times][0]! : null,
  };
}

export function validTrade(t: Trade, now: number): boolean {
  return isSolanaPublicKey(t.wallet) && isSolanaSignature(t.signature) &&
    validTime(t.at,now) && positive(t.tokens) && (t.side === "buy" || t.side === "sell") &&
    Number.isSafeInteger(t.leg) && t.leg >= 0;
}

function sales(rows: Trade[]) {
  if (!rows.length) return null;
  return {
    observedFills:rows.length, tokens:rows.reduce((s,r) => s+r.tokens,0),
    firstAt:rows[0]!.at, firstSignature:rows[0]!.signature,
  };
}

// Inputs are the current materialized fills for a single mint. The SQL reader
// resolves legacy vs indexed fills before this stage.
export function collectCohort(claims: Claim[], trades: Trade[], now: number) {
  const creator = resolveCreator(claims, now);
  const valid = trades.filter(t => validTrade(t,now)).sort(byTime);
  const firstObserved = valid.find(t => t.side === "buy")?.at ?? null;
  const conflict = creator.created !== null && firstObserved !== null && firstObserved < creator.created;
  const launch = conflict ? null : creator.created;
  const start = launch ?? firstObserved;
  const buyers = new Map<string,Buyer>();
  const windowTrades:Trade[] = [];
  const sellRows = new Map<string,Trade[]>();
  if (start !== null) {
    for (const t of valid) {
      const age = t.at - start;
      if (age < 0 || age >= walletPolicy.followSeconds) continue;
      windowTrades.push(t);
      if (t.side === "sell") {
        if (!sellRows.has(t.wallet)) sellRows.set(t.wallet,[]);
        sellRows.get(t.wallet)!.push(t);
      } else if (age < walletPolicy.earlySeconds) {
        const row = buyers.get(t.wallet) ?? {
          wallet:t.wallet, first:t.at, firstSignature:t.signature, tokens:0, fills:0,
        };
        row.tokens += t.tokens;
        row.fills++;
        buyers.set(t.wallet,row);
      }
    }
  }
  return {
    creator, start, buyers, sellRows, windowTrades, invalidTrades:trades.length-valid.length,
    launchTimeConflict:conflict,
    anchor:launch !== null ? "stored_creation" : start !== null ? "first_observed_buy" : "missing",
    earlyElapsed:start === null ? null : now >= start + walletPolicy.earlySeconds,
    followElapsed:start === null ? null : now >= start + walletPolicy.followSeconds,
  };
}

// Count one relationship per transaction, asset and directed pair, even if
// both participants were observed or several legs of the same payment exist.
function transferLinks(rows: Transfer[], mint: string, now: number) {
  const links = new Map<string,Link>();
  const conflicts = new Set<string>();
  let discarded = 0;
  for (const t of rows) {
    const sol = t.kind === "sol_transfer_in" || t.kind === "sol_transfer_out";
    if (!validTime(t.at,now) || !positive(t.quantity) || !isSolanaSignature(t.signature) ||
        !isSolanaPublicKey(t.wallet) || !isSolanaPublicKey(t.counterparty) || t.wallet === t.counterparty ||
        (sol ? t.mint !== wsol || t.quantity < walletPolicy.minimumSolTransfer :
          t.mint !== mint || !["transfer_in","transfer_out"].includes(t.kind))) {
      discarded++;
      continue;
    }
    const [from,to]: [string,string] = t.kind.endsWith("_in") ? [t.counterparty,t.wallet] : [t.wallet,t.counterparty];
    const asset = sol ? "SOL" : "token";
    const key = [t.signature,asset,from,to].join("/");
    const existing = links.get(key);
    if (existing && existing.at !== t.at) conflicts.add(key);
    links.set(key,{from,to,asset,at:t.at,signature:t.signature});
  }
  for (const key of conflicts) links.delete(key);
  return {
    links:[...links.values()].sort((a,b)=>a.at-b.at || a.signature.localeCompare(b.signature)),
    discarded, conflicts:conflicts.size,
  };
}

export function summarizeWallets(
  mint: string, now: number, cohort: ReturnType<typeof collectCohort>,
  transfers: Transfer[], currentWallets: string[], prior: PriorLaunch[], limit: number,
  launch: LaunchAnchor | null = null,
) {
  const {creator,buyers,sellRows,start} = cohort;
  const {links,discarded,conflicts} = transferLinks(transfers,mint,now);
  const current = new Set(currentWallets);
  const dev = creator.address;
  const candidates = [...buyers.values()].filter(b => b.wallet !== dev);
  const before = (edge: Link, time: number) =>
    edge.at < time && edge.at >= time - walletPolicy.fundingLookbackSeconds;
  const creatorSenders = new Map<string,Link>();
  const inbound = new Map<string,Link[]>();
  const recipients = new Map<string,Set<string>>();
  for (const link of links) {
    if (link.to === dev && creator.created !== null && !cohort.launchTimeConflict &&
        link.asset === "SOL" && before(link,creator.created)) creatorSenders.set(link.from,link);
    const buyer = buyers.get(link.to);
    if (!buyer || buyer.wallet === dev || !before(link,buyer.first) || link.signature === buyer.firstSignature) continue;
    if (!inbound.has(link.to)) inbound.set(link.to,[]);
    inbound.get(link.to)!.push(link);
    if (link.asset !== "SOL") continue;
    if (!recipients.has(link.from)) recipients.set(link.from,new Set());
    recipients.get(link.from)!.add(link.to);
  }
  const repeat = new Map<string,Set<string>>();
  for (const launch of prior) {
    if (launch.cohortAvailable===false) continue;
    for (const wallet of launch.buyers) {
      if (!repeat.has(wallet)) repeat.set(wallet,new Set());
      repeat.get(wallet)!.add(launch.mint);
    }
  }
  const amounts = [...buyers.values()].map(b=>b.tokens).sort((a,b)=>b-a);
  const total = amounts.reduce((a,b)=>a+b,0);
  if (!Number.isFinite(total)) throw new RangeError("invalid_buy_total");
  const profiles = candidates.map(b => {
    const received = inbound.get(b.wallet) ?? [];
    const direct = received.filter(l=>l.from === dev);
    const shared = received.flatMap(link=>{
      const toCreator = creatorSenders.get(link.from);
      if (link.asset !== "SOL" || !toCreator || link.from === b.wallet) return [];
      const observedRecipients = recipients.get(link.from)!.size;
      return [{sender:link.from,toCreator,toBuyer:link,observedRecipients,
        broad:observedRecipients >= walletPolicy.commonSenderThreshold}];
    });
    const priorMints = [...(repeat.get(b.wallet) ?? [])];
    const evidence: string[] = [];
    if (direct.length) evidence.push("creator_transfer_before_buy");
    if (shared.length) evidence.push("common_sol_sender");
    if (priorMints.length) evidence.push("repeat_early_buyer");
    // A queue for manual review, never a determination of control or intent.
    const review = direct.length > 0 || (priorMints.length > 0 && shared.some(s=>!s.broad));
    const later = (sellRows.get(b.wallet) ?? []).filter(s=>s.at>b.first && s.signature!==b.firstSignature);
    return {
      wallet:b.wallet, firstBuyAt:b.first, firstBuySignature:b.firstSignature, delaySeconds:b.first-start!,
      earlyBuyFills:b.fills, earlyBuyTokens:b.tokens, observedBuySharePct:100*(b.tokens/total),
      laterSales:sales(later), evidence, review, priorMints,
      walletProjectionCurrent:current.has(b.wallet),
      directTransfers:direct.slice(0,5), directTransferCount:direct.length,
      sharedSenders:shared.slice(0,5), sharedTransferCount:shared.length,
    };
  }).sort((a,b)=>Number(b.review)-Number(a.review) || b.evidence.length-a.evidence.length ||
    a.firstBuyAt-b.firstBuyAt || a.wallet.localeCompare(b.wallet));
  const share = (tokens:number) => total>0 ? 100*(tokens/total) : null;
  const sumMembers = (members:Iterable<string>) => {
    let tokens=0;
    for (const wallet of members) tokens+=buyers.get(wallet)!.tokens;
    return tokens;
  };
  const narrowMembers=new Set<string>();
  const broadMembers=new Set<string>();
  const groups = [...recipients].filter(([,members])=>members.size>1)
    .map(([sender,members])=>{
      const broad=members.size>=walletPolicy.commonSenderThreshold;
      for (const wallet of members) (broad?broadMembers:narrowMembers).add(wallet);
      const earlyBuyTokens=sumMembers(members);
      return {sender,recipientCount:members.size,broad,earlyBuyTokens,
        observedBuySharePct:share(earlyBuyTokens),members:[...members].sort().slice(0,limit)};
    })
    .sort((a,b)=>b.recipientCount-a.recipientCount || a.sender.localeCompare(b.sender));
  // Compare the current non-creator early-buyer cohort with each eligible
  // prior launch. This is observed recurrence, not proof of common control.
  const candidateTotal=candidates.reduce((sum,b)=>sum+b.tokens,0);
  const repeatCandidates=profiles.filter(p=>p.priorMints.length>0);
  const multiLaunchCandidates=profiles.filter(p=>p.priorMints.length>=2);
  const cohortOverlaps=prior.filter(p=>p.cohortAvailable!==false).map(p=>{
    const priorWallets=new Set(p.buyers.filter(wallet=>wallet!==dev));
    const members=candidates.filter(b=>priorWallets.has(b.wallet))
      .sort((a,b)=>b.tokens-a.tokens || a.first-b.first || a.wallet.localeCompare(b.wallet));
    const currentBuyTokens=members.reduce((sum,b)=>sum+b.tokens,0);
    return {
      mint:p.mint,created:p.created??null,priorBuyerCount:priorWallets.size,
      repeatBuyerCount:members.length,currentBuyTokens,
      currentBuySharePct:candidateTotal>0?100*(currentBuyTokens/candidateTotal):null,
      members:members.slice(0,limit).map(b=>({wallet:b.wallet,currentBuyTokens:b.tokens,
        priorLaunchCount:repeat.get(b.wallet)?.size??0})),
    };
  }).filter(p=>p.repeatBuyerCount>0)
    .sort((a,b)=>b.repeatBuyerCount-a.repeatBuyerCount || b.currentBuyTokens-a.currentBuyTokens ||
      (b.created??0)-(a.created??0) || a.mint.localeCompare(b.mint));
  const repeatHistory={
    policy:"recurrent-early-buyer-cohort-v1",
    priorLaunchesExamined:prior.length,
    priorLaunchesWithObservedBuyers:prior.filter(p=>p.cohortAvailable!==false && p.buyers.some(wallet=>wallet!==dev)).length,
    priorLaunchesOverLimit:prior.filter(p=>p.cohortAvailable===false).length,
    repeatBuyerCount:repeatCandidates.length,
    repeatBuyerCurrentBuySharePct:candidateTotal>0 && repeatCandidates.length
      ? 100*(repeatCandidates.reduce((sum,p)=>sum+p.earlyBuyTokens,0)/candidateTotal):null,
    multiLaunchBuyerCount:multiLaunchCandidates.length,
    multiLaunchBuyerCurrentBuySharePct:candidateTotal>0 && multiLaunchCandidates.length
      ? 100*(multiLaunchCandidates.reduce((sum,p)=>sum+p.earlyBuyTokens,0)/candidateTotal):null,
    cohorts:cohortOverlaps.slice(0,10),
  };
  const directMembers=new Set(profiles.filter(p=>p.directTransferCount>0).map(p=>p.wallet));
  const linkedMembers=new Set([...directMembers,...narrowMembers]);
  const overlap=[...directMembers].filter(wallet=>narrowMembers.has(wallet)).length;
  const hhi=total>0 ? amounts.reduce((sum,n)=>sum+(n/total)**2,0) : null;
  // Observed purchases by addresses, not balances, supply or common ownership.
  // Funding groups may overlap: the combined amount uses a union, not a sum.
  const concentration={
    policy:"observed-buy-concentration-v1",
    topOneBuySharePct:total>0 ? share(amounts[0]!) : null,
    topTenBuySharePct:share(amounts.slice(0,10).reduce((a,b)=>a+b,0)),
    buyHhi:hhi,
    effectiveBuyingAddresses:hhi!==null && hhi>0 ? 1/hhi : null,
    creatorBuySharePct:dev && buyers.has(dev) ? share(buyers.get(dev)!.tokens) : null,
    directCreatorRecipients:dev ? directMembers.size : null,
    directCreatorRecipientBuySharePct:directMembers.size ? share(sumMembers(directMembers)) : null,
    narrowSenderRecipients:narrowMembers.size,
    narrowSenderRecipientBuySharePct:narrowMembers.size ? share(sumMembers(narrowMembers)) : null,
    broadSenderRecipients:broadMembers.size,
    directAndNarrowOverlap:dev ? overlap : null,
    linkedRecipientCount:linkedMembers.size,
    linkedRecipientBuySharePct:linkedMembers.size ? share(sumMembers(linkedMembers)) : null,
    holderConcentrationPct:null,
    capitalConcentrationPct:null,
  };
  const devBuy = dev ? buyers.get(dev) : null;
  const devSales = dev ? sales(sellRows.get(dev) ?? []) : null;
  const reviewed = profiles.filter(p=>p.review);
  const reviewVolume = reviewed.reduce((sum,p)=>sum+p.earlyBuyTokens,0);
  return {
    patterns:analyzeLaunchPatterns(cohort.windowTrades,start,walletPolicy.earlySeconds,dev,
      cohort.anchor==="stored_creation",launch,recipients,walletPolicy.commonSenderThreshold,
      prior.flatMap(p=>p.exit ? [p.exit] : []),limit),
    concentration,
    repeatHistory,
    policy:walletPolicy, tokenId:"solana:"+mint, generatedAt:new Date(now*1000).toISOString(),
    creator:{...creator, priorLaunchesExamined:prior.length,
      earlyBuyTokens:devBuy?.tokens ?? null,
      observedSales:devSales,
      walletProjectionCurrent:dev ? current.has(dev) : null},
    window:{anchor:cohort.anchor,start,launchTimeConflict:cohort.launchTimeConflict,
      earlyElapsed:cohort.earlyElapsed,followElapsed:cohort.followElapsed},
    observed:{buyerCount:buyers.size,buyerProfiles:profiles.length,
      earlyBuyTokens:total || null,
      topFiveBuySharePct:total ? 100*(amounts.slice(0,5).reduce((a,b)=>a+b,0)/total) : null,
      reviewCount:reviewed.length,
      reviewBuySharePct:reviewed.length && total ? 100*(reviewVolume/total) : null,
      reviewWithLaterSales:reviewed.filter(p=>p.laterSales).length,
      repeatBuyerCount:profiles.filter(p=>p.priorMints.length).length,
      buyersWithLaterSales:profiles.filter(p=>p.laterSales).length,
      fundingGroupCount:groups.length},
    coverage:{invalidTrades:cohort.invalidTrades,discardedTransfers:discarded,conflictingTransfers:conflicts,
      buyerProjectionsCurrent:profiles.filter(p=>p.walletProjectionCurrent).length,
      historyComplete:null, insiderStatus:"unverified", ownership:"unknown"},
    buyers:profiles.slice(0,limit), buyersTruncated:profiles.length>limit,
    fundingGroups:groups.slice(0,limit), groupsTruncated:groups.length>limit,
  };
}
