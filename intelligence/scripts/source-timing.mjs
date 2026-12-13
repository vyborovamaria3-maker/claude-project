import {isSolanaSignature,parseTokenId} from "@claude-project/contracts";
import {isWalletCreator} from "../dist/wallet-research.js";
import {policy} from "../dist/source-ranking.js";

export const timingPolicy={
  version:"source-timing-v1",firstMatureMinutes:20,hourMatureMinutes:65,
  priorSurgePct:50,reversalPct:-30,minimumEvaluated:policy.minimumEvaluated,
  minimumCoverage:policy.minimumCoverage,maxLagMinutes:policy.maxCollectionLagMinutes,
  maxExamples:5,
};

const minute=60000;
function change(start,end){
  if(!Number.isFinite(start) || start<=0 || !Number.isFinite(end) || end<0)return null;
  const pct=100*(end/start-1);
  return Number.isFinite(pct)?pct:null;
}
const rate=(n,total)=>total?n/total:null;

function describe(values,matured){
  const n=values.length;
  const wins=values.filter(x=>x>0).length;
  const sorted=[...values].sort((a,b)=>a-b);
  const mid=Math.floor(n/2);
  const average=values.reduce((sum,x)=>sum+x/Math.max(n,1),0);
  return {matured,evaluated:n,missing:matured-n,coverage:rate(n,matured),
    wins,winRate:rate(wins,n),meanReturnPct:n && Number.isFinite(average)?average:null,
    medianReturnPct:!n?null:n%2?sorted[mid]:sorted[mid-1]/2+sorted[mid]/2};
}

// Only the first observed creator sale is present in the native wallet report.
// A missing match is not evidence of no sales. Reject ambiguous per-mint inputs.
export function indexCreatorSales(reports,now){
  const seen=new Set(),sales=new Map();
  for(const r of reports){
    const parsed=typeof r?.tokenId==="string"?parseTokenId(r.tokenId):null;
    const at=Date.parse(r?.generatedAt);
    const creator=r?.creator;
    const start=r?.window?.start;
    if(!parsed || seen.has(parsed.mint) || !Number.isFinite(at) || at>now ||
      r.policy?.version!=="wallet-research-v1" || r.window?.anchor!=="stored_creation" ||
      r.window.launchTimeConflict!==false || !Number.isSafeInteger(start) || start<=0 ||
      creator?.status!=="stored_claim" || !isWalletCreator(creator.address) ||
      creator.address===parsed.mint || creator.created!==start || start*1000>at)
      throw Error("invalid_wallet_report");
    seen.add(parsed.mint);
    const sale=creator.observedSales;
    if(sale===null)continue;
    if(!Number.isSafeInteger(sale?.firstAt) || sale.firstAt<start ||
      sale.firstAt>=start+86400 || sale.firstAt*1000>at ||
      !isSolanaSignature(sale.firstSignature))throw Error("invalid_wallet_report");
    sales.set(parsed.mint,{address:creator.address,at:sale.firstAt*1000,signature:sale.firstSignature});
  }
  return sales;
}

function timingFor(rows,now,sales){
  const after15=[],after60=[],after24=[],prior=[],examples=[];
  let mature15=0,mature60=0,mature24=0,lateCollection=0,paired=0,earlyWins=0;
  let surges=0,surgesWithExit=0,reversals=0,saleMatches=0,saleReversals=0;
  for(const row of rows){
    if(row.forwarded)continue;
    const age=now-row.published;
    if(age>=policy.matureHours*60*minute){
      mature24++;
      const daily=change(row.entry,row.exit);
      if(daily!==null)after24.push(daily);
    }
    if(age<timingPolicy.firstMatureMinutes*minute)continue;
    mature15++;
    const short=change(row.entry,row.after15);
    if(short!==null)after15.push(short);
    if(age<timingPolicy.hourMatureMinutes*minute)continue;
    mature60++;
    const hour=change(row.entry,row.after60);
    if(hour!==null)after60.push(hour);
    const lag=row.received-row.published;
    if(lag<0 || lag>timingPolicy.maxLagMinutes*minute){lateCollection++;continue;}
    const before=change(row.preHour,row.justBefore);
    const surge=before!==null && before>=timingPolicy.priorSurgePct;
    if(before!==null)prior.push(before);
    if(surge)surges++;
    if(before!==null && hour!==null){
      paired++;
      if(!surge && hour>0)earlyWins++;
      if(surge)surgesWithExit++;
    }
    const reversal=surge && hour!==null && hour<=timingPolicy.reversalPct;
    if(reversal)reversals++;
    const sale=sales.get(row.mint);
    const sold=sale && sale.at>row.published && sale.at<=row.published+60*minute;
    if(sold)saleMatches++;
    if(sold && reversal)saleReversals++;
    if(sold || reversal)examples.push({mint:row.mint,published:new Date(row.published).toISOString(),
      beforePct:before,afterHourPct:hour,reversal,firstObservedCreatorSale:sold?sale:null});
  }
  const blockers=[];
  if(paired<timingPolicy.minimumEvaluated)blockers.push("too_few_timed_outcomes");
  if(!mature60 || paired<timingPolicy.minimumCoverage*mature60)blockers.push("low_timing_coverage");
  examples.sort((a,b)=>Number(!!b.firstObservedCreatorSale)-Number(!!a.firstObservedCreatorSale) ||
    b.published.localeCompare(a.published) || a.mint.localeCompare(b.mint));
  return {
    after15m:describe(after15,mature15),after1h:describe(after60,mature60),after24h:describe(after24,mature24),
    lateCollection,priorEvaluated:prior.length,priorSurges:surges,priorSurgeRate:rate(surges,prior.length),
    surgesWithExit,reversals,reversalRate:rate(reversals,surgesWithExit),
    saleMatches,saleReversals,examples:examples.slice(0,timingPolicy.maxExamples),
    exampleCount:examples.length,paired,coverage:rate(paired,mature60),earlyWins,
    score:blockers.length?null:Math.round(10000*earlyWins/paired)/100,rank:null,blockers,
  };
}

export function sourceTiming(calls,now,sales=new Map()){
  const groups=new Map();
  for(const row of calls){
    if(!groups.has(row.source))groups.set(row.source,[]);
    groups.get(row.source).push(row);
  }
  const results=new Map();
  for(const [source,rows] of groups)results.set(source,timingFor(rows,now,sales));
  const ordered=[...results.values()].filter(r=>r.score!==null).sort((a,b)=>b.score-a.score);
  ordered.forEach((r,i)=>{r.rank=i && ordered[i-1].score===r.score?ordered[i-1].rank:i+1;});
  return results;
}
