import type { DevDossier } from "./dev-dossier";
import { finite, validAddress, validSignature } from "./blockchain-profile-model";

const record=(v:unknown): v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const count=(v:unknown):v is number=>finite(v)&&Number.isSafeInteger(v)&&v>=0;
const numberOrNull=(v:unknown)=>v===null||finite(v);
const stamp=(v:unknown)=>v===null||finite(v)&&v>=0&&v<=8_640_000_000_000;
const text=(v:unknown,max=500):v is string=>typeof v==="string"&&v.length<=max;
const optText=(v:unknown,max=500)=>v===null||text(v,max);
const optionalTime=(v:unknown)=>v===undefined||stamp(v);
const optionalText=(v:unknown,max=500)=>v===undefined||optText(v,max);
const optBool=(v:unknown)=>v===null||typeof v==="boolean";
const evidence=(v:unknown)=>["verified","observed","heuristic","unknown"].includes(String(v));
const outcomes=(v:unknown)=>["growth","middle","decline"].includes(String(v));
const array=(v:unknown,max:number,test:(item:unknown)=>boolean)=>Array.isArray(v)&&v.length<=max&&v.every(test);
const stats=(v:unknown)=>record(v)&&count(v.n)&&numberOrNull(v.median)&&numberOrNull(v.p25)&&numberOrNull(v.p75);
const counts=(v:unknown)=>record(v)&&count(v.known)&&count(v.yes)&&v.yes<=v.known;
const group=(v:unknown):boolean=>record(v)&&text(v.key,100)&&count(v.total)&&count(v.mature24h)&&count(v.known24h)&&count(v.up)&&count(v.down)&&
  v.known24h<=v.mature24h&&v.mature24h<=v.total&&v.up+v.down<=v.known24h&&stats(v.returns24h)&&(v.riseInterval95Pct===null||Array.isArray(v.riseInterval95Pct)&&v.riseInterval95Pct.length===2&&v.riseInterval95Pct.every(n=>finite(n)&&n>=0&&n<=100)&&v.riseInterval95Pct[0]<=v.riseInterval95Pct[1])&&numberOrNull(v.baselineMedian24h)&&["insufficient","descriptive","larger-sample"].includes(String(v.strength));
const launch=(v:unknown):boolean=>record(v)&&validAddress(v.mint)&&validAddress(v.creator)&&evidence(v.evidence)&&optText(v.reference)&&
  optText(v.symbol,100)&&stamp(v.createdAtMs)&&stamp(v.observedAtMs)&&optText(v.narrative,100)&&optText(v.narrativeSource,100)&&stamp(v.narrativeAtMs)&&
  ["return1hPct","return24hPct","observedPeakCapUsd","initialLiquidityUsd","firstObservedSellMinutes","priorMarketVolumeUsd"].every(k=>numberOrNull(v[k]))&&
  optBool(v.migrated)&&optBool(v.active24h)&&optBool(v.earlySell)&&optionalText(v.source,140)&&["baselineAtMs","outcome1hAtMs","outcome24hAtMs"].every(k=>optionalTime(v[k]));
const event=(v:unknown):boolean=>record(v)&&["create","sell","migration","narrative","price1h","price24h","funding"].includes(String(v.kind))&&v.atMs!==null&&stamp(v.atMs)&&
  text(v.source,140)&&optText(v.reference);
const behavior=(v:unknown):boolean=>record(v)&&outcomes(v.key)&&count(v.total)&&["earlySell","migrated","active24h","recurringBuyer"].every(k=>counts(v[k]))&&
  stats(v.firstSellMinutes)&&stats(v.initialLiquidityUsd);
export function parseDevDossier(raw: unknown, mint:string): DevDossier | null {
  if(!record(raw)||raw.version!==1||raw.mint!==mint||!["ready","partial","unavailable"].includes(String(raw.status))||raw.asOfMs===null||!stamp(raw.asOfMs))return null;
  const c=raw.creator, v=raw.coverage;
  if(!record(c)||!(c.address===null||validAddress(c.address))||!evidence(c.evidence)||!optText(c.reference)||!optionalText(c.source,140)||!optionalTime(c.createdAtMs)||!optionalTime(c.observedAtMs)||!optionalTime(raw.cutoffMs)||
    !record(v)||!["candidates","verified","unverified","timed","mature1h","known1h","mature24h","known24h","labeled"].every(k=>count(v[k]))||
    (v.market!=="available"&&v.market!=="unavailable")||(v.narratives!=="available"&&v.narratives!=="unavailable")||typeof v.capped!=="boolean"||!stamp(v.latestObservationMs))return null;
  if(!array(raw.launches,5000,launch)||!array(raw.narratives,100,group)||
    !array(raw.timeBins,28,b=>record(b)&&group(b)&&count(b.weekdayUtc)&&b.weekdayUtc<7&&count(b.hourFromUtc)&&[0,6,12,18].includes(b.hourFromUtc))||
    !group(raw.baseline)||!array(raw.behavior,3,behavior)||!stats(raw.cadenceHours)||!count(raw.recurringCoveredLaunches)||
    !array(raw.recurringBuyers,200,b=>record(b)&&validAddress(b.wallet)&&count(b.launches))||
    !array(raw.funding,500,f=>record(f)&&validAddress(f.from)&&validAddress(f.to)&&validAddress(f.mint)&&validSignature(f.signature)&&
      f.atMs!==null&&stamp(f.atMs)&&finite(f.amountSol)&&f.amountSol>=0)||
    !array(raw.cases,20,x=>record(x)&&validAddress(x.mint)&&outcomes(x.outcome)&&array(x.events,100,event))||
    !array(raw.limits,100,x=>text(x,1000)))return null;
  return raw as unknown as DevDossier;
}
export async function readDevDossier(mint:string,signal:AbortSignal,fetcher:typeof fetch=fetch):Promise<DevDossier>{
  if(!validAddress(mint))throw new Error("invalid_mint");
  const response=await fetcher("/api/trade/dev-history?"+new URLSearchParams({mint,view:"dossier"}),{method:"GET",signal,credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}});
  if(!response.ok)throw new Error(response.status===401||response.status===403?"auth_required":"archive_unavailable");
  if(!response.body)throw new Error("invalid_response");
  const limit=2*1024*1024, header=Number(response.headers.get("content-length")||0);
  if(header>limit)throw new Error("invalid_response");
  const reader=response.body.getReader(),decoder=new TextDecoder();let size=0,body="";
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit){await reader.cancel();throw new Error("invalid_response");}body+=decoder.decode(value,{stream:true});}body+=decoder.decode();}
  finally{reader.releaseLock();}
  const parsed=parseDevDossier(JSON.parse(body),mint);if(!parsed)throw new Error("invalid_response");return parsed;
}

/** Explicitly scope this KPI to outcome cohorts; unknown cases never count as inactive. */
export function activeCoverageLabel(groups:DevDossier["behavior"]):{value:string;note:string}{
  const eligible=groups.reduce((n,g)=>n+g.total,0);
  const known=groups.reduce((n,g)=>n+g.active24h.known,0);
  const yes=groups.reduce((n,g)=>n+g.active24h.yes,0);
  return {value:known>0?yes+" / "+eligible:"—",
    note:eligible===0?"Нет сопоставимых запусков · не медиана жизни":
      "Известны "+known+" из "+eligible+"; неизвестны "+Math.max(0,eligible-known)+" · когорты с известным исходом +24 ч; не медиана жизни"};
}
