import type {KolResponse} from "@/components/trade/KolIntelligencePanel";
import {normalizeTelegramLiveExtensions,type TelegramLiveExtensions} from "./telegram-live-extensions";
import {normalizeTelegramArchive,publicPostUrl,type TelegramArchive} from "./telegram-archive-read";
import {normalizeXLive,type XLiveReport} from "./x-live-view";
import {normalizeXDossier,type XDossier} from "./x-dossier-view";
import {normalizeTelegramDossier,type TelegramDossier} from "./telegram-dossier-view";
import {rememberTgGraphReceipt,forgetTgGraphReceipt} from "./tg-observed-opt-in.mjs";
import {setXArchiveOptIn} from "./x-archive-opt-in.mjs";
import type {SourceContext,SourceLoaders,SourceResult,SourceReason} from "./unified-source-coordinator";

export type XRecordRow = {
  id:string;publicUrl:string;handle:string|null;postedAt:number|null;firstSeenAt:number|null;linkedAt:number|null;
  views:number|null;likes:number|null;reposts:number|null;replies:number|null;matchMethod:string|null;matchLevel:string|null;confidence:number|null;
};
export type XArchive = {version:1;mint:string;provenance:"local_x_collector_archive";live:false;complete:false;riskClassificationAvailable:false;
  sampleCount:number;uniqueHandlesInSample:number;truncated:boolean;newestObservedAt:number|null;records:XRecordRow[];archiveStatus?:"evidence"|"empty";cached?:boolean;liveStatus?:"not_verified"};
export type TgLiveSource={channel:string;status:string;checked:number;matching:number};
export type TgLiveReport=TelegramLiveExtensions & {status:string;mint:string;checked_at:string;verified_session:boolean;from_cache:boolean;full_telegram_coverage:false;archive_saved:false;
  sources:TgLiveSource[];rows:{source_url:string;occurred_at:string}[]};

export type LocalKolWindow = {buyers:number|null;sellers:number|null;buy_event_count:number|null;sell_event_count:number|null};
export type LocalKol = {status:"evidence"|"empty"|"historical"|"unavailable";source:"kol_trade_events";complete:false;
 actors:{handle:string;trades:number;verified:boolean;lastActivityAt:string|null}[];
 historicalEventCount:number|null;fetchedAt:number|null;windows:Record<"1h"|"24h"|"7d",LocalKolWindow>};
export type UnifiedKolResponse = KolResponse & {localKol?:LocalKol;gmgnStatus?:"not_configured"|"cache_miss"|"unavailable"|"partial"|"cached"|"sample";liveCoverage?:false};
export type UnifiedValues = {
  telegramArchive:TelegramArchive;
  telegramDossier:TelegramDossier;
  telegramLive:TgLiveReport;
  twitter:XArchive;
  twitterDossier:XDossier;
  twitterLive:XLiveReport;
  kol:UnifiedKolResponse;
};
const obj=(v:unknown):Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};
const count=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const num=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)?v:null;
const str=(v:unknown,max=128)=>typeof v==="string"&&v.length<=max?v:null;
function invalid():never{throw Error("invalid_response");}

