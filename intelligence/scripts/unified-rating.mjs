import {parseSourceId} from "@claude-project/contracts";

const policy={
  version:"unified-launch-v1",mentionSeconds:300,decisionSeconds:360,
  weights:{tg:12.5,x:12.5,smartMoney:25,developer:25,antiManipulation:25},
  interpretation:"descriptive_index_not_a_probability_or_trading_signal",
};
const names={tg:"Telegram",x:"X",smartMoney:"Smart Money",developer:"Создатель",
  antiManipulation:"Обратный риск"};
const round=x=>Math.round(x*100)/100;
const valid=x=>Number.isFinite(x) && x>=0 && x<=100;

export function socialSnapshots(reports,asOf,capturedAt){
  if(!Number.isSafeInteger(asOf) || !Number.isSafeInteger(capturedAt) || capturedAt<asOf)
    throw Error("invalid_capture_clock");
  return reports.flatMap(report=>report.recentMentions.map(m=>({
    kind:"source-mention-v1",tokenId:"solana:"+m.mint,source:m.source,
    published:m.published,received:m.received,asOf,capturedAt,
    timingPolicy:report.timingPolicy.version,timingScore:m.timingScore,
  })));
}

// Never substitute a later score for the first captured state of a source.
function indexSocial(byMint,reports){
  const index=new Map();
  for(const r of reports){
    if(r?.kind!=="source-mention-v1" || r.timingPolicy!=="source-timing-v1" ||
       typeof r.tokenId!=="string" || !r.tokenId.startsWith("solana:"))continue;
    const row=byMint.get(r.tokenId.slice(7));
    const id=parseSourceId(r.source);
    if(!row || !id || id.id!==r.source)continue;
    const start=row.created*1000;
    if(![r.published,r.received,r.asOf,r.capturedAt].every(Number.isSafeInteger) ||
       r.published<start || r.published>=start+policy.mentionSeconds*1000 ||
       r.published>r.received || r.received>r.asOf || r.asOf>r.capturedAt ||
       r.capturedAt>=start+policy.decisionSeconds*1000)continue;
    if(!index.has(row.mint))index.set(row.mint,new Map());
    const sources=index.get(row.mint);
    const prior=sources.get(id.id);
    const score=valid(r.timingScore)?r.timingScore:null;
    if(!prior || r.capturedAt<prior.at){
      sources.set(id.id,{platform:id.platform,source:id.id,at:r.capturedAt,score});
    }else if(r.capturedAt===prior.at && prior.score!==score){
      prior.score=null;
      prior.conflict=true;
    }
  }
  return index;
}

function factor(key,value,reason,details={},bounds=null){
  const weight=policy.weights[key];
  const score=valid(value)?value:null;
  const low=score??bounds?.low??0,high=score??bounds?.high??100;
  return {weight,score,points:score===null?null:score*weight/100,
    minPoints:low*weight/100,maxPoints:high*weight/100,
    reason:score===null?reason:null,...details};
}

function socialFactor(platform,sources){
  const observed=sources.filter(s=>s.platform===platform);
  const usable=observed.filter(s=>s.score!==null)
    .sort((a,b)=>a.score-b.score || a.source.localeCompare(b.source));
  const n=usable.length,mid=Math.floor(n/2);
  const median=n?(n%2?usable[mid].score:(usable[mid-1].score+usable[mid].score)/2):null;
  return factor(platform,median,observed.length?"no_source_history":"no_timely_mention",{
    observed:observed.length,usable:n,conflicts:observed.filter(s=>s.conflict).length,
    sources:usable.slice(0,5).map(s=>({source:s.source,score:s.score,capturedAt:s.at})),
  });
}

