/** Current observations only. No transaction ordering inferred from signatures. */
export type PatternTrade = {
  wallet:string; side:string; at:number; tokens:number; signature:string; leg:number;
  slot?:number|null; tipLamports?:number|null;
};
export type LaunchAnchor = {slot:number; fetchedAt:number};
export type HistoricalExit = "burst"|"no_observed_burst"|"immature"|"sparse"|"over_limit";

export const patternPolicy = {
  version:"launch-patterns-v2", fastSeconds:5, cycleSeconds:60, quantityTolerance:0.05,
  minimumCycles:3, sellSeconds:30, minimumSellers:3, minimumSellPct:20, minimumHistory:5,
} as const;

type Tx = { wallet:string; side:string; at:number; signature:string; tokens:number; slot:number|null; tipKnown:boolean; tipped:boolean };
type Entry = Tx & { bought:number };
const positiveInt = (v:unknown): v is number => typeof v==="number" && Number.isSafeInteger(v) && v>0;
const pct = (n:number, d:number) => d>0 ? Math.min(100,Math.max(0,n/d*100)) : null;

// The same signature can carry many indexed legs. An ambiguous swap cannot
// establish either distinct actors or an ordered sequence of buy/sell trades.
function transactions(rows:PatternTrade[]) {
  const groups = new Map<string,Tx>();
  const conflicts = new Set<string>();
  for (const t of rows) {
    const slot = positiveInt(t.slot) ? t.slot : null;
    const tipKnown=typeof t.tipLamports==="number" && Number.isSafeInteger(t.tipLamports) && t.tipLamports>=0;
    const tx = groups.get(t.signature);
    if (!tx) {
      groups.set(t.signature,{wallet:t.wallet,at:t.at,side:t.side,signature:t.signature,
        tokens:t.tokens,slot,tipKnown,tipped:positiveInt(t.tipLamports)});
    } else if (tx.side!==t.side || tx.wallet!==t.wallet || tx.at!==t.at ||
               (slot!==null && tx.slot!==null && tx.slot!==slot)) {
      conflicts.add(t.signature);
    } else {
      tx.slot ??= slot;
      tx.tokens += t.tokens;
      tx.tipKnown ||= tipKnown;
      tx.tipped ||= positiveInt(t.tipLamports);
    }
  }
  for (const key of conflicts) groups.delete(key);
  const txs = [...groups.values()].sort((a,b)=>a.at-b.at ||
    (a.slot??Infinity)-(b.slot??Infinity) || a.signature.localeCompare(b.signature));
  const gross = txs.reduce((n,t)=>n+t.tokens,0);
  if (!Number.isFinite(gross)) throw new RangeError("invalid_turnover");
  return {txs,gross,ambiguousSignatures:conflicts.size};
}

function entries(txs:Tx[],start:number,earlySeconds:number,creator:string|null) {
  const early = new Map<string,Entry>();
  for (const t of txs) {
    if (t.side!=="buy" || t.wallet===creator || t.at<start || t.at>=start+earlySeconds) continue;
    const existing=early.get(t.wallet);
    if (existing) {
      existing.bought+=t.tokens;
      // A missing slot in the first observed second may precede the known
      // entry. Signature sorting is not transaction ordering.
      if (t.at===existing.at && t.slot===null) {
        existing.slot=null;
        existing.tipKnown=false;
        existing.tipped=false;
      } else if (t.at===existing.at && t.slot===existing.slot) {
        // Without an instruction/transaction index the first tip is unknown.
        // Retain it only when both observations agree.
        existing.tipKnown=existing.tipKnown && t.tipKnown && existing.tipped===t.tipped;
        existing.tipped=existing.tipKnown && existing.tipped;
      }
    } else early.set(t.wallet,{...t,bought:t.tokens});
  }
  return early;
}

function senderIndex(recipients:Map<string,Set<string>>,broad:number) {
  const senders = new Map<string,string[]>();
  for (const [sender,wallets] of recipients) {
    if (wallets.size<2 || wallets.size>=broad) continue;
    for (const wallet of wallets) {
      if (!senders.has(wallet)) senders.set(wallet,[]);
      senders.get(wallet)!.push(sender);
    }
  }
  return senders;
}