async function parseBounded(response:Response,maxBytes=512*1024):Promise<unknown>{
  const advertised=Number(response.headers.get("content-length")||0);
  if(Number.isFinite(advertised)&&advertised>maxBytes)invalid();
  if(!response.body)invalid();
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let size=0,text="";
  try{
    while(true){
      const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;if(size>maxBytes){await reader.cancel();invalid();}
      text+=decoder.decode(value,{stream:true});
    }
    text+=decoder.decode();
    return JSON.parse(text);
  }finally{reader.releaseLock();}
}
function failure<T>(status:number,raw:unknown,response:Response):SourceResult<T> {
  const reason:SourceReason=status===401||status===403?"auth_required":status===429?"busy":"unavailable";
  if(reason==="busy"){
    const wait=obj(raw).retry_after_seconds;
    const h=Number(response.headers.get("Retry-After"));
    const seconds=count(wait)&&wait>0?wait:Number.isFinite(h)&&h>0?h:60;
    return {phase:"busy",data:null,reason,retryAfterMs:Math.round(Math.min(seconds,300)*1000)};
  }
  return {phase:"unavailable",data:null,reason};
}
async function request<T>(ctx:SourceContext,url:string,method:"GET"|"POST",parse:(raw:unknown,response:Response)=>SourceResult<T>,
                          get:typeof fetch):Promise<SourceResult<T>>{
  try {
    const response=await get(url,{method,signal:ctx.signal,credentials:"same-origin",cache:"no-store",
      headers:{Accept:"application/json","x-analysis-request-id":ctx.requestId}});
    // HTTP auth/availability status is authoritative even for an unexpected body.
    if(!response.ok){
      let raw:unknown=null;try{raw=await parseBounded(response,8192);}catch{/* status still applies */}
      return failure(response.status,raw,response);
    }
    const raw=await parseBounded(response);
    if(ctx.signal.aborted)throw Error("cancelled");
    return parse(raw,response);
  } catch(e) {
    if(ctx.signal.aborted)throw e;
    return {phase:"unavailable",data:null,reason:e instanceof Error&&e.message==="invalid_response"?"invalid_response":"unavailable"};
  }
}

