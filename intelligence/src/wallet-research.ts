import { isSolanaPublicKey, isSolanaSignature } from "@claude-project/contracts";

import { analyzeLaunchPatterns, type HistoricalExit, type LaunchAnchor, type PatternTrade } from "./launch-patterns.js";

export const walletPolicy = {
  version: "wallet-research-v1",
  earlySeconds: 300, followSeconds: 86400, fundingLookbackSeconds: 86400,
  minimumSolTransfer: 0.0001, priorLaunchLimit: 20,
  commonSenderThreshold: 5, fundingGraphWalletLimit: 100,
  multiHopMinEdges: 4, multiHopMaxEdges: 6, multiHopExpansionLimit: 100_000,
  crossDeveloperLookbackSeconds: 30*86400, crossDeveloperLaunchLimit: 50,
  crossDeveloperLaunchesPerCreatorLimit: 3,
} as const;

type Claim = { creator: string; created: number | null; origin: string };
type Trade = PatternTrade;
type Transfer = {
  wallet: string; counterparty: string; kind: string; at: number; signature: string;
  quantity: number; mint: string;
};
type Link = { from: string; to: string; asset: "SOL" | "token"; at: number; signature: string; quantity: number };
type FundingBuyer = { wallet:string; first:number; firstSignature:string; tokens:number };
type PriorLaunch = {
  closed?:Array<{wallet:string;grossSol:number}>;
  mint:string; created?:number; buyers:string[]; exit?:HistoricalExit; cohortAvailable?:boolean; cohortStatus?:string;
  fundingAvailable?:boolean; fundingStatus?:string; fundingBuyers?:FundingBuyer[];
  fundingTransfers?:Transfer[]; fundingCandidateBuyerCount?:number;
  fundingTrackedWalletCount?:number; fundingCurrentWalletCount?:number; fundingTruncated?:boolean;
};
type Buyer = { wallet: string; first: number; firstSignature: string; tokens: number; fills: number };
type MultiHopEdge = { firstSignature:string; from:string; to:string; transferCount:number; observedSol:number; firstAt:number; lastAt:number };
type MultiHopPath = { root:string; wallets:string[]; recipient:string; hopCount:number;
  intermediateWalletCount:number; sourceAt:number; lastAt:number; edges:MultiHopEdge[] };
type MultiHopLaunch = { mint:string; created:number|null; current:boolean; pathCount:number;
  maxHopCount:number; intermediaries:Set<string>; recipients:Set<string>;
  examples:Array<{wallets:string[];hopCount:number;edges:MultiHopEdge[]}> };
type MultiHopRoot = { root:string; launches:Map<string,MultiHopLaunch> };
type CrossDeveloperLaunch = {
  mint:string; creator:string; created:number; buyers:string[]; cohortAvailable?:boolean; cohortStatus?:string;
  fundingAvailable?:boolean; fundingStatus?:string; fundingBuyers?:FundingBuyer[];
  fundingTransfers?:Transfer[]; fundingCandidateBuyerCount?:number;
  fundingTrackedWalletCount?:number; fundingCurrentWalletCount?:number; fundingTruncated?:boolean;
};
type CrossDeveloperEvidenceLaunch = {
  mint:string; created:number|null; current:boolean; evidenceTypes:Set<string>;
  directRecipientCount:number; directTransferCount:number; directObservedSol:number; directRecipients:Set<string>;
  relayPathCount:number; threeHopPathCount:number; multiHopPathCount:number;
  creatorFundingTransferCount:number; creatorObservedSol:number;
  examples:Array<{type:string;wallets:string[];hopCount:number}>;
};
const validTime = (n: number, now: number) => Number.isSafeInteger(n) && n > 0 && n <= now;
const positive = (n: number) => Number.isFinite(n) && n > 0;
const byTime = (a: Trade, b: Trade) => a.at - b.at || a.signature.localeCompare(b.signature) || a.leg - b.leg;
const wsol = "So11111111111111111111111111111111111111112";

// Known Solana programs may appear in the creator column of external feeds.
export function isWalletCreator(address:string):boolean {
  return isSolanaPublicKey(address) && ![
    "11111111111111111111111111111111",
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  ].includes(address);
}

export function resolveCreator(rows: Claim[], now: number) {
  const claims = rows.filter(row => isWalletCreator(row.creator));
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
    if (existing && (existing.at !== t.at ||
        Math.abs(existing.quantity-t.quantity) >
          Math.max(existing.quantity,t.quantity)*Number.EPSILON*8)) conflicts.add(key);
    if (!existing) links.set(key,{from,to,asset,at:t.at,signature:t.signature,quantity:t.quantity});
  }
  for (const key of conflicts) links.delete(key);
  return {
    links:[...links.values()].sort((a,b)=>a.at-b.at || a.signature.localeCompare(b.signature)),
    discarded, conflicts:conflicts.size,
  };
}


