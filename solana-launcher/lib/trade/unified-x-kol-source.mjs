// Bounded, process-local cache for already authorized, read-only exact-mint results.
// No persistence of credentials or data, no stale data masquerading as fresh; no auto retries.
export function makeReadCache({ maxEntries=96, maxPending=6, now=Date.now }={}) {
  const values = new Map(), pending = new Map();
  return async function read(key, load, ttlFor) {
    const t=now(), cached=values.get(key);
    if (cached && cached.until > t) return { value:cached.value, cached:true };
    if (cached) values.delete(key);
    const running=pending.get(key);
    if (running) return { value:await running, cached:true };
    if (pending.size>=maxPending) throw new Error("local_capacity");
    const promise=Promise.resolve().then(load).then(value => {
      const ms=ttlFor(value);
      if (Number.isFinite(ms) && ms>0) {
        if (values.size>=maxEntries) values.delete(values.keys().next().value);
        values.set(key,{value,until:now()+ms});
      }
      return value;
    });
    pending.set(key,promise);
    try { return {value:await promise,cached:false}; }
    finally { if (pending.get(key)===promise) pending.delete(key); }
  };
}
const rec=v=>v && typeof v==="object"&&!Array.isArray(v)?v:null;
const count=v=>Number.isSafeInteger(v)&&v>=0?v:null;
export function localKolUnavailable(reason="source_unavailable") {
  return {source:"kol_trade_events",status:"unavailable",complete:false,live:false,reason,actors:[],windows:{},historicalEventCount:null,fetchedAt:null};
}
export function localKolProjection(body, mint, fetchedAt=Date.now()) {
  if (!rec(body)||body.mint!==mint||body.ownership_claim!==false||!Array.isArray(body.actors)||!rec(body.windows)) throw Error("invalid_core_response");
  const base={source:"kol_trade_events",complete:false,live:false,fetchedAt,historicalEventCount:null};
  if (body.status==="no_recent_local_trade_history"||body.status==="no_local_trade_history") {
    const n=count(body.historical_event_count);
    if (n===null||body.actors.length||Object.keys(body.windows).length||
      (body.status==="no_recent_local_trade_history"&&n===0)||
      (body.status==="no_local_trade_history"&&n!==0)) throw Error("invalid_core_history");
    return {...base,status:n>0?"historical":"empty",historicalEventCount:n,actors:[],windows:{}};
  }
  if (body.status!=="ok"||body.event_source!=="kol_trade_events"||body.actors.length>30) throw Error("invalid_core_source");
  const actors=body.actors.map(x=>{
    if(!rec(x)||typeof x.handle!=="string"||!/^@?[A-Za-z0-9_]{1,15}$/.test(x.handle)||count(x.trades)===null||x.trades<1)throw Error("invalid_actor");
    const activity=typeof x.last_activity_at==="string"&&x.last_activity_at.length<=40&&Number.isFinite(Date.parse(x.last_activity_at))
      ?new Date(x.last_activity_at).toISOString():null;
    return {handle:x.handle.replace(/^@/,""),trades:x.trades,verified:x.verified===true,lastActivityAt:activity};
  });
  const windows={};
  for (const k of ["1h","24h","7d"]) {
    const b=rec(body.windows[k]);if(!b)continue;const cov=rec(b.valuation_coverage);
    windows[k]={buyers:count(b.buyers),sellers:count(b.sellers),buy_event_count:count(cov?.buy_event_count),sell_event_count:count(cov?.sell_event_count)};
  }
  // An incorrectly empty success response is not evidence that no actors traded.
  if (!actors.length||!Object.keys(windows).length) throw Error("invalid_core_evidence");
  return {...base,status:"evidence",actors,windows};
}
export async function boundedJson(response, maxBytes=196608) {
  const length=response.headers.get("content-length");
  if(length!==null&&Number(length)>maxBytes){await response.body?.cancel().catch(()=>{});throw Error("response_too_large");}
  if(!response.body)throw Error("source_body_missing");
  const reader=response.body.getReader(), chunks=[]; let n=0;
  try {
    for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;
      if(n>maxBytes){await reader.cancel();throw Error("response_too_large");}chunks.push(value);}
  } finally {reader.releaseLock();}
  const binary=new Uint8Array(n);let i=0;for(const c of chunks){binary.set(c,i);i+=c.length;}
  return JSON.parse(new TextDecoder().decode(binary));
}