export function normalizeXArchive(raw:unknown,mint:string):XArchive{
  const v=obj(raw);
  if(v.version!==1||v.mint!==mint||v.provenance!=="local_x_collector_archive"||v.live!==false||v.complete!==false||
    v.riskClassificationAvailable!==false||!Array.isArray(v.records)||v.records.length>20||
    v.sampleCount!==v.records.length||!count(v.uniqueHandlesInSample)||v.uniqueHandlesInSample>v.records.length||
    typeof v.truncated!=="boolean")invalid();
  const records=v.records.map(item=>{
    const row=obj(item),id=row.id;
    if(typeof id!=="string"||!/^[0-9]{1,24}$/.test(id)||row.publicUrl!=="https://x.com/i/web/status/"+id)invalid();
    return {id,publicUrl:"https://x.com/i/web/status/"+id,handle:str(row.handle,64),postedAt:num(row.postedAt),
      firstSeenAt:num(row.firstSeenAt),linkedAt:num(row.linkedAt),views:num(row.views),likes:num(row.likes),reposts:num(row.reposts),replies:num(row.replies),
      matchMethod:str(row.matchMethod,64),matchLevel:str(row.matchLevel,64),confidence:num(row.confidence)};
  });
  return {version:1,mint,provenance:"local_x_collector_archive",live:false,complete:false,riskClassificationAvailable:false,
    sampleCount:records.length,uniqueHandlesInSample:v.uniqueHandlesInSample,truncated:v.truncated,newestObservedAt:num(v.newestObservedAt),records,archiveStatus:v.archiveStatus==="evidence"||v.archiveStatus==="empty"?v.archiveStatus:undefined,cached:typeof v.cached==="boolean"?v.cached:undefined,liveStatus:v.liveStatus==="not_verified"?v.liveStatus:undefined};
}
export function normalizeTgReport(raw:unknown,mint:string):TgLiveReport{
  const v=obj(raw),checkedAt=str(v.checked_at,64),status=str(v.status,64);
  if(v.mint!==mint||v.full_telegram_coverage!==false||v.archive_saved!==false||
    typeof v.verified_session!=="boolean"||typeof v.from_cache!=="boolean"||!checkedAt||!Number.isFinite(Date.parse(checkedAt))||!status||
    !Array.isArray(v.sources)||v.sources.length>4||!Array.isArray(v.rows)||v.rows.length>20)invalid();
  const sources=v.sources.map(item=>{
    const s=obj(item),channel=s.channel,sourceStatus=str(s.status,64);
    if(typeof channel!=="string"||!/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(channel)||!sourceStatus||
      !count(s.checked)||s.checked>5||!count(s.matching)||s.matching>s.checked)invalid();
    return {channel,status:sourceStatus,checked:s.checked,matching:s.matching};
  });
  const rows=v.rows.map(item=>{
    const r=obj(item),url=publicPostUrl(r.source_url),at=str(r.occurred_at,64);
    if(!url||!at||!Number.isFinite(Date.parse(at)))invalid();
    return {source_url:url,occurred_at:at};
  });
  return {...normalizeTelegramLiveExtensions(v),status,mint,checked_at:checkedAt,verified_session:v.verified_session,from_cache:v.from_cache,full_telegram_coverage:false,archive_saved:false,sources,rows};
}
function normalizeLocalKol(value:unknown):LocalKol|undefined{
 if(value===undefined)return undefined;
 const v=obj(value);
 if(v.source!=="kol_trade_events"||v.complete!==false||!["evidence","empty","historical","unavailable"].includes(String(v.status))||
    !Array.isArray(v.actors)||v.actors.length>30)invalid();
 const actors=v.actors.map(value=>{
  const a=obj(value),handle=str(a.handle,64);
  if(!handle||!count(a.trades)||typeof a.verified!=="boolean")invalid();
  const stamp=str(a.lastActivityAt,64);
  return {handle,trades:a.trades,verified:a.verified,lastActivityAt:stamp&&Number.isFinite(Date.parse(stamp))?stamp:null};
 });
 const c=(n:unknown)=>count(n)?n:null;
 const w=obj(v.windows),window=(key:string):LocalKolWindow=>{const x=obj(w[key]);return {buyers:c(x.buyers),sellers:c(x.sellers),buy_event_count:c(x.buy_event_count),sell_event_count:c(x.sell_event_count)};};
 return {status:v.status as LocalKol["status"],source:"kol_trade_events",complete:false,actors,
    historicalEventCount:c(v.historicalEventCount),fetchedAt:num(v.fetchedAt),windows:{"1h":window("1h"),"24h":window("24h"),"7d":window("7d")}};
}
function normalizeKol(raw:unknown,mint:string):UnifiedKolResponse{
  const v=obj(raw);
  if(v.mint!==mint||typeof v.available!=="boolean"||typeof v.configured!=="boolean"||!Array.isArray(v.kolTrades)||
    !Array.isArray(v.smartMoneyTrades)||!Array.isArray(v.liveSignals)||v.kolTrades.length>500||
    v.smartMoneyTrades.length>500||v.liveSignals.length>500)invalid();
  // Existing KOL renderer expects stable primitive identities and numeric or null
  // amounts. Never turn malformed / missing data into a zero-valued trade.
  const trades=(rows:unknown[])=>rows.map(item=>{
    const row=obj(item),source=str(row.source,64),maker=str(row.maker,128),side=str(row.side,32),tokenAddress=str(row.tokenAddress,64);
    if(!source||!maker||!side||tokenAddress!==mint)invalid();
    return {source,maker,side,tokenAddress,symbol:str(row.symbol,40),amountUsd:num(row.amountUsd),tokenAmount:num(row.tokenAmount),
      priceUsd:num(row.priceUsd),buyCostUsd:num(row.buyCostUsd),priceNow:num(row.priceNow),priceChange:num(row.priceChange),
      timestamp:num(row.timestamp),positionAction:str(row.positionAction),launchpad:str(row.launchpad),twitterUsername:str(row.twitterUsername,64),
      twitterName:str(row.twitterName),avatar:null,tags:Array.isArray(row.tags)?row.tags.filter((t):t is string=>typeof t==="string"&&t.length<=60).slice(0,30):null,
      transactionHash:str(row.transactionHash,128)};
  });
  // Only current UI uses a count for live Signals; copy bounded safe fields.
  const signals=v.liveSignals.map(item=>{const row=obj(item);return {tokenAddress:str(row.tokenAddress,64),timestamp:num(row.timestamp),signalType:str(row.signalType,64)};});
  const gmgnStatus=["not_configured","cache_miss","unavailable","partial","cached","sample"].includes(String(v.gmgnStatus))?v.gmgnStatus as UnifiedKolResponse["gmgnStatus"]:undefined;
  return {mint,available:v.available,configured:v.configured,localKol:normalizeLocalKol(v.localKol),gmgnStatus,liveCoverage:v.liveCoverage===false?false:undefined,kolTrades:trades(v.kolTrades),smartMoneyTrades:trades(v.smartMoneyTrades),
    liveSignals:signals,errors:Array.isArray(v.errors)?v.errors.slice(0,20).map(()=> "source_unavailable"):undefined,stale:v.stale===true,
    cacheTtlMs:count(v.cacheTtlMs)?v.cacheTtlMs:undefined,fetchedAt:count(v.fetchedAt)?v.fetchedAt:undefined};
}