function launchFundingEvidence(
  links:Link[], creator:string|null, created:number|null, buyers:FundingBuyer[],
  cohortWallets:Set<string>, available:boolean, candidateBuyerCount:number, currentWalletProjectionCount:number,
  trackedWalletCount:number, trackedWalletsTruncated:boolean, limit:number,
) {
  const buyerByWallet=new Map(buyers.map(b=>[b.wallet,b]));
  const buyerLinks=links.filter(link=>{
    const buyer=buyerByWallet.get(link.to);
    return link.asset==="SOL" && buyer!==undefined && link.at<buyer.first &&
      link.at>=buyer.first-walletPolicy.fundingLookbackSeconds &&
      link.signature!==buyer.firstSignature;
  });
  const creatorLinks=links.filter(link=>link.asset==="SOL" && creator!==null &&
    link.to===creator && created!==null && link.at<created &&
    link.at>=created-walletPolicy.fundingLookbackSeconds);
  type Pair={from:string;to:string;transferCount:number;observedSol:number;
    firstSignature:string;postSenderFirstSignature:string;
    firstAt:number;lastAt:number;postSenderTransferCount:number;
    postSenderObservedSol:number;postSenderFirstAt:number;postSenderLastAt:number};
  const pairs=new Map<string,Pair>();
  const key=(from:string,to:string)=>from+"\\0"+to;
  for(const link of buyerLinks){
    const k=key(link.from,link.to),row=pairs.get(k);
    const senderBuyer=buyerByWallet.get(link.from);
    const postSender=senderBuyer!==undefined && link.at>senderBuyer.first;
    if(!row)pairs.set(k,{from:link.from,to:link.to,transferCount:1,
      observedSol:link.quantity,firstAt:link.at,lastAt:link.at,
      firstSignature:link.signature,postSenderFirstSignature:postSender?link.signature:"",
      postSenderTransferCount:postSender?1:0,
      postSenderObservedSol:postSender?link.quantity:0,
      postSenderFirstAt:postSender?link.at:0,
      postSenderLastAt:postSender?link.at:0});
    else{
      row.transferCount++;
      row.observedSol+=link.quantity;
      row.firstAt=Math.min(row.firstAt,link.at);
      row.lastAt=Math.max(row.lastAt,link.at);
      if(postSender){
        if(!row.postSenderTransferCount)row.postSenderFirstSignature=link.signature;
        row.postSenderTransferCount++;
        row.postSenderObservedSol+=link.quantity;
        row.postSenderFirstAt=row.postSenderFirstAt===0?link.at:Math.min(row.postSenderFirstAt,link.at);
        row.postSenderLastAt=Math.max(row.postSenderLastAt,link.at);
      }
    }
  }
  const trackedBuyTokens=buyers.reduce((sum,b)=>sum+b.tokens,0);
  const bySender=new Map<string,{sender:string;senderRole:string;recipients:Map<string,FundingBuyer>;
    transferCount:number;observedSol:number}>();
  for(const edge of pairs.values()){
    const row=bySender.get(edge.from)??{
      sender:edge.from,
      senderRole:edge.from===creator?"creator":cohortWallets.has(edge.from)?"early_buyer":"external",
      recipients:new Map<string,FundingBuyer>(),transferCount:0,observedSol:0,
    };
    row.recipients.set(edge.to,buyerByWallet.get(edge.to)!);
    row.transferCount+=edge.transferCount;
    row.observedSol+=edge.observedSol;
    bySender.set(edge.from,row);
  }
  const funders=[...bySender.values()].map(row=>{
    const recipients=[...row.recipients.values()].sort((a,b)=>b.tokens-a.tokens ||
      a.first-b.first || a.wallet.localeCompare(b.wallet));
    const recipientBuyTokens=recipients.reduce((sum,b)=>sum+b.tokens,0);
    return {sender:row.sender,senderRole:row.senderRole,recipientCount:recipients.length,
      transferCount:row.transferCount,observedSol:row.observedSol,recipientBuyTokens,
      recipientBuySharePct:trackedBuyTokens>0?100*recipientBuyTokens/trackedBuyTokens:null,
      recipients:recipients.slice(0,limit).map(b=>b.wallet),
      recipientWallets:recipients.map(b=>b.wallet)};
  }).sort((a,b)=>b.recipientCount-a.recipientCount || b.observedSol-a.observedSol ||
    a.sender.localeCompare(b.sender));
  const creatorBySender=new Map<string,{sender:string;transferCount:number;observedSol:number;
    firstAt:number;lastAt:number}>();
  for(const link of creatorLinks){
    const row=creatorBySender.get(link.from);
    if(!row)creatorBySender.set(link.from,{sender:link.from,transferCount:1,
      observedSol:link.quantity,firstAt:link.at,lastAt:link.at});
    else{
      row.transferCount++;
      row.observedSol+=link.quantity;
      row.firstAt=Math.min(row.firstAt,link.at);
      row.lastAt=Math.max(row.lastAt,link.at);
    }
  }
  const creatorFunderLimit=walletPolicy.fundingGraphWalletLimit*walletPolicy.fundingGraphWalletLimit;
  const creatorFunders=[...creatorBySender.values()].sort((a,b)=>b.observedSol-a.observedSol ||
    a.sender.localeCompare(b.sender)).slice(0,creatorFunderLimit);
  const creatorFundersTruncated=creatorBySender.size>creatorFunderLimit;
  const incoming=new Map<string,Pair[]>();
  for(const edge of pairs.values()){
    if(!incoming.has(edge.to))incoming.set(edge.to,[]);
    incoming.get(edge.to)!.push(edge);
  }
  const relayMap=new Map<string,{root:string;via:string;recipient:string;
    sourceTransferCount:number;relayTransferCount:number;sourceObservedSol:number;
    relayObservedSol:number;sourceAt:number;relayAt:number}>();
  const relayPathLimit=walletPolicy.fundingGraphWalletLimit*walletPolicy.fundingGraphWalletLimit;
  let relayPathsTruncated=false;
  relaySearch: for(const outgoing of pairs.values()){
    const via=buyerByWallet.get(outgoing.from);
    const recipient=buyerByWallet.get(outgoing.to);
    if(!via || !recipient || outgoing.postSenderTransferCount===0)continue;
    for(const source of incoming.get(via.wallet)??[]){
      if(cohortWallets.has(source.from) || source.from===creator || source.firstAt>=via.first)continue;
      const k=key(source.from,via.wallet)+key(via.wallet,recipient.wallet);
      const old=relayMap.get(k);
      if(!old && relayMap.size>=relayPathLimit){relayPathsTruncated=true;break relaySearch;}
      if(!old)relayMap.set(k,{root:source.from,via:via.wallet,recipient:recipient.wallet,
        sourceTransferCount:source.transferCount,relayTransferCount:outgoing.postSenderTransferCount,
        sourceObservedSol:source.observedSol,relayObservedSol:outgoing.postSenderObservedSol,
        sourceAt:source.firstAt,relayAt:outgoing.postSenderLastAt});
      else{
        old.sourceTransferCount+=source.transferCount;
        old.relayTransferCount+=outgoing.postSenderTransferCount;
        old.sourceObservedSol+=source.observedSol;
        old.relayObservedSol+=outgoing.postSenderObservedSol;
        old.sourceAt=Math.min(old.sourceAt,source.firstAt);
        old.relayAt=Math.max(old.relayAt,outgoing.postSenderLastAt);
      }
    }
  }
  const relayPaths=[...relayMap.values()].sort((a,b)=>a.root.localeCompare(b.root) ||
    a.via.localeCompare(b.via) || a.recipient.localeCompare(b.recipient));

  // Keep the three-edge prefixes separate so they never consume the 4–6 edge quota.
  // external root -> intermediary buyers -> final early buyer.
  const multiHopPathLimit=walletPolicy.fundingGraphWalletLimit*walletPolicy.fundingGraphWalletLimit;
  let multiHopExpansions=0;
  let multiHopPathsTruncated=false;
  const threeHopPaths:MultiHopPath[]=[];
  let threeHopOverflow=false;
  const multiHopMap=new Map<string,MultiHopPath>();
  const buyerOutgoing=new Map<string,Pair[]>();
  for(const edge of pairs.values()){
    if(!buyerByWallet.has(edge.from) || !buyerByWallet.has(edge.to) ||
        edge.postSenderTransferCount===0)continue;
    if(!buyerOutgoing.has(edge.from))buyerOutgoing.set(edge.from,[]);
    buyerOutgoing.get(edge.from)!.push(edge);
  }
  function walkMultiHop(root:string,wallets:string[],edges:MultiHopEdge[]){
    if(multiHopPathsTruncated)return;
    const current=wallets[wallets.length-1]!;
    for(const outgoing of buyerOutgoing.get(current)??[]){
      multiHopExpansions++;
      if(multiHopExpansions>walletPolicy.multiHopExpansionLimit){
        multiHopPathsTruncated=true;
        return;
      }
      if(wallets.includes(outgoing.to))continue;
      const nextWallets=[...wallets,outgoing.to];
      const nextEdges=[...edges,{from:outgoing.from,to:outgoing.to,
        firstSignature:outgoing.postSenderFirstSignature,transferCount:outgoing.postSenderTransferCount,
        observedSol:outgoing.postSenderObservedSol,
        firstAt:outgoing.postSenderFirstAt,lastAt:outgoing.postSenderLastAt}];
      if(nextEdges.length>=3){
        const path:MultiHopPath={root,wallets:nextWallets,recipient:outgoing.to,
          hopCount:nextEdges.length,intermediateWalletCount:nextWallets.length-2,
          sourceAt:nextEdges[0]!.firstAt,lastAt:nextEdges[nextEdges.length-1]!.lastAt,
          edges:nextEdges};
        // Each directed wallet pair already has exactly one aggregated edge.
        if(nextEdges.length===3){
          if(threeHopPaths.length<multiHopPathLimit)threeHopPaths.push(path);
          else threeHopOverflow=true;
        }else if(nextEdges.length>=walletPolicy.multiHopMinEdges){
          if(multiHopMap.size>=multiHopPathLimit){multiHopPathsTruncated=true;return;}
          multiHopMap.set(nextWallets.join("\0"),path);
        }
      }
      if(nextEdges.length<walletPolicy.multiHopMaxEdges)walkMultiHop(root,nextWallets,nextEdges);
      if(multiHopPathsTruncated)return;
    }
  }
  for(const firstBuyer of buyers){
    for(const source of incoming.get(firstBuyer.wallet)??[]){
      if(cohortWallets.has(source.from) || source.from===creator || source.firstAt>=firstBuyer.first)continue;
      const firstEdge:MultiHopEdge={from:source.from,to:firstBuyer.wallet,
        firstSignature:source.firstSignature,transferCount:source.transferCount,observedSol:source.observedSol,
        firstAt:source.firstAt,lastAt:source.lastAt};
      walkMultiHop(source.from,[source.from,firstBuyer.wallet],[firstEdge]);
      if(multiHopPathsTruncated)break;
    }
    if(multiHopPathsTruncated)break;
  }
  const multiHopPaths=[...multiHopMap.values()].sort((a,b)=>a.root.localeCompare(b.root) ||
    a.hopCount-b.hopCount || a.wallets.join("\\0").localeCompare(b.wallets.join("\\0")));

  const external=funders.filter(f=>f.senderRole==="external");
  const currentWalletProjectionPct=trackedWalletCount>0
    ?100*currentWalletProjectionCount/trackedWalletCount:null;
  return {
    available,
    status:!available?"unavailable":currentWalletProjectionCount===0
      ?"no_current_wallet_projections":buyerLinks.length||creatorLinks.length?"observed":"no_observed_links",
    candidateBuyerCount,trackedBuyerCount:buyers.length,trackedWalletCount,
    currentWalletProjectionCount,currentWalletProjectionPct,trackedWalletsTruncated,
    observedBuyerFundingTransferCount:buyerLinks.length,
    observedCreatorFundingTransferCount:creatorLinks.length,
    externalFunderCount:new Set(external.map(f=>f.sender)).size,
    externalFundingTransferCount:external.reduce((sum,f)=>sum+f.transferCount,0),
    externalObservedSol:external.reduce((sum,f)=>sum+f.observedSol,0),
    funders,
    creatorFundingSourceCount:creatorBySender.size,
    creatorFundingTransferCount:creatorLinks.length,
    creatorObservedSol:creatorLinks.reduce((sum,l)=>sum+l.quantity,0),
    creatorFunders,creatorFundersTruncated,
    relayPathCount:relayMap.size,relayPaths,relayPathsTruncated,
    threeHopPaths,threeHopPathsTruncated:threeHopOverflow || multiHopPathsTruncated,
    multiHopPathCount:multiHopPaths.length,multiHopPaths,multiHopPathsTruncated,
    multiHopExpansions,
  };
}

