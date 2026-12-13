import {isWalletCreator} from "../dist/wallet-research.js";

const SOL="So11111111111111111111111111111111111111112";
const MIN_LAUNCHES=3;
const EARLY=300;
const FOLLOW=3660;

// Direction describes the pool base asset. Always express it relative to the launch mint.
export function tokenSide(t){
  const buy=t.direction==="buy" || t.direction==="B";
  if(!buy && t.direction!=="sell" && t.direction!=="S")return null;
  if(t.baseAsset!==SOL && t.baseAsset!==t.mint)return null;
  return buy===(t.baseAsset===t.mint)?"buy":"sell";
}

export function observeEarly(row,t,at,lamports){
  const wallet=t.signing_wallet;
  const side=tokenSide(t);
  if(!side || !isWalletCreator(wallet) || wallet===row.mint){
    row.earlyInvalid=true;
    return;
  }
  const flow=row.early.get(wallet)??{firstBuy:Infinity,lastSale:-Infinity,saleLamports:0n};
  if(side==="buy")flow.firstBuy=Math.min(flow.firstBuy,at);
  else{
    flow.lastSale=Math.max(flow.lastSale,at);
    flow.saleLamports+=lamports;
  }
  row.early.set(wallet,flow);
}

// Use only buyers from completed earlier cohorts, never another simultaneous launch.
function evidence(row,seenBuyers,changePct){
  const valid=row.early.size>0 && !row.earlyInvalid;
  const buyers=[],repeatBuyers=[],repeatSellers=[];
  const creatorSales=row.early.get(row.creator)?.saleLamports??0n;
  if(valid){
    for(const [wallet,flow] of row.early){
      if(wallet===row.creator || !Number.isFinite(flow.firstBuy))continue;
      buyers.push(wallet);
      if(!seenBuyers.has(wallet))continue;
      repeatBuyers.push(wallet);
      if(flow.lastSale>flow.firstBuy)repeatSellers.push(wallet);
    }
  }
  const item={mint:row.mint,created:row.created,earlyStatus:row.earlyInvalid?"invalid":
      valid?"observed":"missing",
    creatorSaleLamports:valid?creatorSales.toString():null,
    earlyBuyerCount:valid?buyers.length:null,repeatBuyerCount:valid?repeatBuyers.length:null,
    repeatSellerCount:valid?repeatSellers.length:null,
    repeatSellerExamples:repeatSellers.sort().slice(0,5),
    earlyExit:valid?creatorSales>0n || repeatSellers.length>0:null,
    changePct:row.priceInvalid?null:changePct??null};
  return {buyers,item};
}

function summarize(items,cutoff){
  let early=0,creatorSales=0,repeated=0,exits=0,paired=0,positive=0,qualified=0;
  let closed=0;
  const changes=[];
  for(const a of items){
    if(a.created+EARLY>cutoff)continue;
    closed++;
    if(a.earlyExit===null)continue;
    early++;
    if(a.creatorSaleLamports!=="0")creatorSales++;
    if(a.repeatSellerCount>0)repeated++;
    if(a.earlyExit)exits++;
    if(a.created+FOLLOW>cutoff || a.changePct===null)continue;
    changes.push(a.changePct);
    paired++;
    if(a.changePct>0){
      positive++;
      if(!a.earlyExit)qualified++;
    }
  }
  changes.sort((a,b)=>a-b);
  const mid=Math.floor(paired/2);
  return {closedEarlyWindows:closed,earlyObserved:early,creatorSaleLaunches:creatorSales,
    repeatSellerLaunches:repeated,earlyExitLaunches:exits,
    earlyExitPct:early>=MIN_LAUNCHES?100*exits/early:null,
    paired,positive,qualified,medianChangePct:!paired?null:
      paired%2?changes[mid]:(changes[mid-1]+changes[mid])/2,
    score:paired>=MIN_LAUNCHES?100*qualified/paired:null};
}

export function rankDevelopers(rows,sample,audit){
  const signed=new Map();
  for(const a of audit){
    if(signed.has(a.mint))throw Error("duplicate_creator_evidence");
    signed.set(a.mint,a);
  }
  const groups=new Map();
  const prices=new Map(sample.map(r=>[r.mint,r.changePct]));
  let excluded=0;
  for(const row of rows){
    const a=signed.get(row.mint);
    if(!a || a.status!=="verified_instruction" || a.creatorSigned!==true ||
       !isWalletCreator(a.creator) || a.creator!==row.creator || a.created!==row.created ||
       a.signature!==row.signature || a.slot!==Number(row.slot)){
      excluded++;continue;
    }
    if(!groups.has(a.creator))groups.set(a.creator,[]);
    groups.get(a.creator).push(row);
  }
  const developers=[];
  for(const [creator,launches] of groups){
    launches.sort((a,b)=>a.created-b.created || a.mint.localeCompare(b.mint));
    const seenBuyers=new Set(),pending=[],items=[];
    let next=0;
    for(const row of launches){
      while(next<pending.length && items[next].created+EARLY<=row.created){
        for(const wallet of pending[next])seenBuyers.add(wallet);
        next++;
      }
      const beforeLaunch=summarize(items,row.created);
      const {item,buyers}=evidence(row,seenBuyers,prices.get(row.mint));
      pending.push(buyers);
      items.push({...item,beforeLaunch});
    }
    developers.push({creator,...summarize(items,Infinity),launches:items});
  }
  developers.sort((a,b)=>(b.score??-1)-(a.score??-1) || b.paired-a.paired ||
    b.earlyObserved-a.earlyObserved || a.creator.localeCompare(b.creator));
  // Separate ordering. Higher exit frequency is a review priority, not a performance score.
  const earlyReview=developers.filter(d=>d.earlyExitPct!==null)
    .sort((a,b)=>b.earlyExitPct-a.earlyExitPct || b.earlyObserved-a.earlyObserved ||
      a.creator.localeCompare(b.creator))
    .map(({creator,earlyObserved,earlyExitLaunches,earlyExitPct})=>
      ({creator,earlyObserved,earlyExitLaunches,earlyExitPct}));
  return {policy:"signed-creator-history-v1",earlyReview,minimumLaunches:MIN_LAUNCHES,
    excludedLaunches:excluded,scoredCreators:developers.filter(a=>a.score!==null).length,
    creatorsWithEarlyRate:earlyReview.length,developers};
}