function sharedFunding(wallets:Iterable<string>,senders:Map<string,string[]>,limit:number) {
  const sets = new Map<string,string[]>();
  for (const wallet of wallets) {
    for (const sender of senders.get(wallet) ?? []) {
      if (!sets.has(sender)) sets.set(sender,[]);
      sets.get(sender)!.push(wallet);
    }
  }
  return [...sets].filter(([,members])=>members.length>=2)
    .map(([sender,members])=>({sender,members:members.sort()}))
    .sort((a,b)=>b.members.length-a.members.length || a.sender.localeCompare(b.sender)).slice(0,limit);
}

// Rolling window, not fixed clock buckets. Cap each wallet at its observed
// early purchases. Tokens sold might have come from another source.
function selling(txs:Tx[],early:Map<string,Entry>,senders:Map<string,string[]>,limit:number) {
  const bought=[...early.values()].reduce((s,t)=>s+t.bought,0);
  const sells=txs.filter(t=>{
    const first=early.get(t.wallet);
    return t.side==="sell" && first && t.at>first.at;
  });
  const active=new Map<string,{qty:number;count:number}>();
  let capped=0, left=0, best=-1, firstIndex=0, lastIndex=0, mostSellers=0;
  function change(t:Tx, direction:1|-1) {
    const cap=early.get(t.wallet)!.bought;
    const item=active.get(t.wallet) ?? {qty:0,count:0};
    capped-=Math.min(cap,item.qty);
    item.count+=direction;
    if (!item.count) { active.delete(t.wallet); return; }
    item.qty=Math.max(0,item.qty+direction*t.tokens);
    active.set(t.wallet,item);
    capped+=Math.min(cap,item.qty);
  }
  for (let i=0;i<sells.length;i++) {
    const t=sells[i]!;
    while (left<i && t.at-sells[left]!.at>=patternPolicy.sellSeconds) change(sells[left++]!,-1);
    change(t,1);
    if (sells[i+1]?.at===t.at) continue;
    mostSellers=Math.max(mostSellers,active.size);
    if (active.size>=patternPolicy.minimumSellers && capped>best) {
      best=capped; firstIndex=left; lastIndex=i;
    }
  }
  const bestRows=best<0 ? [] : sells.slice(firstIndex,lastIndex+1);
  const members=new Map<string,Tx>();
  for (const t of bestRows) if (!members.has(t.wallet)) members.set(t.wallet,t);
  const share=pct(Math.max(0,best),bought);
  const peak = best<0 ? null : {
    from:bestRows[0]!.at,to:bestRows[bestRows.length-1]!.at,sellerCount:members.size,
    cappedTokens:best, earlyBuySharePct:share,
    sharedFunding:sharedFunding(members.keys(),senders,limit),
    examples:[...members.values()].slice(0,limit).map(t=>({wallet:t.wallet,signature:t.signature,at:t.at})),
  };
  return {earlyWallets:early.size,earlyTokens:bought || null, mostSellers,peak,
    burstObserved:early.size<patternPolicy.minimumSellers ? null :
      peak!==null && share!==null && share>=patternPolicy.minimumSellPct};
}

function roundTrips(txs:Tx[],gross:number,limit:number) {
  const wallets=new Map<string,Tx[]>();
  for (const t of txs) {
    if (!wallets.has(t.wallet)) wallets.set(t.wallet,[]);
    wallets.get(t.wallet)!.push(t);
  }
  let turnover=0;
  const matches=[];
  for (const [wallet,rows] of wallets) {
    const pairs=[];
    let matched=0;
    for (let i=1;i<rows.length;i++) {
      const buy=rows[i-1]!, sell=rows[i]!;
      if (buy.side!=="buy" || sell.side!=="sell" || sell.at<=buy.at ||
          sell.at-buy.at>patternPolicy.cycleSeconds || rows[i-2]?.at===buy.at || rows[i+1]?.at===sell.at ||
          (buy.slot!==null && sell.slot!==null && sell.slot<buy.slot) ||
          Math.abs(buy.tokens-sell.tokens)>patternPolicy.quantityTolerance*buy.tokens) continue;
      matched+=2*Math.min(buy.tokens,sell.tokens);
      pairs.push({buy:buy.signature,sell:sell.signature,seconds:sell.at-buy.at});
    }
    if (pairs.length<patternPolicy.minimumCycles) continue;
    turnover+=matched;
    matches.push({wallet,cycles:pairs.length,matchedTokens:matched,examples:pairs.slice(0,3)});
  }
  matches.sort((a,b)=>b.matchedTokens-a.matchedTokens || a.wallet.localeCompare(b.wallet));
  return {walletCount:matches.length,observedTokens:gross,matchedTokens:turnover,observedTurnoverPct:pct(turnover,gross),
    examples:matches.slice(0,limit),artificialVolumeConfirmed:null};
}