function crossLaunchFunding(
  mint:string,created:number|null,creator:string|null,now:number,currentFunding:ReturnType<typeof launchFundingEvidence>,
  prior:PriorLaunch[],priorLaunchesQueryable:boolean,limit:number,
){
  const priorEligible=prior.filter(p=>p.cohortAvailable!==false);
  const priorWithEvidence=priorEligible.filter(p=>p.fundingAvailable===true);
  const snapshots=[
    {mint,created,current:true,funding:currentFunding},
    ...priorWithEvidence.map(p=>{
      const normalized=transferLinks(p.fundingTransfers??[],p.mint,now);
      return {mint:p.mint,created:p.created??null,current:false,
        funding:launchFundingEvidence(normalized.links,creator,p.created??null,
          p.fundingBuyers??[],new Set(p.buyers.filter(wallet=>wallet!==creator)),true,p.fundingCandidateBuyerCount??p.buyers.length,
          p.fundingCurrentWalletCount??0,p.fundingTrackedWalletCount??0,
          p.fundingTruncated??false,limit)};
    }),
  ];
  const usable=snapshots.filter(s=>s.funding.available);
  const bySender=new Map<string,{sender:string;launches:Array<{mint:string;created:number|null;
    current:boolean;senderRole:string;recipientCount:number;observedSol:number;
    recipientBuyTokens:number;recipientBuySharePct:number|null;recipients:string[]}>;
    recipients:Set<string>;roles:Set<string>;observedSol:number;recipientLaunchPairs:number}>();
  for(const snapshot of usable){
    for(const funder of snapshot.funding.funders){
      const row=bySender.get(funder.sender)??{sender:funder.sender,launches:[],
        recipients:new Set<string>(),roles:new Set<string>(),observedSol:0,recipientLaunchPairs:0};
      row.launches.push({mint:snapshot.mint,created:snapshot.created,current:snapshot.current,
        senderRole:funder.senderRole,recipientCount:funder.recipientCount,observedSol:funder.observedSol,
        recipientBuyTokens:funder.recipientBuyTokens,recipientBuySharePct:funder.recipientBuySharePct,
        recipients:funder.recipients});
      for(const wallet of funder.recipientWallets??funder.recipients)row.recipients.add(wallet);
      row.roles.add(funder.senderRole);
      row.observedSol+=funder.observedSol;
      row.recipientLaunchPairs+=funder.recipientCount;
      bySender.set(funder.sender,row);
    }
  }
  const recurrentFunders=[...bySender.values()].filter(row=>row.launches.length>=2)
    .map(row=>{
      const current=row.launches.find(l=>l.current);
      return {sender:row.sender,senderRole:row.roles.size>1?"mixed":[...row.roles][0]!,
        launchCount:row.launches.length,priorLaunchCount:row.launches.filter(l=>!l.current).length,
        presentInCurrentLaunch:Boolean(current),uniqueRecipientCount:row.recipients.size,
        recipientLaunchPairs:row.recipientLaunchPairs,observedSolAcrossLaunches:row.observedSol,
        currentRecipientCount:current?.recipientCount??0,
        currentRecipientBuySharePct:current?.recipientBuySharePct??null,
        launches:row.launches.sort((a,b)=>Number(b.current)-Number(a.current) ||
          (b.created??0)-(a.created??0)).slice(0,limit)};
    }).sort((a,b)=>b.launchCount-a.launchCount || Number(b.presentInCurrentLaunch)-Number(a.presentInCurrentLaunch) ||
      b.uniqueRecipientCount-a.uniqueRecipientCount || b.observedSolAcrossLaunches-a.observedSolAcrossLaunches ||
      a.sender.localeCompare(b.sender));
  const relayByRoot=new Map<string,{root:string;launches:Map<string,{mint:string;created:number|null;
    current:boolean;pathCount:number;via:Set<string>;recipients:Set<string>;examples:Array<{via:string;recipient:string;
    sourceAt:number;relayAt:number}>}>}>();
  for(const snapshot of usable){
    for(const path of snapshot.funding.relayPaths){
      const row=relayByRoot.get(path.root)??{root:path.root,launches:new Map()};
      const launch=row.launches.get(snapshot.mint)??{mint:snapshot.mint,created:snapshot.created,
        current:snapshot.current,pathCount:0,via:new Set<string>(),recipients:new Set<string>(),examples:[]};
      launch.pathCount++;
      launch.via.add(path.via);launch.recipients.add(path.recipient);
      if(launch.examples.length<limit)launch.examples.push({via:path.via,recipient:path.recipient,
        sourceAt:path.sourceAt,relayAt:path.relayAt});
      row.launches.set(snapshot.mint,launch);relayByRoot.set(path.root,row);
    }
  }
  const recurrentRelayRoots=[...relayByRoot.values()].filter(row=>row.launches.size>=2)
    .map(row=>({root:row.root,launchCount:row.launches.size,
      pathCount:[...row.launches.values()].reduce((sum,l)=>sum+l.pathCount,0),
      viaWalletCount:new Set([...row.launches.values()].flatMap(l=>[...l.via])).size,
      recipientWalletCount:new Set([...row.launches.values()].flatMap(l=>[...l.recipients])).size,
      launches:[...row.launches.values()].map(l=>({mint:l.mint,created:l.created,current:l.current,
        pathCount:l.pathCount,viaWallets:[...l.via].slice(0,limit),
        recipients:[...l.recipients].slice(0,limit),examples:l.examples}))}))
    .sort((a,b)=>b.launchCount-a.launchCount || b.pathCount-a.pathCount || a.root.localeCompare(b.root));
  function recurringPaths(field:"threeHopPaths"|"multiHopPaths"){
    const multiHopByRoot=new Map<string,MultiHopRoot>();
    for(const snapshot of usable){
      for(const path of snapshot.funding[field]){
        const row=multiHopByRoot.get(path.root)??{root:path.root,launches:new Map()};
        const launch=row.launches.get(snapshot.mint)??{mint:snapshot.mint,created:snapshot.created,
          current:snapshot.current,pathCount:0,maxHopCount:0,intermediaries:new Set<string>(),
          recipients:new Set<string>(),examples:[]};
        launch.pathCount++;
        launch.maxHopCount=Math.max(launch.maxHopCount,path.hopCount);
        for(const wallet of path.wallets.slice(1,-1))launch.intermediaries.add(wallet);
        launch.recipients.add(path.recipient);
        if(launch.examples.length<limit)launch.examples.push({wallets:path.wallets,
          hopCount:path.hopCount,edges:path.edges});
        row.launches.set(snapshot.mint,launch);
        multiHopByRoot.set(path.root,row);
      }
    }
    return [...multiHopByRoot.values()].filter(row=>row.launches.size>=2)
      .map(row=>({root:row.root,presentInCurrentLaunch:row.launches.has(mint),launchCount:row.launches.size,
        pathCount:[...row.launches.values()].reduce((sum,l)=>sum+l.pathCount,0),
        intermediateWalletCount:new Set([...row.launches.values()].flatMap(l=>[...l.intermediaries])).size,
        recipientWalletCount:new Set([...row.launches.values()].flatMap(l=>[...l.recipients])).size,
        maxHopCount:Math.max(...[...row.launches.values()].map(l=>l.maxHopCount)),
        launches:[...row.launches.values()].map(l=>({mint:l.mint,created:l.created,current:l.current,
          pathCount:l.pathCount,maxHopCount:l.maxHopCount,
          intermediateWallets:[...l.intermediaries].slice(0,limit),
          recipients:[...l.recipients].slice(0,limit),examples:l.examples}))}))
      .sort((a,b)=>b.launchCount-a.launchCount || b.pathCount-a.pathCount ||
        b.maxHopCount-a.maxHopCount || a.root.localeCompare(b.root));
  }
  const recurrentThreeHopRoots=recurringPaths("threeHopPaths");
  const recurrentMultiHopRoots=recurringPaths("multiHopPaths");
  const creatorBySender=new Map<string,Array<{mint:string;created:number|null;current:boolean;
    transferCount:number;observedSol:number}>>();
  for(const snapshot of usable){
    for(const funder of snapshot.funding.creatorFunders){
      if(!creatorBySender.has(funder.sender))creatorBySender.set(funder.sender,[]);
      creatorBySender.get(funder.sender)!.push({mint:snapshot.mint,created:snapshot.created,
        current:snapshot.current,transferCount:funder.transferCount,observedSol:funder.observedSol});
    }
  }
  const recurrentCreatorFunders=[...creatorBySender].filter(([,launches])=>launches.length>=2)
    .map(([sender,launches])=>({sender,launchCount:launches.length,
      observedSolAcrossLaunches:launches.reduce((sum,l)=>sum+l.observedSol,0),launches}))
    .sort((a,b)=>b.launchCount-a.launchCount || b.observedSolAcrossLaunches-a.observedSolAcrossLaunches ||
      a.sender.localeCompare(b.sender));
  const priorFundingUnavailable=prior.length-priorWithEvidence.length;
  const evidenceLaunchCount=usable.length;
  const fundingCoveragePct=priorLaunchesQueryable
    ?100*evidenceLaunchCount/(prior.length+1):null;
  const trackedWalletCount=currentFunding.trackedWalletCount+
    prior.reduce((sum,p)=>sum+(p.fundingTrackedWalletCount??0),0);
  const currentWalletProjectionCount=currentFunding.currentWalletProjectionCount+
    prior.reduce((sum,p)=>sum+(p.fundingCurrentWalletCount??0),0);
  const walletProjectionCoveragePct=trackedWalletCount>0
    ?100*currentWalletProjectionCount/trackedWalletCount:null;
  const truncatedLaunches=new Set<string>();
  for(const snapshot of usable){
    if(snapshot.funding.trackedWalletsTruncated || snapshot.funding.creatorFundersTruncated ||
        snapshot.funding.relayPathsTruncated || snapshot.funding.threeHopPathsTruncated || snapshot.funding.multiHopPathsTruncated)
      truncatedLaunches.add(snapshot.mint);
  }
  for(const p of prior)if(p.fundingTruncated===true)truncatedLaunches.add(p.mint);
  const truncatedLaunchCount=truncatedLaunches.size;
  const relayPathsTruncatedLaunchCount=usable.filter(s=>s.funding.relayPathsTruncated).length;
  const creatorFundingSourcesTruncatedLaunchCount=usable.filter(s=>s.funding.creatorFundersTruncated).length;
  const launchesWithCurrentWalletProjections=Number(currentFunding.currentWalletProjectionCount>0)+
    prior.filter(p=>(p.fundingCurrentWalletCount??0)>0).length;
  const launchesWithFullWalletProjectionCoverage=Number(currentFunding.trackedWalletCount>0 &&
    currentFunding.currentWalletProjectionCount>=currentFunding.trackedWalletCount)+
    prior.filter(p=>(p.fundingTrackedWalletCount??0)>0 &&
      (p.fundingCurrentWalletCount??0)>=(p.fundingTrackedWalletCount??0)).length;
  const multiHopPathsTruncatedLaunchCount=usable.filter(s=>s.funding.multiHopPathsTruncated).length;
  const recurrence=recurrentFunders.length>0 || recurrentRelayRoots.length>0 ||
    recurrentThreeHopRoots.length>0 || recurrentMultiHopRoots.length>0 || recurrentCreatorFunders.length>0;
  const incompleteCoverage=priorFundingUnavailable>0 || truncatedLaunchCount>0 ||
    walletProjectionCoveragePct!==100;
  let status:string;
  if(!priorLaunchesQueryable)status="history_unavailable";
  else if(prior.length===0)status="no_prior_launches";
  else if(recurrence && incompleteCoverage)status="partial_recurrence_observed";
  else if(recurrence)status="recurrence_observed";
  else if(!currentFunding.available)status="current_funding_unavailable";
  else if(priorWithEvidence.length===0)status="prior_funding_unavailable";
  else if(incompleteCoverage)status="partial_coverage";
  else status="no_recurring_funding_sources";
  return {
    policy:"cross-launch-funding-recurrence-v2",status,
    launchesExamined:prior.length+1,launchesWithFundingEvidence:evidenceLaunchCount,
    priorLaunchesWithFundingEvidence:priorWithEvidence.length,
    priorLaunchesFundingUnavailable:priorFundingUnavailable,
    fundingEvidenceCoveragePct:fundingCoveragePct,
    trackedWalletCount,currentWalletProjectionCount,walletProjectionCoveragePct,
    launchesWithCurrentWalletProjections,launchesWithFullWalletProjectionCoverage,
    truncatedLaunchCount,relayPathsTruncatedLaunchCount,creatorFundingSourcesTruncatedLaunchCount,
    multiHopPathsTruncatedLaunchCount,
    uniqueFundingSourceCount:bySender.size,recurrentFundingSourceCount:recurrentFunders.length,
    recurrentFunders:recurrentFunders.slice(0,limit),
    recurrentRelayRootCount:recurrentRelayRoots.length,
    recurrentRelayRoots:recurrentRelayRoots.slice(0,limit),
    threeHopPathsTruncatedLaunchCount:usable.filter(s=>s.funding.threeHopPathsTruncated).length,
    recurrentThreeHopRootCount:recurrentThreeHopRoots.length,
    recurrentThreeHopRoots:recurrentThreeHopRoots.slice(0,limit),
    recurrentMultiHopRootCount:recurrentMultiHopRoots.length,
    recurrentMultiHopRoots:recurrentMultiHopRoots.slice(0,limit),
    recurrentCreatorFunderCount:recurrentCreatorFunders.length,
    recurrentCreatorFunders:recurrentCreatorFunders.slice(0,limit),
  };
}

