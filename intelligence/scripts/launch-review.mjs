import {tokenSide} from "./developer-ranking.mjs";
import {isWalletCreator} from "../dist/wallet-research.js";

const policy={version:"extract-launch-review-v1",seconds:300,cycleSeconds:60,
  minimumCycles:3,tolerancePct:5,minimumGroup:3,maxPairs:250000,maxExamples:5};

function integer(x){
  if(typeof x==="string" && /^\d+$/.test(x))x=Number(x);
  return Number.isSafeInteger(x) && x>=0?x:null;
}

// For a signer, match only adjacent, non-overlapping purchases and sales.
function analyze(row){
  const wallets=new Map(),positions=new Set(),slots=new Map();
  let gross=0n,matched=0n,cycles=0;
  const examples=[];
  if(row.earlyInvalid)return null;
  for(const {t,at,tokens,lamports} of row.reviewTrades){
    const slot=integer(t.slot),index=integer(t.tx_idx),side=tokenSide(t);
    const position=slot+":"+index;
    const wallet=t.signing_wallet;
    if(!slot || slot<Number(row.slot) || index===null || positions.has(position) ||
       !side || !isWalletCreator(wallet) || wallet===row.mint)return null;
    positions.add(position);
    if(!wallets.has(wallet))wallets.set(wallet,[]);
    wallets.get(wallet).push({slot,index,at,tokens,lamports,side,signature:t.signature});
    gross+=lamports;
  }
  if(!gross)return null;
  for(const [wallet,events] of wallets){
    events.sort((a,b)=>a.slot-b.slot || a.index-b.index);
    const first=events.find(e=>e.side==="buy");
    if(first && wallet!==row.creator){
      if(!slots.has(first.slot))slots.set(first.slot,[]);
      slots.get(first.slot).push({wallet,signature:first.signature});
    }
    const hits=[];
    let volume=0n;
    for(let i=1;i<events.length;i++){
      const buy=events[i-1],sell=events[i];
      if(buy.side!=="buy" || sell.side!=="sell" || sell.at<buy.at ||
         sell.at-buy.at>policy.cycleSeconds)continue;
      const delta=buy.tokens>sell.tokens?buy.tokens-sell.tokens:sell.tokens-buy.tokens;
      if(delta*100n>buy.tokens*BigInt(policy.tolerancePct))continue;
      volume+=buy.lamports+sell.lamports;
      hits.push({buy:buy.signature,sell:sell.signature,seconds:sell.at-buy.at});
    }
    if(hits.length>=policy.minimumCycles){
      cycles+=hits.length;
      matched+=volume;
      examples.push({wallet,cycles:hits.length,lamports:String(volume),transactions:hits.slice(0,3)});
    }
  }
  examples.sort((a,b)=>b.cycles-a.cycles || a.wallet.localeCompare(b.wallet));
  const groups=[...slots].filter(([,buyers])=>buyers.length>=policy.minimumGroup)
    .sort(([a],[b])=>a-b).map(([slot,buyers])=>({slot,
      buyers:buyers.sort((a,b)=>a.wallet.localeCompare(b.wallet))}));
  const grouped=new Set(groups.flatMap(g=>g.buyers.map(b=>b.wallet)));
  const overlap=examples.filter(e=>grouped.has(e.wallet));
  return {groups,summary:{mint:row.mint,creator:row.creator,swaps:row.reviewTrades.length,
    grossLamports:String(gross),cycleLamports:String(matched),
    cycleVolumePct:100*(Number(matched)/Number(gross)),cycles,cycleSigners:examples.length,
    groupedCycleSigners:overlap.length,groupedCycleExamples:overlap.slice(0,policy.maxExamples),
    cycleExamples:examples.slice(0,policy.maxExamples),groupCount:groups.length,
    groupExamples:groups.slice(0,policy.maxExamples).map(g=>({slot:g.slot,
      size:g.buyers.length,buyers:g.buyers.slice(0,policy.maxExamples)}))}};
}

export function launchReview(rows,audit){
  const identities=new Map(audit.map(a=>[a.mint,a]));
  const excluded={unverified:0,missing:0,invalid:0};
  const launches=[],pairs=new Map();
  let comparisons=0,truncated=false;
  for(const row of [...rows].sort((a,b)=>a.created-b.created || a.mint.localeCompare(b.mint))){
    const a=identities.get(row.mint);
    if(a?.status!=="verified_instruction" || a.creatorSigned!==true || !isWalletCreator(row.creator) ||
       a.creator!==row.creator || a.signature!==row.signature || a.created!==row.created ||
       a.slot!==Number(row.slot)){excluded.unverified++;continue;}
    if(!row.earlyInvalid && !row.reviewTrades.length){excluded.missing++;continue;}
    const result=analyze(row);
    if(!result){excluded.invalid++;continue;}
    launches.push(result.summary);
    if(truncated)continue;
    groups: for(const {slot,buyers} of result.groups){
      for(let i=0;i<buyers.length;i++)for(let j=i+1;j<buyers.length;j++){
        if(comparisons===policy.maxPairs){truncated=true;break groups;}
        comparisons++;
        const left=buyers[i],right=buyers[j],key=left.wallet+":"+right.wallet;
        const occurrence={mint:row.mint,creator:row.creator,slot,
          signatures:[left.signature,right.signature]};
        const previous=pairs.get(key);
        if(!previous){pairs.set(key,occurrence);continue;}
        if(!previous.examples){
          pairs.set(key,{wallets:[left.wallet,right.wallet],launchCount:2,
            examples:[previous,occurrence]});
        }else{
          previous.launchCount++;
          if(previous.examples.length<policy.maxExamples)previous.examples.push(occurrence);
        }
      }
    }
  }
  const recurring=[...pairs.values()].filter(p=>p.examples)
    .sort((a,b)=>b.launchCount-a.launchCount || a.wallets.join(":").localeCompare(b.wallets.join(":")));
  return {policy,excluded,evaluated:launches.length,
    launchesWithCycles:launches.filter(l=>l.cycles>0).length,
    launchesWithGroupedCycles:launches.filter(l=>l.groupedCycleSigners>0).length,
    launchesWithGroups:launches.filter(l=>l.groupCount>0).length,
    comparisons,truncated,recurringPairCount:recurring.length,
    recurringPairs:recurring.slice(0,50),launches,
    interpretation:"observed_patterns_only_not_proof_of_manipulation_or_common_control"};
}