export function historicalExit(rows:PatternTrade[],start:number,creator:string,earlySeconds:number,followSeconds:number):HistoricalExit {
  const {txs}=transactions(rows);
  const early=entries(txs,start,earlySeconds,creator);
  if (early.size<patternPolicy.minimumSellers || !txs.some(t=>t.at>=start+followSeconds-3600)) return "sparse";
  return selling(txs,early,new Map(),0).burstObserved ? "burst" : "no_observed_burst";
}

export function analyzeLaunchPatterns(
  rows:PatternTrade[], start:number|null, earlySeconds:number, creator:string|null, storedLaunch:boolean,
  anchor:LaunchAnchor|null, recipients:Map<string,Set<string>>,broad:number,
  history:HistoricalExit[], limit:number,
) {
  const {txs,gross,ambiguousSignatures}=transactions(rows);
  const early=start===null ? new Map<string,Entry>() : entries(txs,start,earlySeconds,creator);
  const senders=senderIndex(recipients,broad);
  const bySlot=new Map<number,Entry[]>();
  for (const entry of early.values()) {
    if (entry.slot===null) continue;
    if (!bySlot.has(entry.slot)) bySlot.set(entry.slot,[]);
    bySlot.get(entry.slot)!.push(entry);
  }
  const clusters=[...bySlot].filter(([,members])=>members.length>=2).map(([slot,members])=>{
    const shared=sharedFunding(members.map(t=>t.wallet),senders,limit);
    const tipped=members.filter(t=>t.tipped).length;
    const tipSamples=members.filter(t=>t.tipKnown).length;
    return {slot,walletCount:members.length,tipSamples,tippedTransactions:tipSamples ? tipped : null,sharedFunding:shared,
      examples:members.slice(0,limit).map(t=>({wallet:t.wallet,signature:t.signature}))};
  }).sort((a,b)=>Number(b.sharedFunding.length>0)-Number(a.sharedFunding.length>0) ||
    b.walletCount-a.walletCount || a.slot-b.slot);
  const slotted=[...bySlot.values()].reduce((n,group)=>n+group.length,0);
  const conflict=anchor!==null && txs.some(t=>t.slot!==null && t.slot<anchor.slot);
  const launch=conflict ? null : anchor;
  const sniperEntries=launch ? [...early.values()].filter(t=>t.slot===launch.slot || t.slot===launch.slot+1) : [];
  const fast=storedLaunch && start!==null ?
    [...early.values()].filter(t=>t.at-start<patternPolicy.fastSeconds) : null;
  const evaluated=history.filter(x=>x==="burst" || x==="no_observed_burst").length;
  const bursts=history.filter(x=>x==="burst").length;
  return {
    policy:patternPolicy,transactions:txs.length,ambiguousSignatures,
    snipers:{anchor:launch,conflict,earlyWithSlot:slotted,earlyMissingSlot:early.size-slotted,
      observedCount:launch && slotted ? sniperEntries.length : null,
      examples:sniperEntries.slice(0,limit).map(t=>({wallet:t.wallet,slot:t.slot,signature:t.signature})),
      fastBuyerCount:fast?.length ?? null},
    bundles:{sameSlotGroups:slotted ? clusters.length : null,atomicMembershipVerified:null,
      groupsWithCommonSender:slotted ? clusters.filter(c=>c.sharedFunding.length).length : null,
      examples:clusters.slice(0,limit)},
    roundTrips:roundTrips(txs,gross,limit),
    selling:selling(txs,early,senders,limit),
    history:{examined:history.length,evaluated,bursts,
      sparse:history.filter(x=>x==="sparse").length,immature:history.filter(x=>x==="immature").length,
      overLimit:history.filter(x=>x==="over_limit").length,
      observedRate:evaluated>=patternPolicy.minimumHistory ? bursts/evaluated : null,
      forecastProbability:null},
  };
}