function crossDeveloperFunding(
  mint:string,created:number|null,creator:string|null,now:number,
  currentFunding:ReturnType<typeof launchFundingEvidence>,
  launches:CrossDeveloperLaunch[],launchesQueryable:boolean,launchesTruncated:boolean,limit:number,
){
  const otherWithEvidence=launches.filter(p=>p.cohortAvailable!==false && p.fundingAvailable===true);
  const snapshots:Array<{mint:string;creator:string;created:number|null;current:boolean;
    funding:ReturnType<typeof launchFundingEvidence>}>=[];
  if(creator && currentFunding.available)
    snapshots.push({mint,creator,created,current:true,funding:currentFunding});
  for(const p of otherWithEvidence){
    const normalized=transferLinks(p.fundingTransfers??[],p.mint,now);
    const funding=launchFundingEvidence(normalized.links,p.creator,p.created,
      p.fundingBuyers??[],new Set(p.buyers.filter(wallet=>wallet!==p.creator)),true,
      p.fundingCandidateBuyerCount??p.buyers.length,p.fundingCurrentWalletCount??0,
      p.fundingTrackedWalletCount??0,p.fundingTruncated??false,limit);
    snapshots.push({mint:p.mint,creator:p.creator,created:p.created,current:false,funding});
  }
  const rootMap=new Map<string,{root:string;creators:Map<string,Map<string,CrossDeveloperEvidenceLaunch>>}>();
  function record(root:string,snapshot:{mint:string;creator:string;created:number|null;current:boolean},
      type:string):CrossDeveloperEvidenceLaunch{
    const group=rootMap.get(root)??{root,creators:new Map()};
    const byMint=group.creators.get(snapshot.creator)??new Map<string,CrossDeveloperEvidenceLaunch>();
    const launch=byMint.get(snapshot.mint)??{mint:snapshot.mint,created:snapshot.created,
      current:snapshot.current,evidenceTypes:new Set<string>(),directRecipientCount:0,
      directTransferCount:0,directObservedSol:0,directRecipients:new Set<string>(),
      relayPathCount:0,threeHopPathCount:0,multiHopPathCount:0,creatorFundingTransferCount:0,
      creatorObservedSol:0,examples:[]};
    launch.evidenceTypes.add(type);
    byMint.set(snapshot.mint,launch);
    group.creators.set(snapshot.creator,byMint);
    rootMap.set(root,group);
    return launch;
  }
  for(const snapshot of snapshots){
    for(const funder of snapshot.funding.funders){
      if(funder.senderRole!=="external")continue;
      const launch=record(funder.sender,snapshot,"early_buyer_funding");
      launch.directRecipientCount+=funder.recipientCount;
      launch.directTransferCount+=funder.transferCount;
      launch.directObservedSol+=funder.observedSol;
      for(const wallet of funder.recipientWallets??funder.recipients)launch.directRecipients.add(wallet);
      if(launch.examples.length<limit)launch.examples.push({type:"early_buyer_funding",
        wallets:[funder.sender,...(funder.recipientWallets??funder.recipients).slice(0,4)],hopCount:1});
    }
    for(const path of snapshot.funding.relayPaths){
      const launch=record(path.root,snapshot,"two_hop_relay");
      launch.relayPathCount++;
      if(launch.examples.length<limit)launch.examples.push({type:"two_hop_relay",
        wallets:[path.root,path.via,path.recipient],hopCount:2});
    }
    for(const path of snapshot.funding.threeHopPaths){
      const launch=record(path.root,snapshot,"three_hop_route");
      launch.threeHopPathCount++;
      if(launch.examples.length<limit)launch.examples.push({type:"three_hop_route",
        wallets:path.wallets,hopCount:path.hopCount});
    }
    for(const path of snapshot.funding.multiHopPaths){
      const launch=record(path.root,snapshot,"multi_hop_route");
      launch.multiHopPathCount++;
      if(launch.examples.length<limit)launch.examples.push({type:"multi_hop_route",
        wallets:path.wallets,hopCount:path.hopCount});
    }
    for(const funder of snapshot.funding.creatorFunders){
      const launch=record(funder.sender,snapshot,"creator_prelaunch_funding");
      launch.creatorFundingTransferCount+=funder.transferCount;
      launch.creatorObservedSol+=funder.observedSol;
      if(launch.examples.length<limit)launch.examples.push({type:"creator_prelaunch_funding",
        wallets:[funder.sender,snapshot.creator],hopCount:1});
    }
  }
  const sharedRoots=[...rootMap.values()].map(group=>{
    const creatorRows=[...group.creators.entries()].map(([address,byMint])=>{
      const rows=[...byMint.values()];
      const types=new Set(rows.flatMap(row=>[...row.evidenceTypes]));
      return {creator:address,currentDeveloper:address===creator,launchCount:rows.length,
        evidenceTypes:[...types].sort(),
        directFundingLaunchCount:rows.filter(row=>row.directTransferCount>0).length,
        relayLaunchCount:rows.filter(row=>row.relayPathCount>0).length,
        threeHopLaunchCount:rows.filter(row=>row.threeHopPathCount>0).length,
        multiHopLaunchCount:rows.filter(row=>row.multiHopPathCount>0).length,
        creatorFundingLaunchCount:rows.filter(row=>row.creatorFundingTransferCount>0).length,
        launches:rows.sort((a,b)=>Number(b.current)-Number(a.current) ||
          (b.created??0)-(a.created??0) || a.mint.localeCompare(b.mint))
          .slice(0,limit).map(row=>({...row,evidenceTypes:[...row.evidenceTypes].sort(),
            directRecipients:[...row.directRecipients].slice(0,limit)}))};
    }).sort((a,b)=>Number(b.currentDeveloper)-Number(a.currentDeveloper) ||
      b.launchCount-a.launchCount || a.creator.localeCompare(b.creator));
    const evidenceTypes=[...new Set(creatorRows.flatMap(row=>row.evidenceTypes))].sort();
    return {root:group.root,creatorCount:creatorRows.length,
      launchCount:creatorRows.reduce((sum,row)=>sum+row.launchCount,0),
      currentDeveloperIncluded:creatorRows.some(row=>row.currentDeveloper),
      otherDeveloperCount:creatorRows.filter(row=>!row.currentDeveloper).length,
      evidenceTypes,
      directCreatorCount:creatorRows.filter(row=>row.directFundingLaunchCount>0).length,
      relayCreatorCount:creatorRows.filter(row=>row.relayLaunchCount>0).length,
      threeHopCreatorCount:creatorRows.filter(row=>row.threeHopLaunchCount>0).length,
      multiHopCreatorCount:creatorRows.filter(row=>row.multiHopLaunchCount>0).length,
      creatorFundingCreatorCount:creatorRows.filter(row=>row.creatorFundingLaunchCount>0).length,
      creators:creatorRows};
  }).filter(row=>row.creatorCount>=2)
    .sort((a,b)=>Number(b.currentDeveloperIncluded)-Number(a.currentDeveloperIncluded) ||
      b.creatorCount-a.creatorCount || b.launchCount-a.launchCount ||
      b.evidenceTypes.length-a.evidenceTypes.length || a.root.localeCompare(b.root));
  type PairRow={creatorA:string;creatorB:string;roots:Set<string>;direct:Set<string>;
    relays:Set<string>;threeHops:Set<string>;multiHops:Set<string>;creatorFunding:Set<string>};
  const pairMap=new Map<string,PairRow>();
  for(const root of sharedRoots){
    const rows=root.creators;
    for(let i=0;i<rows.length;i++)for(let j=i+1;j<rows.length;j++){
      const a=rows[i]!,b=rows[j]!;
      const sortedCreators=[a.creator,b.creator].sort();
      const creatorA=sortedCreators[0]!,creatorB=sortedCreators[1]!;
      const key=creatorA+"\\0"+creatorB;
      const pair=pairMap.get(key)??{creatorA,creatorB,roots:new Set<string>(),
        direct:new Set<string>(),relays:new Set<string>(),threeHops:new Set<string>(),multiHops:new Set<string>(),
        creatorFunding:new Set<string>()};
      pair.roots.add(root.root);
      if(a.directFundingLaunchCount>0 && b.directFundingLaunchCount>0)pair.direct.add(root.root);
      if(a.relayLaunchCount>0 && b.relayLaunchCount>0)pair.relays.add(root.root);
      if(a.threeHopLaunchCount>0 && b.threeHopLaunchCount>0)pair.threeHops.add(root.root);
      if(a.multiHopLaunchCount>0 && b.multiHopLaunchCount>0)pair.multiHops.add(root.root);
      if(a.creatorFundingLaunchCount>0 && b.creatorFundingLaunchCount>0)pair.creatorFunding.add(root.root);
      pairMap.set(key,pair);
    }
  }
  const creatorPairs=[...pairMap.values()].map(pair=>({creatorA:pair.creatorA,creatorB:pair.creatorB,
    sharedRootCount:pair.roots.size,sharedDirectSourceCount:pair.direct.size,
    sharedRelayRootCount:pair.relays.size,sharedThreeHopRootCount:pair.threeHops.size,sharedMultiHopRootCount:pair.multiHops.size,
    sharedCreatorFunderCount:pair.creatorFunding.size,roots:[...pair.roots].sort().slice(0,limit)}))
    .sort((a,b)=>Number(b.creatorA===creator || b.creatorB===creator)-
      Number(a.creatorA===creator || a.creatorB===creator) ||
      b.sharedRootCount-a.sharedRootCount || b.sharedMultiHopRootCount-a.sharedMultiHopRootCount ||
      a.creatorA.localeCompare(b.creatorA) || a.creatorB.localeCompare(b.creatorB));
  const currentDeveloperPairs=creatorPairs.filter(pair=>pair.creatorA===creator || pair.creatorB===creator);
  const currentDeveloperConnectedCreators=new Set(currentDeveloperPairs.map(pair=>
    pair.creatorA===creator?pair.creatorB:pair.creatorA));
  const priorFundingUnavailable=launches.length-otherWithEvidence.length;
  const trackedWalletCount=currentFunding.trackedWalletCount+
    launches.reduce((sum,p)=>sum+(p.fundingTrackedWalletCount??0),0);
  const currentWalletProjectionCount=currentFunding.currentWalletProjectionCount+
    launches.reduce((sum,p)=>sum+(p.fundingCurrentWalletCount??0),0);
  const walletProjectionCoveragePct=trackedWalletCount>0
    ?100*currentWalletProjectionCount/trackedWalletCount:null;
  const fundingEvidenceCoveragePct=launchesQueryable && launches.length>0
    ?100*otherWithEvidence.length/launches.length:null;
  const truncatedMints=new Set<string>();
  for(const snapshot of snapshots){
    if(snapshot.funding.trackedWalletsTruncated || snapshot.funding.creatorFundersTruncated ||
        snapshot.funding.relayPathsTruncated || snapshot.funding.threeHopPathsTruncated || snapshot.funding.multiHopPathsTruncated)
      truncatedMints.add(snapshot.mint);
  }
  for(const p of launches)if(p.fundingTruncated===true)truncatedMints.add(p.mint);
  const truncatedLaunchCount=truncatedMints.size+Number(launchesTruncated);
  const multiHopPathsTruncatedLaunchCount=snapshots.filter(s=>s.funding.multiHopPathsTruncated).length;
  const sharedRelayRoots=sharedRoots.filter(root=>root.relayCreatorCount>=2);
  const sharedThreeHopRoots=sharedRoots.filter(root=>root.threeHopCreatorCount>=2);
  const sharedMultiHopRoots=sharedRoots.filter(root=>root.multiHopCreatorCount>=2);
  const sharedCreatorFunders=sharedRoots.filter(root=>root.creatorFundingCreatorCount>=2);
  const currentDeveloperSharedSources=sharedRoots.filter(root=>root.currentDeveloperIncluded);
  const currentDeveloperSharedRelayRoots=sharedRelayRoots.filter(root=>
    root.creators.some(row=>row.currentDeveloper && row.relayLaunchCount>0));
  const currentDeveloperSharedThreeHopRoots=sharedThreeHopRoots.filter(root=>
    root.creators.some(row=>row.currentDeveloper && row.threeHopLaunchCount>0));
  const currentDeveloperSharedMultiHopRoots=sharedMultiHopRoots.filter(root=>
    root.creators.some(row=>row.currentDeveloper && row.multiHopLaunchCount>0));
  const currentDeveloperSharedCreatorFunders=sharedCreatorFunders.filter(root=>
    root.creators.some(row=>row.currentDeveloper && row.creatorFundingLaunchCount>0));
  const otherDeveloperCount=new Set(launches.filter(p=>p.cohortAvailable!==false).map(p=>p.creator)).size;
  const incompleteCoverage=priorFundingUnavailable>0 || launchesTruncated || truncatedLaunchCount>0 ||
    walletProjectionCoveragePct!==100 || !currentFunding.available;
  let status:string;
  if(!launchesQueryable)status="history_unavailable";
  else if(launches.length===0)status="no_other_developer_launches";
  else if(currentDeveloperPairs.length>0 && incompleteCoverage)status="partial_connections_observed";
  else if(currentDeveloperPairs.length>0)status="connections_observed";
  else if(sharedRoots.length>0 && incompleteCoverage)status="partial_shared_sources_observed";
  else if(sharedRoots.length>0)status="shared_sources_between_other_developers";
  else if(!currentFunding.available)status="current_funding_unavailable";
  else if(incompleteCoverage)status="partial_coverage";
  else status="no_shared_funding_sources";
  return {
    policy:"cross-developer-funding-intelligence-v1",status,
    lookbackSeconds:walletPolicy.crossDeveloperLookbackSeconds,
    launchesExamined:launches.length,launchesWithFundingEvidence:otherWithEvidence.length,
    launchesFundingUnavailable:priorFundingUnavailable,launchesTruncated,
    launchesOverLimit:launches.filter(p=>p.cohortStatus==="over_limit").length,
    launchesIncompleteCohort:launches.filter(p=>p.cohortStatus==="incomplete_early_window").length,
    fundingEvidenceCoveragePct,currentFundingAvailable:currentFunding.available,
    trackedWalletCount,currentWalletProjectionCount,walletProjectionCoveragePct,
    truncatedLaunchCount,multiHopPathsTruncatedLaunchCount,
    distinctCreatorCount:new Set(snapshots.map(s=>s.creator)).size,otherDeveloperCount,
    sharedFundingSourceCount:sharedRoots.length,
    sharedRelayRootCount:sharedRelayRoots.length,
    sharedThreeHopRootCount:sharedThreeHopRoots.length,
    sharedMultiHopRootCount:sharedMultiHopRoots.length,
    sharedCreatorFunderCount:sharedCreatorFunders.length,
    currentDeveloperSharedFundingSourceCount:currentDeveloperSharedSources.length,
    currentDeveloperSharedRelayRootCount:currentDeveloperSharedRelayRoots.length,
    currentDeveloperSharedThreeHopRootCount:currentDeveloperSharedThreeHopRoots.length,
    currentDeveloperSharedMultiHopRootCount:currentDeveloperSharedMultiHopRoots.length,
    currentDeveloperSharedCreatorFunderCount:currentDeveloperSharedCreatorFunders.length,
    currentDeveloperConnectedCreatorCount:currentDeveloperConnectedCreators.size,
    creatorPairCount:creatorPairs.length,currentDeveloperCreatorPairCount:currentDeveloperPairs.length,
    sharedSources:sharedRoots.slice(0,limit),
    currentDeveloperSharedSources:currentDeveloperSharedSources.slice(0,limit),
    creatorPairs:creatorPairs.slice(0,limit),
    currentDeveloperCreatorPairs:currentDeveloperPairs.slice(0,limit),
  };
}

