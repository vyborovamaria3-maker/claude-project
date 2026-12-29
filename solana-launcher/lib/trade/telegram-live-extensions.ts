import {publicPostUrl} from "./telegram-archive-read.ts";
type Row={source_url:string;occurred_at:string};
export type TelegramLiveExtensions={
 ticker?:{status:"checked_bounded"|"partial"|"unavailable"|"bridge_upgrade_required"|"ticker_unavailable";symbol:string|null;metadata_at_ms:number|null;candidates:Row[]};
 global_public?:{status:"disabled"|"unsupported"|"quota_unavailable"|"free_quota_unavailable"|"checked_bounded"|"invalid_response"|"rate_limited"|"transport_unavailable"|"telegram_rejected";quota:{total_daily:number;remaining:number;query_is_free:boolean;wait_till:number|null}|null;rows:Row[];checked:number;checked_at:string|null};
};
const dict=(v:unknown):Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};
const integer=(v:unknown,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=max;
const date=(v:unknown):v is string=>typeof v==="string"&&v.length<=64&&Number.isFinite(Date.parse(v));
const bad=():never=>{throw Error("invalid_response")};
function rows(raw:unknown,max:number,kind:string):Row[]{
 if(!Array.isArray(raw)||raw.length>max)return bad();
 const seen=new Set<string>();
 return raw.map(a=>{const r=dict(a),url=publicPostUrl(r.source_url);
  if(!url||!date(r.occurred_at)||r.evidence_kind!==kind||seen.has(url.toLowerCase()))return bad();
  seen.add(url.toLowerCase());return{source_url:url,occurred_at:r.occurred_at};
 });
}
export function normalizeTelegramLiveExtensions(raw:unknown):TelegramLiveExtensions{
 const v=dict(raw),out:TelegramLiveExtensions={};
 if(v.ticker!==undefined){
  const t=dict(v.ticker),statuses=["checked_bounded","partial","unavailable","bridge_upgrade_required","ticker_unavailable"] as const;
  if(!statuses.includes(t.status as typeof statuses[number]))return bad();
  const symbol=typeof t.symbol==="string"&&/^[A-Z0-9][A-Z0-9_]{1,14}$/.test(t.symbol)?t.symbol:null;
  if(symbol===null&&t.symbol!==null||symbol!==null&&(t.metadata_source!=="dexscreener-exact-solana-base-pair"||!integer(t.metadata_at_ms,4102444800000)))return bad();
  const candidates=rows(t.candidates,20,"ambiguous_verified_ticker");
  if((candidates.length>0&&(!symbol||v.verified_session!==true))||symbol===null&&t.metadata_at_ms!==null)return bad();
  const exactUrls=new Set(Array.isArray(v.rows)?v.rows.map(r=>String(dict(r).source_url).toLowerCase()):[]);
  if(candidates.some(r=>exactUrls.has(r.source_url.toLowerCase())))return bad();
  out.ticker={status:t.status as typeof statuses[number],symbol,metadata_at_ms:symbol?t.metadata_at_ms as number:null,candidates};
 }
 if(v.global_public!==undefined){
  const g=dict(v.global_public),statuses=["disabled","unsupported","quota_unavailable","free_quota_unavailable","checked_bounded","invalid_response","rate_limited","transport_unavailable","telegram_rejected"] as const;
  if(!statuses.includes(g.status as typeof statuses[number])||!integer(g.checked,10))return bad();
  const exact=rows(g.rows,g.checked,"exact_public_text");
  const checkedAt=date(g.checked_at)?g.checked_at:null;
  let quota:NonNullable<TelegramLiveExtensions["global_public"]>["quota"]=null;
  if(g.quota!==null){
   const q=dict(g.quota);if(!integer(q.total_daily,100000)||!integer(q.remaining,q.total_daily)||typeof q.query_is_free!=="boolean"||
      q.wait_till!==null&&!integer(q.wait_till,4102444800))return bad();
   quota={total_daily:q.total_daily,remaining:q.remaining,query_is_free:q.query_is_free,wait_till:q.wait_till as number|null};
  }
  if(g.status==="checked_bounded"?(!quota||!checkedAt||v.verified_session!==true):(g.checked!==0||exact.length!==0))return bad();
  out.global_public={status:g.status as typeof statuses[number],quota,rows:exact,checked:g.checked,checked_at:checkedAt};
 }
 return out;
}

