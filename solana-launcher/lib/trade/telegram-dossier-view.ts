// Read-only, bounded presentation contract. No requests and no user-controlled HTML.
import {publicPostUrl} from "./telegram-archive-read.ts";
import type {TelegramArchive} from "./telegram-archive-read.ts";
import type {TgLiveReport,XArchive} from "./unified-source-loaders";
import type {SourceSlot} from "./unified-source-coordinator";
import type {AnalysisData} from "../../app/trade/analysis/page";

export const DOSSIER_WINDOWS = ["5m","15m","1h","4h","24h","72h"] as const;
export type DossierWindowLabel = typeof DOSSIER_WINDOWS[number];
export type DossierPost = {url:string;handle:string;at:string;explicit:boolean|null;excerpt:string|null;editedAt:string|null;forwardedFrom:string|null};
export type DossierWindow = {label:DossierWindowLabel;eligible:number;samples:number;medianReturnPct:number|null;medianPeakPct:number|null;medianDrawdownPct:number|null;positiveRate:number|null;twoXRate:number|null;fiveXRate:number|null;confidence95:[number,number]|null};
export type DossierCohort = {dimension:"period"|"weekday"|"utc_hour"|"market_cap"|"narrative";label:string;samples:number;eligible:number;medianReturnPct:number|null;positiveRate:number|null;confidence95:[number,number]|null};
export type DossierConnection = {kind:"forward_observed"|"x_link_observed";target:string;evidence:string[]};
export type DossierHistoryCall={mint:string;at:string;url:string;outcome:"win"|"loss"|"rug"|"win_then_rug"|"pending"|null;return24hPct:number|null};
export type DossierHistory = {
  asOf:string;uniqueMints:number;evaluated:number;pending:number;wins:number|null;rugs:number|null;winThenRug:number|null;winRate:number|null;rugRate:number|null;
  first:number|null;top3:number|null;medianLeadMinutes:number|null;originalityKnown:number;forwarded:number|null;
  windows:DossierWindow[];cohorts:DossierCohort[];
  calls:DossierHistoryCall[]|null;callsTruncated:boolean|null;
  entry:{marketCapMedianUsd:number|null;liquidityMedianUsd:number|null;tokenAgeMedianMinutes:number|null;timeTo2xMedianMinutes:number|null;timeToDrawdownMedianMinutes:number|null};
  alpha:{status:"unavailable"|"measured";reason:string;medianExcessPct:number|null};
  integrity:{editedObserved:number|null;deletedObserved:number|null;warningObserved:number|null};
  connections:{status:"unavailable"|"evidence";items:DossierConnection[];reason:string};limitations:string[];
};
export type DossierChannel = {handle:string;label:string;role:"first_observed"|"later_observed"|"mention_only";firstAt:string;firstCallAt:string|null;mentions:number;explicitCalls:number;evidence:DossierPost[];history:DossierHistory|null;conclusion:string[];limitations:string[]};
export type DossierEdge = {from:string;to:string;kind:"forward_observed"|"text_similarity";minutes:number;similarity:number|null;evidence:string[]};
export type DossierNarrative = {label:string;posts:number;channels:number;evidence:string[]};
export type TelegramDossier = {
  version:1;mint:string;status:"evidence"|"empty"|"unavailable";scope:"saved_public_channel_archive";complete:false;asOf:string|null;
  coverage:{posts:number;channels:number;explicitCalls:number;historyTruncated:boolean;postTruncated:boolean;reason:string|null};
  token:{firstMentionAt:string|null;firstCallAt:string|null;firstChannel:string|null;independentEstimate:number|null;coordinationRisk:number|null;narratives:DossierNarrative[];summary:string[];limitations:string[]};
  channels:DossierChannel[];edges:DossierEdge[];posts:DossierPost[];
};
const MINT=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const HANDLE=/^@?([A-Za-z][A-Za-z0-9_]{3,31})$/;
const SENSITIVE=/(?:bot\d{6,}:[\w-]{15,}|(?:api[_ -]?key|session[_ -]?(?:string|token)|secret|password|пароль)\s*[:=]|-----BEGIN |t\.me\/(?:joinchat\/|\+)|[\w.%+-]+@[\w.-]+\.[a-z]{2,}|(?:authorization|bearer)\s*[:=]?\s*[A-Za-z0-9_.-]{16,})/i;
const CONTROL=/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;
const bad=():never=>{throw Error("invalid_response");};
const obj=(v:unknown):Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:bad();
const arr=(v:unknown,max:number):unknown[]=>Array.isArray(v)&&v.length<=max?v:bad();
const bool=(v:unknown):boolean=>typeof v==="boolean"?v:bad();
const n=(v:unknown,min:number,max:number):number=>typeof v==="number"&&Number.isFinite(v)&&v>=min&&v<=max?v:bad();
const count=(v:unknown,max=1000000):number=>Number.isSafeInteger(v)?n(v,0,max):bad();
const nn=(v:unknown,min:number,max:number):number|null=>v==null?null:n(v,min,max);
const cn=(v:unknown,max:number):number|null=>v==null?null:count(v,max);
const rate=(v:unknown):number|null=>nn(v,0,1);
const status=<T extends string>(v:unknown,allowed:readonly T[]):T=>typeof v==="string"&&allowed.includes(v as T)?v as T:bad();
function safeText(v:unknown,max=450):string|null {
  if(typeof v!=="string"||v.length>max||SENSITIVE.test(v))return null;
  const cleaned=v.replace(CONTROL," ").replace(/https?:\/\/\S+/gi,"").replace(/\s+/gu," ").trim();
  return cleaned.length?cleaned:null;
}
function textList(v:unknown,max=18):string[]{return arr(v,max).map(t=>safeText(t)).filter((t):t is string=>t!==null);}
const requireText=(v:unknown,max=120):string=>safeText(v,max)??bad();
function dt(v:unknown):string|null {
  if(v==null)return null;
  if(typeof v!=="string"||v.length>64||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(v))bad();
  const t=Date.parse(v as string);
  if(!Number.isFinite(t)||t<946684800000||t>=4102444800000)bad();
  return new Date(t).toISOString();
}
const requiredDate=(v:unknown)=>dt(v)??bad();
export const canonicalHandle=(v:unknown):string|null=>typeof v==="string"&&HANDLE.test(v)?"@"+v.replace(/^@/,"").toLowerCase():null;
const requiredHandle=(v:unknown)=>canonicalHandle(v)??bad();
const optionalHandle=(v:unknown)=>v==null?null:requiredHandle(v);
const urlHandle=(url:string)=>requiredHandle(new URL(url).pathname.split("/")[1]);
const pubUrl=(v:unknown):string=>publicPostUrl(v)??bad();
const evidenceUrls=(v:unknown,max=12):string[]=>[...new Set(arr(v,max).map(pubUrl))];
function confidence(v:unknown):[number,number]|null{
  if(v==null)return null;
  const a=arr(v,2);if(a.length!==2)bad();
  const low=n(a[0],0,1),high=n(a[1],low,1);
  return [low,high];
}
function post(v:unknown):DossierPost {
  const x=obj(v),url=pubUrl(x.url),handle=requiredHandle(x.handle),at=requiredDate(x.at),editedAt=dt(x.editedAt);
  if(urlHandle(url)!==handle||editedAt&&editedAt<at||x.explicit!=null&&typeof x.explicit!=="boolean")bad();
  return {url,handle,at,explicit:x.explicit==null?null:x.explicit as boolean,excerpt:safeText(x.excerpt,260),editedAt,forwardedFrom:optionalHandle(x.forwardedFrom)};
}
function posts(v:unknown,max:number):DossierPost[]{
  const rows=arr(v,max).map(post),seen=new Set<string>();
  for(const p of rows){const key=p.url.toLowerCase();if(seen.has(key))bad();seen.add(key);}
  return rows.sort((a,b)=>a.at.localeCompare(b.at)||a.url.localeCompare(b.url));
}
function windowRow(v:unknown,unique:number):DossierWindow{
  const x=obj(v),label=status(x.label,DOSSIER_WINDOWS),eligible=count(x.eligible,unique),samples=count(x.samples,eligible);
  const close=nn(x.medianReturnPct,-100,1e9),peak=nn(x.medianPeakPct,-100,1e9),drawdown=nn(x.medianDrawdownPct,-100,0),positive=rate(x.positiveRate),two=rate(x.twoXRate),five=rate(x.fiveXRate),ci=confidence(x.confidence95);
  if((two!==null&&five!==null&&five>two)||(samples===0&&[close,peak,drawdown,positive,two,five,ci].some(i=>i!==null)))bad();
  const measured=samples>=5;
  return {label,eligible,samples,medianReturnPct:measured?close:null,medianPeakPct:measured?peak:null,medianDrawdownPct:measured?drawdown:null,positiveRate:measured?positive:null,twoXRate:measured?two:null,fiveXRate:measured?five:null,confidence95:measured?ci:null};
}
const COHORT_LABELS:Record<DossierCohort["dimension"],readonly string[]>={period:["7d","30d","90d"],weekday:["Пн","Вт","Ср","Чт","Пт","Сб","Вс"],utc_hour:["00–05","06–11","12–17","18–23"],market_cap:["< $50k","$50k–$100k","$100k–$500k","≥ $500k"],narrative:["AI / технология","Политика","Игры","DeFi","Животные / мем","Знаменитости","Инфраструктура"]};
function cohortRow(v:unknown,unique:number):DossierCohort{
  const x=obj(v),dimension=status(x.dimension,["period","weekday","utc_hour","market_cap","narrative"] as const),label=requireText(x.label,80);
  if(!COHORT_LABELS[dimension].includes(label))bad();
  const eligible=count(x.eligible,unique),samples=count(x.samples,eligible),medianReturnPct=nn(x.medianReturnPct,-100,1e9),positiveRate=rate(x.positiveRate),confidence95=confidence(x.confidence95);
  if(samples===0&&[medianReturnPct,positiveRate,confidence95].some(i=>i!==null))bad();
  return {dimension,label,eligible,samples,medianReturnPct:samples>=5?medianReturnPct:null,positiveRate:samples>=5?positiveRate:null,confidence95:samples>=5?confidence95:null};
}
function connection(v:unknown):DossierConnection{
  const x=obj(v),kind=status(x.kind,["forward_observed","x_link_observed"] as const),evidence=evidenceUrls(x.evidence);
  // Only an exact public forwarded channel or a public X account/status link.
  const target=kind==="forward_observed"?requiredHandle(x.target):
    typeof x.target==="string"&&/^https:\/\/(?:x\.com|twitter\.com)\/[A-Za-z0-9_]{1,15}(?:\/status\/[1-9][0-9]{0,23})?$/.test(x.target)?x.target:bad();
  if(!evidence.length)bad();
  return {kind,target,evidence};
}
function history(value:unknown,firstAt:string,mint:string,handle:string):DossierHistory|null{
  if(value==null)return null;
  const x=obj(value),asOf=requiredDate(x.asOf),uniqueMints=count(x.uniqueMints),evaluated=count(x.evaluated,uniqueMints),pending=count(x.pending,uniqueMints);
  if(asOf>firstAt||evaluated+pending>uniqueMints)bad();
  const wins=cn(x.wins,evaluated),rugs=cn(x.rugs,evaluated),winThenRug=cn(x.winThenRug,evaluated),winRate=rate(x.winRate),rugRate=rate(x.rugRate);
  const first=cn(x.first,uniqueMints),top3=cn(x.top3,uniqueMints),originalityKnown=count(x.originalityKnown,uniqueMints),forwarded=cn(x.forwarded,originalityKnown);
  if(first!==null&&top3!==null&&first>top3||winThenRug!==null&&((wins!==null&&winThenRug>wins)||(rugs!==null&&winThenRug>rugs)))bad();
  if(evaluated===0&&[wins,rugs,winThenRug,winRate,rugRate].some(v=>v!==null&&v!==0))bad();
  const windows=arr(x.windows,6).map(v=>windowRow(v,uniqueMints));
  if(new Set(windows.map(w=>w.label)).size!==windows.length)bad();
  const cohorts=arr(x.cohorts,40).map(v=>cohortRow(v,uniqueMints));
  if(new Set(cohorts.map(c=>c.dimension+":"+c.label)).size!==cohorts.length)bad();
  const calls=x.calls===undefined?null:arr(x.calls,20).map(value=>{
    const row=obj(value),at=requiredDate(row.at),url=pubUrl(row.url),historicalMint=row.mint;
    if(typeof historicalMint!=="string"||!MINT.test(historicalMint)||historicalMint===mint||at>=asOf||urlHandle(url)!==handle)bad();
    const outcome=row.outcome==null?null:status(row.outcome,["win","loss","rug","win_then_rug","pending"] as const);
    return {mint:historicalMint as string,at,url,outcome,return24hPct:nn(row.return24hPct,-100,1e9)};
  });
  const callsTruncated=calls===null?null:bool(x.callsTruncated);
  if(calls&&(calls.length>uniqueMints||new Set(calls.map(c=>c.mint)).size!==calls.length||new Set(calls.map(c=>c.url.toLowerCase())).size!==calls.length))bad();
  if(calls&&callsTruncated===false&&calls.length!==uniqueMints)bad();
  const entry=obj(x.entry),alpha=obj(x.alpha),integrity=obj(x.integrity),connections=obj(x.connections);
  const alphaStatus=status(alpha.status,["unavailable","measured"] as const),excess=nn(alpha.medianExcessPct,-1e9,1e9);
  if((alphaStatus==="measured")!==(excess!==null))bad();
  const connectionStatus=status(connections.status,["unavailable","evidence"] as const),items=arr(connections.items,10).map(connection);
  if(connectionStatus==="unavailable"&&items.length)bad();
  return {asOf,uniqueMints,evaluated,pending,wins,rugs,winThenRug,winRate:evaluated>=5?winRate:null,rugRate:evaluated>=5?rugRate:null,
    first,top3,medianLeadMinutes:nn(x.medianLeadMinutes,0,1e8),originalityKnown,forwarded,windows,cohorts,calls:calls?.sort((a,b)=>b.at.localeCompare(a.at))??null,callsTruncated,
    entry:{marketCapMedianUsd:nn(entry.marketCapMedianUsd,0,1e15),liquidityMedianUsd:nn(entry.liquidityMedianUsd,0,1e15),tokenAgeMedianMinutes:nn(entry.tokenAgeMedianMinutes,0,1e8),timeTo2xMedianMinutes:nn(entry.timeTo2xMedianMinutes,0,1e8),timeToDrawdownMedianMinutes:nn(entry.timeToDrawdownMedianMinutes,0,1e8)},
    alpha:{status:alphaStatus,reason:safeText(alpha.reason)??"Недостаточно сопоставимой исторической выборки.",medianExcessPct:excess},
    integrity:{editedObserved:cn(integrity.editedObserved,150),deletedObserved:cn(integrity.deletedObserved,150),warningObserved:cn(integrity.warningObserved,150)},
    connections:{status:connectionStatus,items,reason:safeText(connections.reason)??"Нет подтверждённых публичных связей в доступной выборке."},
    limitations:textList(x.limitations)};
}
export function normalizeTelegramDossier(value:unknown,mint:string):TelegramDossier{
  const x=obj(value);
  if(!MINT.test(mint)||x.version!==1||x.mint!==mint||x.scope!=="saved_public_channel_archive"||x.complete!==false)bad();
  const resultStatus=status(x.status,["evidence","empty","unavailable"] as const),asOf=dt(x.asOf);
  const c=obj(x.coverage),postCount=count(c.posts,100),channelCount=count(c.channels,100),explicitCalls=count(c.explicitCalls,postCount),historyTruncated=bool(c.historyTruncated),postTruncated=bool(c.postTruncated);
  const rawPosts=posts(x.posts,100);
  if(rawPosts.length!==postCount||new Set(rawPosts.map(p=>p.handle)).size!==channelCount||rawPosts.filter(p=>p.explicit===true).length!==explicitCalls)bad();
  if(resultStatus==="evidence"&&(!asOf||postCount===0)||resultStatus!=="evidence"&&postCount!==0)bad();
  if(asOf&&rawPosts.some(p=>p.at>asOf))bad();
  const postUrls=new Set(rawPosts.map(p=>p.url.toLowerCase()));
  const t=obj(x.token),firstMentionAt=dt(t.firstMentionAt),firstCallAt=dt(t.firstCallAt),firstChannel=optionalHandle(t.firstChannel);
  if(firstMentionAt!==null&&!rawPosts.some(p=>p.at===firstMentionAt)||firstCallAt!==null&&!rawPosts.some(p=>p.explicit===true&&p.at===firstCallAt)||firstChannel&&!rawPosts.some(p=>p.handle===firstChannel))bad();
  if(firstCallAt!==null&&firstMentionAt!==null&&firstCallAt<firstMentionAt)bad();
  const narratives=arr(t.narratives,12).map(v=>{
    const row=obj(v),label=requireText(row.label,80),p=count(row.posts,postCount),channels=count(row.channels,channelCount),evidence=evidenceUrls(row.evidence);
    if(!COHORT_LABELS.narrative.includes(label)||!p||!channels||channels>p||!evidence.length||evidence.some(u=>!postUrls.has(u.toLowerCase())))bad();
    return {label,posts:p,channels,evidence};
  });
  const channels=arr(x.channels,12).map(v=>{
    const row=obj(v),handle=requiredHandle(row.handle),label=requiredHandle(row.label),role=status(row.role,["first_observed","later_observed","mention_only"] as const);
    const firstAt=requiredDate(row.firstAt),firstCallAt=dt(row.firstCallAt),mentions=count(row.mentions,postCount),explicitCalls=count(row.explicitCalls,mentions),evidence=posts(row.evidence,12);
    const ownPosts=rawPosts.filter(p=>p.handle===handle);
    if(label!==handle||!mentions||mentions!==ownPosts.length||explicitCalls!==ownPosts.filter(p=>p.explicit===true).length||!evidence.length||
       evidence.some(p=>p.handle!==handle||!postUrls.has(p.url.toLowerCase()))||
       !ownPosts.some(p=>p.at===firstAt)||firstCallAt!==null&&!ownPosts.some(p=>p.at===firstCallAt&&p.explicit===true)||
       firstCallAt!==null&&firstAt>firstCallAt)bad();
    // Never rank mentions as valid explicit calls; keep the observed source order only.
    if((role==="mention_only")!==(firstCallAt===null))bad();
    return {handle,label,role,firstAt,firstCallAt,mentions,explicitCalls,evidence,history:history(row.history,firstCallAt??firstAt,mint,handle),conclusion:textList(row.conclusion),limitations:textList(row.limitations)};
  });
  const rowHandles=new Set(channels.map(c=>c.handle));
  if(rowHandles.size!==channels.length||channels.length>channelCount)bad();
  const edges=arr(x.edges,40).map(v=>{
    const row=obj(v),from=requiredHandle(row.from),to=requiredHandle(row.to),kind=status(row.kind,["forward_observed","text_similarity"] as const);
    const evidence=evidenceUrls(row.evidence),minutes=n(row.minutes,0,1e8),similarity=rate(row.similarity);
    if(from===to||!rawPosts.some(p=>p.handle===from)||!rawPosts.some(p=>p.handle===to)||!evidence.length||
      evidence.some(u=>!postUrls.has(u.toLowerCase()))||kind==="text_similarity"&&similarity===null)bad();
    return {from,to,kind,evidence,minutes,similarity};
  });
  return {version:1,mint,status:resultStatus,scope:"saved_public_channel_archive",complete:false,asOf,
    coverage:{posts:postCount,channels:channelCount,explicitCalls,historyTruncated,postTruncated,reason:safeText(c.reason)},
    token:{firstMentionAt,firstCallAt,firstChannel,independentEstimate:cn(t.independentEstimate,channelCount),coordinationRisk:nn(t.coordinationRisk,0,100),narratives,summary:textList(t.summary),limitations:textList(t.limitations)},
    channels,edges,posts:rawPosts};
}

