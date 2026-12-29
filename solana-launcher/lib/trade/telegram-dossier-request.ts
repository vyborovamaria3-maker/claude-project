/** Strict local Telegram dossier boundary. No provider, redirects or cross-origin reads. */
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const headers = {
  "Cache-Control":"private, no-store, max-age=0",
  "X-Content-Type-Options":"nosniff",
  "Vary":"Cookie, Authorization, Origin",
};
const MAX_BYTES = 512 * 1024;
type Dict = Record<string, unknown>;
type Services = { authorize():Promise<Response|null>; allow():boolean; read(mint:string):Promise<Response> };
const dict = (value:unknown):Dict|null => value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Dict:null;
const exactMint = (s:unknown):s is string => {
  if(typeof s!=="string"||s.length<32||s.length>44)return false;
  let n=0n;
  for(const char of s){const digit=ALPHABET.indexOf(char);if(digit<0)return false;n=n*58n+BigInt(digit);}
  let bytes=0;while(n>0n){bytes++;n>>=8n;}
  for(const c of s){if(c!=="1")break;bytes++;}
  return bytes===32;
};
const fail=(status:number,error:string)=>Response.json({error},{status,headers});
const arr=(v:unknown,cap:number):unknown[]=>{
  if(!Array.isArray(v)||v.length>cap)throw Error("bad_wire");
  return v;
};
const row=(v:unknown):Dict=>{const r=dict(v);if(!r)throw Error("bad_wire");return r;};
const str=(v:unknown,max=700):string=>{
  if(typeof v!=="string"||Array.from(v).length>max||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v))throw Error("bad_wire");
  return v;
};
const n=(v:unknown):number=>{if(typeof v!=="number"||!Number.isFinite(v))throw Error("bad_wire");return v;};
const count=(v:unknown):number=>{const x=n(v);if(!Number.isSafeInteger(x)||x<0)throw Error("bad_wire");return x;};
const bool=(v:unknown):boolean=>{if(typeof v!=="boolean")throw Error("bad_wire");return v;};
const nullable=<T>(fn:(v:unknown)=>T,v:unknown):T|null=>v===null?null:fn(v);
const choice=<T extends string>(v:unknown,options:readonly T[]):T=>{
  if(typeof v!=="string"||!(options as readonly string[]).includes(v))throw Error("bad_wire");return v as T;
};
const publicHandle=(v:unknown):string=>{
  const h=str(v,32);if(!/^[a-z][a-z0-9_]{3,31}$/.test(h)||["joinchat","addlist","proxy","socks","share","login","iv","addstickers"].includes(h))throw Error("bad_wire");return h;
};
const url=(v:unknown):string=>{
  const u=str(v,180),m=/^https:\/\/t\.me\/([a-z][a-z0-9_]{3,31})\/([1-9][0-9]{0,15})$/.exec(u);
  if(!m)throw Error("bad_wire");publicHandle(m[1]!);return u;
};
const time=(v:unknown):string=>{const t=str(v,64);if(!/^\d{4}-\d{2}-\d{2}T/.test(t)||!Number.isFinite(Date.parse(t)))throw Error("bad_wire");return t;};
const prose=(v:unknown)=>arr(v,20).map(x=>str(x));
const links=(v:unknown,max=12)=>arr(v,max).map(url);
const ratio=(v:unknown):number=>{const x=n(v);if(x<0||x>1)throw Error("bad_wire");return x;};
function post(v:unknown){
  const r=row(v),handle=publicHandle(r.handle),link=url(r.url);
  if(!link.startsWith("https://t.me/"+handle+"/"))throw Error("bad_wire");
  return {url:link,handle,at:time(r.at),explicit:nullable(bool,r.explicit),excerpt:nullable(x=>str(x,126),r.excerpt),
    editedAt:nullable(time,r.editedAt),forwardedFrom:nullable(publicHandle,r.forwardedFrom)};
}
function stats(v:unknown){
  const r=row(v),ci=r.confidence95===null?null:arr(r.confidence95,2).map(ratio);
  const samples=count(r.samples),eligible=count(r.eligible),medianReturnPct=nullable(n,r.medianReturnPct),positiveRate=nullable(ratio,r.positiveRate);
  if(samples>eligible||ci&&(ci.length!==2||ci[0]!>ci[1]!)||samples<5&&(medianReturnPct!==null||positiveRate!==null||ci!==null))throw Error("bad_wire");
  return {samples,eligible,medianReturnPct,positiveRate,confidence95:ci};
}
function history(v:unknown){
  const r=row(v),entry=row(r.entry),alpha=row(r.alpha),integrity=row(r.integrity),conn=row(r.connections);
  const uniqueMints=count(r.uniqueMints),evaluated=count(r.evaluated),pending=count(r.pending);
  if(evaluated+pending!==uniqueMints||uniqueMints>150)throw Error("bad_wire");
  const windows=arr(r.windows,6).map(value=>{const w=row(value),s=stats(w);
    const medianPeakPct=nullable(n,w.medianPeakPct),medianDrawdownPct=nullable(n,w.medianDrawdownPct),twoXRate=nullable(ratio,w.twoXRate),fiveXRate=nullable(ratio,w.fiveXRate);
    if(s.eligible>uniqueMints||s.samples<5&&[medianPeakPct,medianDrawdownPct,twoXRate,fiveXRate].some(x=>x!==null))throw Error("bad_wire");
    return {label:choice(w.label,["5m","15m","1h","4h","24h","72h"]),...s,medianPeakPct,medianDrawdownPct,twoXRate,fiveXRate};});
  const cohorts=arr(r.cohorts,40).map(value=>{const c=row(value),s=stats(c);if(s.eligible>uniqueMints)throw Error("bad_wire");
    return{dimension:choice(c.dimension,["period","weekday","utc_hour","market_cap","narrative"]),label:str(c.label,80),...s};});
  const wins=nullable(count,r.wins),rugs=nullable(count,r.rugs),winThenRug=nullable(count,r.winThenRug),first=nullable(count,r.first),top3=nullable(count,r.top3);
  const winRate=nullable(ratio,r.winRate),rugRate=nullable(ratio,r.rugRate);
  if([wins,rugs,winThenRug].some(x=>x!==null&&x>evaluated)||[first,top3].some(x=>x!==null&&x>uniqueMints)||evaluated<5&&(winRate!==null||rugRate!==null))throw Error("bad_wire");
  const originalityKnown=count(r.originalityKnown),forwarded=nullable(count,r.forwarded);
  if(originalityKnown>uniqueMints||forwarded!==null&&forwarded>originalityKnown)throw Error("bad_wire");
  return {asOf:time(r.asOf),uniqueMints,evaluated,pending,wins,rugs,winThenRug,winRate,rugRate,first,top3,
    medianLeadMinutes:nullable(n,r.medianLeadMinutes),originalityKnown,forwarded,windows,cohorts,
    entry:{marketCapMedianUsd:nullable(n,entry.marketCapMedianUsd),liquidityMedianUsd:nullable(n,entry.liquidityMedianUsd),
      tokenAgeMedianMinutes:nullable(n,entry.tokenAgeMedianMinutes),timeTo2xMedianMinutes:nullable(n,entry.timeTo2xMedianMinutes),timeToDrawdownMedianMinutes:nullable(n,entry.timeToDrawdownMedianMinutes)},
    alpha:{status:choice(alpha.status,["unavailable","measured"]),reason:str(alpha.reason),medianExcessPct:nullable(n,alpha.medianExcessPct)},
    integrity:{editedObserved:nullable(count,integrity.editedObserved),deletedObserved:nullable(count,integrity.deletedObserved),warningObserved:nullable(count,integrity.warningObserved)},
    calls:arr(r.calls,20).map(value=>{const c=row(value);if(!exactMint(c.mint))throw Error("bad_wire");return{mint:c.mint,at:time(c.at),url:url(c.url),outcome:nullable(x=>choice(x,["win","loss","rug","win_then_rug","pending"]),c.outcome),return24hPct:nullable(n,c.return24hPct)};}),
    callsTruncated:bool(r.callsTruncated),
    connections:{status:choice(conn.status,["unavailable","evidence"]),reason:str(conn.reason),items:arr(conn.items,10).map(value=>{
      const c=row(value), kind=choice(c.kind,["forward_observed","x_link_observed"]);const target=kind==="forward_observed"?publicHandle(c.target):str(c.target,100);
      if(kind==="x_link_observed"&&!/^https:\/\/x\.com\/[a-z0-9_]{1,15}(?:\/status\/[1-9][0-9]{0,23})?$/.test(target))throw Error("bad_wire");
      return {kind,target,evidence:links(c.evidence,3)};})},
    limitations:prose(r.limitations)};
}
function project(v:unknown,mint:string){
  const r=row(v),cov=row(r.coverage),tok=row(r.token);
  if(r.version!==1||r.mint!==mint||r.scope!=="saved_public_channel_archive"||r.complete!==false)throw Error("bad_wire");
  const status=choice(r.status,["evidence","empty","unavailable"]),posts=arr(r.posts,100).map(post);
  const channels=arr(r.channels,12).map(value=>{
    const c=row(value),handle=publicHandle(c.handle);
    if(c.label!=="@"+handle)throw Error("bad_wire");
    const mentions=count(c.mentions),explicitCalls=count(c.explicitCalls),owned=posts.filter(p=>p.handle===handle);
    if(mentions!==owned.length||explicitCalls!==owned.filter(p=>p.explicit===true).length)throw Error("bad_wire");
    return {handle,label:"@"+handle,role:choice(c.role,["first_observed","later_observed","mention_only"]),firstAt:time(c.firstAt),firstCallAt:nullable(time,c.firstCallAt),mentions,explicitCalls,
      evidence:arr(c.evidence,12).map(post),history:nullable(history,c.history),conclusion:prose(c.conclusion),limitations:prose(c.limitations)};});
  const observedChannels=new Set(posts.map(p=>p.handle));
  if(count(cov.posts)!==posts.length||count(cov.channels)!==observedChannels.size||count(cov.explicitCalls)!==posts.filter(p=>p.explicit===true).length||
     (status==="evidence")!==Boolean(posts.length))throw Error("bad_wire");
  return {version:1,mint,status,scope:"saved_public_channel_archive",complete:false,asOf:nullable(time,r.asOf),
    coverage:{posts:posts.length,channels:observedChannels.size,explicitCalls:count(cov.explicitCalls),
      historyTruncated:bool(cov.historyTruncated),postTruncated:bool(cov.postTruncated),reason:nullable(str,cov.reason)},
    token:{firstMentionAt:nullable(time,tok.firstMentionAt),firstCallAt:nullable(time,tok.firstCallAt),firstChannel:nullable(publicHandle,tok.firstChannel),
      independentEstimate:nullable(count,tok.independentEstimate),coordinationRisk:nullable(n,tok.coordinationRisk),
      narratives:arr(tok.narratives,7).map(value=>{const x=row(value);return{label:str(x.label,80),posts:count(x.posts),channels:count(x.channels),evidence:links(x.evidence,5)};}),
      summary:prose(tok.summary),limitations:prose(tok.limitations)},
    channels,edges:arr(r.edges,40).map(value=>{const e=row(value),from=publicHandle(e.from),to=publicHandle(e.to);
      if(from===to||!observedChannels.has(from)||!observedChannels.has(to))throw Error("bad_wire");
      return {from,to,kind:choice(e.kind,["forward_observed","text_similarity"]),minutes:n(e.minutes),similarity:nullable(ratio,e.similarity),evidence:links(e.evidence,2)};}),
    posts};
}
async function boundedJson(response:Response):Promise<unknown>{
  if(!/^application\/json(?:;|$)/i.test(response.headers.get("content-type")||"")||!response.body)throw Error("bad_wire");
  const advertised=Number(response.headers.get("content-length")||0);
  if(Number.isFinite(advertised)&&advertised>MAX_BYTES){await response.body.cancel();throw Error("bad_wire");}
  const reader=response.body.getReader(), decoder=new TextDecoder();let size=0,text="";
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;
    if(size>MAX_BYTES){await reader.cancel();throw Error("bad_wire");}text+=decoder.decode(value,{stream:true});}
    text+=decoder.decode();return JSON.parse(text);
  }finally{reader.releaseLock();}
}
export async function telegramDossierRequest(request:Request,svc:Services):Promise<Response>{
  const u=new URL(request.url),origin=request.headers.get("origin"),site=request.headers.get("sec-fetch-site");
  if((origin&&origin!==u.origin)||(site&&site!=="same-origin"&&site!=="none"))return fail(403,"cross_origin_denied");
  if(request.method!=="GET"||u.searchParams.getAll("mint").length!==1||[...u.searchParams.keys()].some(k=>k!=="mint"))return fail(400,"invalid_dossier_request");
  const mint=u.searchParams.get("mint");if(!exactMint(mint))return fail(400,"invalid_mint");
  try{
    const denied=await svc.authorize();
    if(denied)return fail(denied.status===401?401:denied.status===403?403:503,denied.status===401?"Unauthorized":denied.status===403?"Active subscription required":"Authentication service unavailable");
    if(!svc.allow())return fail(429,"rate_limited");
    const upstream=await svc.read(mint);
    if(upstream.status!==200)return fail(upstream.status===401?401:upstream.status===403?403:upstream.status===429?429:503,"local_dossier_unavailable");
    return Response.json(project(await boundedJson(upstream),mint),{headers});
  }catch{return fail(503,"local_dossier_unavailable");}
}