export function summarizeWallets(
  mint: string, now: number, cohort: ReturnType<typeof collectCohort>,
  transfers: Transfer[], currentWallets: string[], prior: PriorLaunch[], limit: number,
  launch: LaunchAnchor | null = null,
  transferEvidenceAvailable = true,
  priorLaunchesQueryable = true,
  crossDeveloperLaunches:CrossDeveloperLaunch[] = [],
  crossDeveloperLaunchesQueryable = false,
  crossDeveloperLaunchesTruncated = false,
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
      const repeatMembers=[...members].filter(wallet=>(repeat.get(wallet)?.size??0)>0);
      const repeatTokens=sumMembers(repeatMembers);
      const repeatPriorLaunches=new Set(repeatMembers.flatMap(wallet=>[...(repeat.get(wallet)??[])]));
      return {sender,recipientCount:members.size,broad,earlyBuyTokens,
        observedBuySharePct:share(earlyBuyTokens),repeatRecipientCount:repeatMembers.length,
        repeatRecipientBuySharePct:share(repeatTokens),
        repeatRecipientGroupBuySharePct:earlyBuyTokens>0?100*repeatTokens/earlyBuyTokens:null,
        repeatPriorLaunchCount:repeatPriorLaunches.size,
        members:[...members].sort().slice(0,limit)};
    })
    .sort((a,b)=>b.recipientCount-a.recipientCount || a.sender.localeCompare(b.sender));
  // Build a bounded, directed graph from observed SOL transfers into tracked
  // early buyers before their first purchase. External funders are shown as
  // incoming edges; cycle checks use only edges between tracked cohort nodes.
  const graphCandidates=[...candidates].sort((a,b)=>b.tokens-a.tokens || a.first-b.first ||
    a.wallet.localeCompare(b.wallet));
  const graphBuyers=graphCandidates.slice(0,walletPolicy.fundingGraphWalletLimit);
  const graphNodes=new Set(graphBuyers.map(b=>b.wallet));
  const graphCutoffs=new Map<string,{at:number;signature:string|null}>();
  for (const b of graphBuyers) graphCutoffs.set(b.wallet,{at:b.first,signature:b.firstSignature});
  const graphCreatorIncluded=Boolean(dev && creator.created!==null && !cohort.launchTimeConflict);
  if (graphCreatorIncluded) {
    graphNodes.add(dev!);
    graphCutoffs.set(dev!,{at:creator.created!,signature:null});
  }
  const graphLinks=links.filter(link=>{
    const cutoff=graphCutoffs.get(link.to);
    return link.asset==="SOL" && cutoff!==undefined && link.at<cutoff.at &&
      link.at>=cutoff.at-walletPolicy.fundingLookbackSeconds && link.signature!==cutoff.signature;
  });
  const internalLinks=graphLinks.filter(link=>graphNodes.has(link.from));
  const cohortWallets=new Set(candidates.map(b=>b.wallet));
  const externalFundingLinks=graphLinks.filter(link=>!cohortWallets.has(link.from) &&
    link.from!==dev && link.to!==dev);
  const omittedCohortLinks=graphLinks.filter(link=>cohortWallets.has(link.from) &&
    !graphNodes.has(link.from));
  type Pair = {from:string;to:string;transferCount:number;observedSol:number;firstAt:number;lastAt:number};
  const pairs=new Map<string,Pair>();
  const pairKey=(from:string,to:string)=>from+"\\0"+to;
  for (const link of internalLinks) {
    const key=pairKey(link.from,link.to), row=pairs.get(key);
    if (!row) pairs.set(key,{from:link.from,to:link.to,transferCount:1,
      observedSol:link.quantity,firstAt:link.at,lastAt:link.at});
    else {
      row.transferCount++;
      row.observedSol+=link.quantity;
      row.firstAt=Math.min(row.firstAt,link.at);
      row.lastAt=Math.max(row.lastAt,link.at);
    }
  }
  const outgoing=new Map<string,Set<string>>();
  for (const row of pairs.values()) {
    if (!outgoing.has(row.from)) outgoing.set(row.from,new Set());
    outgoing.get(row.from)!.add(row.to);
  }
  const cycles:Array<{length:number;wallets:string[];firstAt:number;lastAt:number;
    spanSeconds:number;observedSolOnEdges:number;edges:Array<{from:string;to:string;
      transferCount:number;observedSol:number;firstAt:number}>}>=[];
  const cycle=(wallets:string[],edges:Pair[])=>{
    const firstAt=Math.min(...edges.map(e=>e.firstAt));
    const lastAt=Math.max(...edges.map(e=>e.firstAt));
    cycles.push({length:edges.length,wallets,firstAt,lastAt,spanSeconds:lastAt-firstAt,
      observedSolOnEdges:edges.reduce((sum,e)=>sum+e.observedSol,0),
      edges:edges.map(e=>({from:e.from,to:e.to,transferCount:e.transferCount,
        observedSol:e.observedSol,firstAt:e.firstAt}))});
  };
  const graphNames=[...graphNodes].sort();
  for (const from of graphNames) {
    for (const to of outgoing.get(from)??[]) {
      if (from.localeCompare(to)>=0) continue;
      const forward=pairs.get(pairKey(from,to))!,reverse=pairs.get(pairKey(to,from));
      if (!reverse) continue;
      const ordered=forward.firstAt<reverse.firstAt?[forward,reverse]:[reverse,forward];
      if (ordered[0]!.firstAt!==ordered[1]!.firstAt &&
          ordered[1]!.firstAt-ordered[0]!.firstAt<=walletPolicy.fundingLookbackSeconds)
        cycle([ordered[0]!.from,ordered[0]!.to,ordered[0]!.from],ordered);
    }
  }
  for (const a of graphNames) {
    for (const b of outgoing.get(a)??[]) {
      if (b.localeCompare(a)<=0) continue;
      for (const c of outgoing.get(b)??[]) {
        if (c===a || c===b || c.localeCompare(a)<=0) continue;
        if (!(outgoing.get(c)?.has(a))) continue;
        const edges=[pairs.get(pairKey(a,b))!,pairs.get(pairKey(b,c))!,pairs.get(pairKey(c,a))!];
        if (edges[0]!.firstAt<edges[1]!.firstAt && edges[1]!.firstAt<edges[2]!.firstAt &&
            edges[2]!.firstAt-edges[0]!.firstAt<=walletPolicy.fundingLookbackSeconds)
          cycle([a,b,c,a],edges);
      }
    }
  }
  cycles.sort((a,b)=>a.spanSeconds-b.spanSeconds ||
    b.observedSolOnEdges-a.observedSolOnEdges || a.wallets.join("/").localeCompare(b.wallets.join("/")));
  const graphCurrent=graphBuyers.filter(b=>current.has(b.wallet)).length+
    (graphCreatorIncluded && current.has(dev!)?1:0);
  const graphCoveragePct=graphNodes.size?100*graphCurrent/graphNodes.size:null;
  const currentFunding=launchFundingEvidence(
    links,graphCreatorIncluded?dev:null,graphCreatorIncluded?creator.created:null,
    graphBuyers.map(b=>({wallet:b.wallet,first:b.first,firstSignature:b.firstSignature,tokens:b.tokens})),
    new Set(candidates.map(b=>b.wallet)),transferEvidenceAvailable,candidates.length,graphCurrent,graphNodes.size,
    graphCandidates.length>graphBuyers.length,limit);
  const crossLaunchFundingReport=crossLaunchFunding(mint,creator.created,
    graphCreatorIncluded?dev:null,now,currentFunding,prior,priorLaunchesQueryable,limit);
  const crossDeveloperFundingReport=crossDeveloperFunding(mint,creator.created,
    graphCreatorIncluded?dev:null,now,currentFunding,crossDeveloperLaunches,
    crossDeveloperLaunchesQueryable,crossDeveloperLaunchesTruncated,limit);
  const fundingGraph={
    policy:"observed-sol-transfer-graph-v1",
    available:transferEvidenceAvailable,
    status:!transferEvidenceAvailable?"unavailable":graphCurrent===0?"no_current_wallet_projections":
      graphLinks.length?"observed":"no_observed_links",
    candidateBuyerCount:candidates.length,trackedBuyerCount:graphBuyers.length,
    trackedWalletCount:graphNodes.size,creatorIncluded:graphCreatorIncluded,
    trackedWalletsTruncated:graphCandidates.length>graphBuyers.length,
    currentWalletProjectionCount:graphCurrent,currentWalletProjectionPct:graphCoveragePct,
    observedInboundTransferCount:graphLinks.length,
    internalTransferCount:internalLinks.length,
    internalObservedSol:internalLinks.reduce((sum,e)=>sum+e.quantity,0),
    externalFundingTransferCount:externalFundingLinks.length,
    externalFunderCount:new Set(externalFundingLinks.map(e=>e.from)).size,
    externallyFundedBuyerCount:new Set(externalFundingLinks.map(e=>e.to)).size,
    externalObservedSol:externalFundingLinks.reduce((sum,e)=>sum+e.quantity,0),
    omittedCohortSenderTransferCount:omittedCohortLinks.length,
    directedPairCount:pairs.size,
    cycle2Count:cycles.filter(c=>c.length===2).length,
    cycle3Count:cycles.filter(c=>c.length===3).length,
    cycles:cycles.slice(0,limit),
    externalFunders:currentFunding.funders.filter(f=>f.senderRole==="external").slice(0,limit),
    creatorFunders:currentFunding.creatorFunders,
    relayPathCount:currentFunding.relayPathCount,relayPathsTruncated:currentFunding.relayPathsTruncated,
    creatorFundersTruncated:currentFunding.creatorFundersTruncated,
    relayPaths:currentFunding.relayPaths.slice(0,limit),
    threeHopPathCount:currentFunding.threeHopPaths.length,
    threeHopPaths:currentFunding.threeHopPaths.slice(0,limit),
    threeHopPathsTruncated:currentFunding.threeHopPathsTruncated,
    multiHopPathCount:currentFunding.multiHopPathCount,
    multiHopPathsTruncated:currentFunding.multiHopPathsTruncated,
    multiHopPaths:currentFunding.multiHopPaths.slice(0,limit),
    multiHopExpansions:currentFunding.multiHopExpansions,
    edges:[...pairs.values()].sort((a,b)=>b.observedSol-a.observedSol ||
      b.transferCount-a.transferCount || a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
      .slice(0,limit),
  };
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
    priorLaunchesOverLimit:prior.filter(p=>p.cohortStatus==="over_limit" ||
      (p.cohortAvailable===false && p.cohortStatus===undefined)).length,
    priorLaunchesIncompleteEarlyWindow:prior.filter(p=>p.cohortStatus==="incomplete_early_window").length,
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
  // One result per wallet and prior mint, restricted to fully elapsed windows.
  const history=new Map<string,Map<string,number>>();
  for(const p of prior){
    if(!p.closed || !p.created || !creator.created || p.mint===mint || p.cohortAvailable===false ||
       p.created+walletPolicy.followSeconds>creator.created)continue;
    for(const s of p.closed){
      if(!buyers.has(s.wallet) || !Number.isFinite(s.grossSol))continue;
      const results=history.get(s.wallet)??new Map<string,number>();
      results.set(p.mint,s.grossSol);
      history.set(s.wallet,results);
    }
  }
  const evaluated=profiles.flatMap(p=>{
    const results=history.get(p.wallet);
    if(!results || results.size<3)return [];
    const values=[...results.values()];
    const wins=values.filter(v=>v>0).length;
    const lamports=values.reduce((sum,v)=>sum+Math.round(v*1e9),0);
    if(!Number.isSafeInteger(lamports))return [];
    const grossSol=lamports/1e9;
    const linked=linkedMembers.has(p.wallet) || broadMembers.has(p.wallet) ||
      p.sharedTransferCount>0 || (recipients.get(p.wallet)?.size??0)>0 ||
      (inbound.get(p.wallet)??[]).some(l=>buyers.has(l.from)) || creatorSenders.has(p.wallet);
    return [{wallet:p.wallet,launches:results.size,wins,grossSol,linked,
      qualifies:grossSol>0 && wins*3>=results.size*2,earlyBuyTokens:p.earlyBuyTokens}];
  });
  const qualified=evaluated.filter(p=>p.qualifies);
  const excluded=qualified.filter(p=>p.linked);
  const ready=!cohort.invalidTrades && cohort.earlyElapsed && cohort.anchor==="stored_creation" && dev &&
    !cohort.launchTimeConflict && priorLaunchesQueryable && evaluated.length>0 && candidateTotal>0;
  const fundingReady=transferEvidenceAvailable && !conflicts && !discarded &&
    current.has(dev??"") && profiles.every(p=>p.walletProjectionCurrent);
  const smartMoney={
    policy:"same-creator-closed-sample-v1",
    status:!ready?"insufficient_history_or_window":!fundingReady?"incomplete_funding":"observed",
    evaluatedCount:evaluated.length,qualifiedCount:qualified.length,linkedCount:excluded.length,
    evaluatedBuySharePct:candidateTotal>0?100*(evaluated.reduce((n,p)=>n+p.earlyBuyTokens,0)/candidateTotal):null,
    score:ready && fundingReady ? 100*(qualified.reduce((n,p)=>n+(p.linked?0:p.earlyBuyTokens),0)/candidateTotal):null,
    examples:qualified.slice(0,limit),
  };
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
    smartMoney,
    repeatHistory,
    fundingGraph,
    crossLaunchFunding:crossLaunchFundingReport,
    crossDeveloperFunding:crossDeveloperFundingReport,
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