export function unifiedRating(byMint,reports,review,developers){
  const social=indexSocial(byMint,reports);
  const prior=new Map();
  for(const developer of developers.developers)
    for(const l of developer.launches)prior.set(l.mint,l.beforeLaunch);
  const risks=new Map(review.launches.map(l=>[l.mint,l.manipulationRisk]));
  const excluded=new Map(review.riskSummary.excludedLaunches.map(l=>[l.mint,l.reason]));
  const tokens=[];
  for(const row of byMint.values()){
    const history=prior.get(row.mint);
    const risk=risks.get(row.mint);
    const smart=history?row.smartSnapshot:null;
    const sources=[...(social.get(row.mint)?.values()??[])];
    const factors={
      tg:socialFactor("tg",sources),x:socialFactor("x",sources),
      smartMoney:factor("smartMoney",smart?.score,!history?"unverified_creator":
        row.smartConflict?"snapshot_conflict":"no_timely_wallet_score",{ageSeconds:smart?.age??null}),
      developer:factor("developer",history?.score,history?"too_few_prior_outcomes":"unverified_creator",
        {priorPairs:history?.paired??null}),
      antiManipulation:factor("antiManipulation",valid(risk?.score)?100-risk.score:null,
        excluded.get(row.mint)??"insufficient_risk_evidence",
        {riskScore:risk?.score??null,blockers:risk?.blockers??[]},
        risk?.bounds?{low:100-risk.bounds.high,high:100-risk.bounds.low}:null),
    };
    const entries=Object.entries(factors);
    const known=entries.filter(([,f])=>f.score!==null);
    const missing=entries.filter(([,f])=>f.score===null).map(([k])=>k);
    const coverage=known.reduce((sum,[,f])=>sum+f.weight,0);
    const low=entries.reduce((sum,[,f])=>sum+f.minPoints,0);
    const high=entries.reduce((sum,[,f])=>sum+f.maxPoints,0);
    tokens.push({tokenId:"solana:"+row.mint,cutoffExclusive:row.created+policy.decisionSeconds,
      rank:null,score:missing.length?null:round(low),knownWeightPct:coverage,
      bounds:coverage || risk?.bounds?{low:round(low),high:round(high)}:null,
      strengths:known.filter(([,f])=>f.score>50).map(([k])=>k),
      weaknesses:known.filter(([,f])=>f.score<50).map(([k])=>k),
      missing,factors});
  }
  tokens.sort((a,b)=>(b.score??-1)-(a.score??-1) || b.knownWeightPct-a.knownWeightPct ||
    a.tokenId.localeCompare(b.tokenId));
  let ranked=0;
  for(const [i,row] of tokens.entries()){
    if(row.score===null)break;
    row.rank=i && tokens[i-1].score===row.score?tokens[i-1].rank:i+1;
    ranked++;
  }
  return {policy,ranked,total:tokens.length,tokens};
}

const reasons={
  no_timely_mention:"нет снимка упоминания",no_source_history:"нет оценки источника",
  unverified_creator:"создатель не подтверждён",snapshot_conflict:"конфликт снимков",
  no_timely_wallet_score:"нет своевременного балла",too_few_prior_outcomes:"мало прошлых исходов",
  insufficient_risk_evidence:"мало данных о риске",unverified:"нет подтверждения",
  missing:"нет сделок",invalid:"неоднозначные сделки",
};
export function ratingTable(report){
  const lines=["Рейтинг токенов · полная оценка "+report.ranked+" из "+report.total,
    "Вклад в баллах · отсутствующие факторы не заменяются нулём"];
  for(const r of report.tokens){
    const value=r.score!==null?"№"+r.rank+" · "+r.score.toFixed(2):
      r.bounds?"диапазон "+r.bounds.low+"–"+r.bounds.high:"нет оценки";
    lines.push(r.tokenId+" · "+value+" · покрытие весов "+r.knownWeightPct+"%");
    lines.push(Object.entries(r.factors).map(([k,f])=>names[k]+" "+
      (f.score===null?reasons[f.reason]:f.points.toFixed(2)+"/"+f.weight)).join(" · "));
  }
  return lines.join("\n");
}