// Fetcher injection is only for local fixtures. Main user click starts exactly
// these bounded local endpoints. Live X is feature-gated and initiated only by this click; no AI.
export function makeUnifiedLoaders(get:typeof fetch=fetch):SourceLoaders<UnifiedValues>{
  return {
    telegramArchive:ctx=>request(ctx,"/api/trade/social-token?"+new URLSearchParams({mint:ctx.mint,platform:"telegram",limit:"100"}),"GET",(raw)=>{
      let data:TelegramArchive;try{data=normalizeTelegramArchive(raw,ctx.mint);}catch{invalid();}
      return {phase:data.kind==="disconnected"?"unavailable":data.kind==="empty"?"empty":"partial",data,reason:data.kind==="disconnected"?"unavailable":undefined};
    },get),
    telegramDossier:ctx=>request(ctx,"/api/trade/telegram-dossier?mint="+encodeURIComponent(ctx.mint),"GET",raw=>{
      const data=normalizeTelegramDossier(raw,ctx.mint);
      return {phase:data.status==="evidence"?"partial":data.status==="empty"?"empty":"unavailable",data,reason:data.status==="unavailable"?"unavailable":undefined};
    },get),
    telegramLive:ctx=>{
      forgetTgGraphReceipt(ctx.mint);
      return request(ctx,"/api/trade/telegram-public-query?mint="+encodeURIComponent(ctx.mint),"POST",(raw,response)=>{
        const data=normalizeTgReport(raw,ctx.mint);
        if(!ctx.signal.aborted)rememberTgGraphReceipt(ctx.mint,response.headers.get("X-Potapoff-TG-Observation"));
        const checked=data.verified_session&&(data.sources.some(s=>s.status==="checked_bounded")||data.global_public?.status==="checked_bounded");
        const evidence=data.rows.length+(data.global_public?.rows.length??0)+(data.ticker?.candidates.length??0);
        return {phase:!checked?"unavailable":evidence===0?"empty":"partial",data,reason:checked?undefined:"unavailable"};
      },get);
    },
    twitter:ctx=>{
      setXArchiveOptIn(ctx.mint,false);
      return request(ctx,"/api/trade/x-archive-evidence?mint="+encodeURIComponent(ctx.mint),"GET",raw=>{
        const data=normalizeXArchive(raw,ctx.mint);return {phase:data.records.length?"partial":"empty",data};
      },get);
    },
    twitterLive:ctx=>request(ctx,"/api/trade/x-live?mint="+encodeURIComponent(ctx.mint),"POST",raw=>{
      const data=normalizeXLive(raw,ctx.mint);
      const phase=data.status==="evidence"?"partial":data.status==="empty"?"empty":"unavailable";
      return {phase,data,reason:phase==="unavailable"?"unavailable":undefined};
    },get),
    twitterDossier:ctx=>request(ctx,"/api/trade/x-dossier?mint="+encodeURIComponent(ctx.mint),"GET",raw=>{
      const data=normalizeXDossier(raw,ctx.mint);
      return {phase:data.status==="evidence"?"partial":data.status==="empty"?"empty":"unavailable",data,reason:data.status==="unavailable"?"unavailable":undefined};
    },get),
    kol:ctx=>request(ctx,"/api/trade/kols?mint="+encodeURIComponent(ctx.mint),"GET",raw=>{
      const data=normalizeKol(raw,ctx.mint);
      const hasData=!!(data.kolTrades.length||data.smartMoneyTrades.length||data.liveSignals.length);
      const local=data.localKol;
      const localUsable=!!local&&local.status!=="unavailable";
      const gmgnUsable=data.available&&data.configured;
      const phase=!gmgnUsable&&!localUsable?"unavailable":
        (localUsable||data.stale||data.errors?.length)?"partial":hasData?"ready":"empty";
      return {phase,data,reason:phase==="unavailable"?"unavailable":undefined};
    },get),
  };
}