// Construct a display-only union of exact public links. Each retained item keeps
// source provenance. Legacy archive and live results aren't merged into a total
// coverage percentage, and a public mention is not necessarily a trade call.
export type ObservedPost={url:string;handle:string;at:string|null;explicit:boolean|null;excerpt:string|null;editedAt:string|null;forwardedFrom:string|null;sources:("dossier"|"archive"|"live"|"global_live")[]};
const completed=(s:SourceSlot<unknown>)=>["ready","partial","empty"].includes(s.phase);
export function observedTelegramPosts(mint:string,dossier:SourceSlot<TelegramDossier>,archive:SourceSlot<TelegramArchive>,live:SourceSlot<TgLiveReport>):ObservedPost[]{
  const map=new Map<string,ObservedPost>();
  function add(url:string,at:string|null,source:ObservedPost["sources"][number],explicit:boolean|null=null,excerpt:string|null=null,editedAt:string|null=null,forwardedFrom:string|null=null) {
    const safe=publicPostUrl(url);if(!safe)return;
    const k=safe.toLowerCase(),old=map.get(k);
    if(old){if(!old.sources.includes(source))old.sources.push(source);if(old.at===null&&at!==null)old.at=at;return;}
    map.set(k,{url:safe,handle:urlHandle(safe),at,explicit,excerpt,editedAt,forwardedFrom,sources:[source]});
  }
  const dos=dossier.data;
  if(completed(dossier)&&dos?.mint===mint&&dos.status==="evidence")for(const p of dos.posts)add(p.url,p.at,"dossier",p.explicit,p.excerpt,p.editedAt,p.forwardedFrom);
  const a=archive.data;
  if(completed(archive)&&a?.kind==="records")for(const p of a.posts)add(p.url,p.at,"archive");
  const l=live.data;
  if(completed(live)&&l?.mint===mint&&l.verified_session&&l.full_telegram_coverage===false){
    const checked=new Set(l.sources.filter(s=>s.status==="checked_bounded").map(s=>canonicalHandle(s.channel)));
    for(const r of l.rows){const safe=publicPostUrl(r.source_url);if(safe&&checked.has(urlHandle(safe)))add(safe,r.occurred_at,"live");}
    if(l.global_public?.status==="checked_bounded")for(const r of l.global_public.rows)add(r.source_url,r.occurred_at,"global_live");
  }
  return [...map.values()].sort((a,b)=>(a.at??"9999").localeCompare(b.at??"9999")||a.url.localeCompare(b.url));
}
export type TimelineEvent={at:number;href:string;label:string;source:"telegram"|"x"|"chain"};
const validTime=(v:unknown):v is number=>Number.isSafeInteger(v)&&typeof v==="number"&&v>=946684800000&&v<4102444800000;
const SOL="So11111111111111111111111111111111111111112";
const sig=/^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
function exactSwaps(mint:string,chain:AnalysisData|null){
  if(chain?.mint!==mint||chain.previewCoverage?.status!=="partial")return [];
  const seen=new Set<string>();
  return (chain.previewCoverage.confirmedSwaps??[]).filter(r=>{
    const key=[r.signature,r.trader,r.side,r.quoteMint,r.baseAmountRaw??r.baseAmount,r.quoteAmountRaw??r.quoteAmount].join(":");
    if(seen.has(key)||r.baseMint!==mint||!MINT.test(r.quoteMint)||r.quoteMint===mint||!sig.test(r.signature)||
       !validTime(r.timestamp*1000)||!["sell","buy"].includes(r.side)||!["pump_amm_exact_event_settlement","pump_bonding_curve_settlement"].includes(r.source)||
       (r.quoteMint===SOL?r.status!=="verified_sol_swap":r.status!=="verified_other_quote_swap")||
       !(typeof r.priceInQuote==="number"&&Number.isFinite(r.priceInQuote)&&r.priceInQuote>0))return false;
    seen.add(key);return true;
  }).sort((a,b)=>a.timestamp-b.timestamp||a.signature.localeCompare(b.signature));
}
export const quoteLabel=(mint:string)=>mint===SOL?"SOL":mint.slice(0,5)+"…"+mint.slice(-4);
export function telegramTimeline(mint:string,observed:ObservedPost[],x:SourceSlot<XArchive>,chain:AnalysisData|null):TimelineEvent[]{
  const list:TimelineEvent[]=[];
  for(const p of observed){const at=p.at===null?null:Date.parse(p.at);if(validTime(at))list.push({at,href:p.url,label:(p.explicit===true?"Явный колл":p.editedAt?"Наблюдаемая редакция":"Публичное упоминание")+" · "+p.handle,source:"telegram"});}
  const xData=x.data;
  if(completed(x)&&xData?.mint===mint&&xData.provenance==="local_x_collector_archive"&&xData.complete===false)for(const r of xData.records){
    if(r.matchMethod==="mint_literal"&&r.matchLevel==="exact"&&r.confidence===1&&validTime(r.postedAt)&&/^[1-9][0-9]{0,23}$/.test(r.id)&&r.publicUrl==="https://x.com/i/web/status/"+r.id)
      list.push({at:r.postedAt,href:r.publicUrl,label:"X · точное упоминание адреса",source:"x"});
  }
  for(const r of exactSwaps(mint,chain))list.push({at:r.timestamp*1000,href:"https://solscan.io/tx/"+r.signature,label:(r.side==="buy"?"Покупка":"Продажа")+" · "+quoteLabel(r.quoteMint),source:"chain"});
  const seen=new Set<string>();
  return list.sort((a,b)=>a.at-b.at||a.href.localeCompare(b.href)).filter(v=>{const key=v.href.toLowerCase();if(seen.has(key))return false;seen.add(key);return true;});
}
// A genuine price comparison requires a verified swap just before the call
// and another in the same quote asset near a target instant. These are
// observed samples, not complete OHLC windows or attribution to the caller.
export type ObservedPriceWindow={minutes:5|15|60;quoteMint:string;returnPct:number;baselineAt:number;observedAt:number;baselineHref:string;observedHref:string};
export function observedPriceWindows(mint:string,firstCallAt:string|null,observed:ObservedPost[],chain:AnalysisData|null):ObservedPriceWindow[]{
  if(!firstCallAt||!observed.some(p=>p.at===firstCallAt&&p.explicit===true&&p.sources.includes("dossier")))return [];
  const anchor=Date.parse(firstCallAt);if(!validTime(anchor))return [];
  const swaps=exactSwaps(mint,chain);
  const before=swaps.filter(r=>r.timestamp*1000<=anchor&&r.timestamp*1000>=anchor-300000);
  // Deterministic closest baseline, prefer SOL only in a time tie. No latest
  // market price and no cross-quote conversion.
  before.sort((a,b)=>b.timestamp-a.timestamp||Number(b.quoteMint===SOL)-Number(a.quoteMint===SOL)||a.signature.localeCompare(b.signature));
  const baseline=before[0];if(!baseline)return [];
  const windows:ObservedPriceWindow[]=[];
  for(const minutes of [5,15,60] as const){
    const target=anchor+minutes*60000;
    const after=swaps.find(r=>r.quoteMint===baseline.quoteMint&&r.timestamp*1000>=target&&r.timestamp*1000<=target+60000&&r.signature!==baseline.signature);
    if(!after)continue;
    const returnPct=(after.priceInQuote/baseline.priceInQuote-1)*100;
    if(!Number.isFinite(returnPct)||returnPct< -100||returnPct>1e9)continue;
    windows.push({minutes,quoteMint:baseline.quoteMint,returnPct,baselineAt:baseline.timestamp*1000,observedAt:after.timestamp*1000,baselineHref:"https://solscan.io/tx/"+baseline.signature,observedHref:"https://solscan.io/tx/"+after.signature});
  }
  return windows;
}

