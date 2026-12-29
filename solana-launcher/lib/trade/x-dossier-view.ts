// Bounded X archive wire contract. No implicit networking, scoring or live inference.
export const X_WINDOWS=["5m","15m","1h","24h","72h"] as const;
function bad():never{throw Error("invalid_response");}
const obj=(x:unknown):Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:bad();
const arr=(x:unknown,max:number):unknown[]=>Array.isArray(x)&&x.length<=max?x:bad();
const one=<T extends string>(x:unknown,allowed:readonly T[]):T=>typeof x==="string"&&allowed.includes(x as T)?x as T:bad();
const number=(x:unknown,min:number,max:number):number=>typeof x==="number"&&Number.isFinite(x)&&x>=min&&x<=max?x:bad();
const count=(x:unknown,max=1000000):number=>Number.isSafeInteger(x)?number(x,0,max):bad();
const nullable=<T>(x:unknown,parse:(x:unknown)=>T):T|null=>x==null?null:parse(x);
const flag=(x:unknown):boolean=>typeof x==="boolean"?x:bad();
const fixedNull=(x:unknown):null=>x===null?null:bad();
const pct=(x:unknown)=>nullable(x,v=>number(v,-100,1e9));
const positive=(x:unknown)=>nullable(x,v=>number(v,0,1e15));
const rate=(x:unknown)=>nullable(x,v=>number(v,0,1));
const stamp=(x:unknown):string=>typeof x==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(x)&&Number.isFinite(Date.parse(x))?x:bad();
const date=(x:unknown)=>nullable(x,stamp);
const mintPattern=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const mintAddress=(x:unknown):string=>typeof x==="string"&&mintPattern.test(x)?x:bad();
const handle=(x:unknown):string=>typeof x==="string"&&/^@?[A-Za-z0-9_]{1,15}$/.test(x)?x.replace(/^@/,"").toLowerCase():bad();
const hash=(x:unknown):string=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x)?x:bad();
const id=(x:unknown):string=>typeof x==="string"&&/^\d{1,24}$/.test(x)?x:bad();
export const xPublicUrl=(x:unknown):string=>typeof x==="string"&&/^https:\/\/x\.com\/i\/web\/status\/\d{1,24}$/.test(x)?x:bad();
const sensitive=/(?:api[_ -]?key|session[_ -]?(?:string|token)|secret|password|пароль)\s*[:=]|(?:authorization|bearer)\s*[:=]?\s*[A-Za-z0-9_.-]{16,}|-----BEGIN |[\w.%+-]+@[\w.-]+\.[a-z]{2,}/i;
function textValue(x:unknown,max=500):string{
 if(typeof x!=="string"||x.length>max||sensitive.test(x))return bad();
 return x.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g," ").replace(/https?:\/\/\S+/gi,"").trim();
}
const excerpt=(x:unknown):string|null=>typeof x==="string"&&!sensitive.test(x)?textValue(x,1200):null;
const texts=(x:unknown)=>arr(x,30).map(v=>textValue(v));
const links=(x:unknown,max=12)=>arr(x,max).map(xPublicUrl);
const mode=(x:unknown)=>one(x,["prospective","retrospective","unknown"] as const);
const quality=(x:unknown)=>one(x,["measured","thin","unknown","pending"] as const);
const label=(x:unknown)=>one(x,X_WINDOWS);
const confidence=(x:unknown):[number,number]|null=>nullable<[number,number]>(x,v=>{const a=arr(v,2);if(a.length!==2)bad();const lo=number(a[0],0,1),hi=number(a[1],0,1);if(lo>hi)bad();return [lo,hi];});
function postWindow(x:unknown){const v=obj(x);const status=quality(v.status),evidenceHash=nullable(v.evidenceHash,hash);
 const result={label:label(v.label),status,grossPct:pct(v.grossPct),netPct:nullable(v.netPct,a=>number(a,-101,1e9)),mfePct:pct(v.mfePct),maePct:pct(v.maePct),entryAt:date(v.entryAt),exitAt:date(v.exitAt),entryUsd:positive(v.entryUsd),exitUsd:positive(v.exitUsd),entryVolumeUsd:positive(v.entryVolumeUsd),exitVolumeUsd:positive(v.exitVolumeUsd),evidenceHash};
 if(status==="measured"&&(!evidenceHash||!result.entryAt||!result.exitAt||Date.parse(result.exitAt)<Date.parse(result.entryAt)||!result.entryUsd||!result.exitUsd||result.grossPct===null||result.netPct===null))bad();
 return status==="measured"?result:{...result,grossPct:null,netPct:null,mfePct:null,maePct:null};}
function post(x:unknown){const v=obj(x),postId=id(v.id),url=xPublicUrl(v.url),at=stamp(v.at),tim=obj(v.timing);
 if(url!=="https://x.com/i/web/status/"+postId)bad();
 const timing={label:one(tim.label,["after_prior_jump","before_later_growth","later_growth_prior_unknown","no_50pct_event","insufficient_history"] as const),preHourPct:pct(tim.preHourPct),preHourPeakPct:pct(tim.preHourPeakPct),preHourQuality:nullable(tim.preHourQuality,a=>one(a,["observed_price","thin_candle"] as const)),prior24hRisePct:pct(tim.prior24hRisePct),prior24hComplete:nullable(tim.prior24hComplete,flag),prior24hQuality:nullable(tim.prior24hQuality,a=>one(a,["observed_price","thin_candle"] as const))};
 const windows=arr(v.windows,5).map(postWindow);if(new Set(windows.map(w=>w.label)).size!==windows.length)bad();
 const evidenceHash=nullable(v.evidenceHash,hash);
 return {id:postId,url,handle:handle(v.handle),at,firstSeenAt:date(v.firstSeenAt),linkedAt:date(v.linkedAt),sourceHash:hash(v.sourceHash),excerpt:excerpt(v.excerpt),mode:mode(v.mode),claims:arr(v.claims,20).map(a=>{const c=obj(a);return {kind:one(c.kind,["claimed_multiple"] as const),multiple:number(c.multiple,0,1e9)};}),editedObserved:fixedNull(v.editedObserved),warningObserved:evidenceHash?nullable(v.warningObserved,flag):null,evidenceHash,timing,windows};}
export type XPost=ReturnType<typeof post>;
function aggregate(v:Record<string,unknown>,total:number){const eligible=count(v.eligible,total),samples=count(v.samples,eligible),days=count(v.days,eligible);
 const qualified=flag(v.qualified)&&samples>=20&&days>=10;
 const ret=nullable(v.medianNetPct,a=>number(a,-101,1e9)),pr=rate(v.positiveNetRate),ci=confidence(v.confidence95);
 return {eligible,samples,days,qualified,medianNetPct:qualified?ret:null,positiveNetRate:qualified?pr:null,confidence95:qualified?ci:null};}
function history(x:unknown,mint:string,firstAt:string){const v=obj(x),asOf=stamp(v.asOf);if(Date.parse(asOf)>Date.parse(firstAt))bad();
 const total=count(v.uniqueMints),publicationDays=count(v.publicationDays,total),prospective=count(v.prospective,total),retrospective=count(v.retrospective,total),unknownMode=count(v.unknownMode,total),measured=count(v.measured,total),pending=count(v.pending,total);
 if(prospective+retrospective+unknownMode!==total||measured+pending>total)bad();
 const windows=arr(v.windows,5).map(x=>{const a=obj(x),common=aggregate(a,total),q=common.qualified,thinSamples=count(a.thinSamples,common.eligible-common.samples);
 return {...common,label:label(a.label),thinSamples,medianGrossPct:q?pct(a.medianGrossPct):null,medianMfePct:q?pct(a.medianMfePct):null,medianMaePct:q?pct(a.medianMaePct):null,twoXRate:q?rate(a.twoXRate):null,fiveXRate:q?rate(a.fiveXRate):null};});
 if(new Set(windows.map(w=>w.label)).size!==windows.length)bad();
 const cohorts=arr(v.cohorts,40).map(x=>{const a=obj(x);return {...aggregate(a,total),dimension:one(a.dimension,["period","weekday","utc_hour","market_cap","narrative"] as const),label:textValue(a.label,100)};});
 const calls=arr(v.calls,20).map(x=>{const a=obj(x),prior=mintAddress(a.mint),at=stamp(a.at),q=quality(a.quality),evidenceHash=nullable(a.evidenceHash,hash);
 if(prior===mint||Date.parse(at)>=Date.parse(asOf))bad();
 return {mint:prior,url:xPublicUrl(a.url),at,sourceHash:hash(a.sourceHash),mode:mode(a.mode),net24hPct:q==="measured"&&evidenceHash?nullable(a.net24hPct,y=>number(y,-101,1e9)):null,quality:q,evidenceHash};});
 if(new Set(calls.map(c=>c.mint)).size!==calls.length||calls.length>total)bad();
 const entry=obj(v.entry),alpha=obj(v.alpha),integrity=obj(v.integrity),connections=obj(v.connections);
 if(arr(connections.items,0).length!==0||alpha.status!=="unavailable")bad();
 return {asOf,uniqueMints:total,publicationDays,prospective,retrospective,unknownMode,measured,pending,first:fixedNull(v.first),top3:fixedNull(v.top3),medianLeadMinutes:fixedNull(v.medianLeadMinutes),windows,cohorts,calls,callsTruncated:flag(v.callsTruncated),entry:{marketCapMedianUsd:fixedNull(entry.marketCapMedianUsd),liquidityMedianUsd:fixedNull(entry.liquidityMedianUsd),tokenAgeMedianMinutes:fixedNull(entry.tokenAgeMedianMinutes)},alpha:{status:"unavailable" as const,reason:textValue(alpha.reason),medianExcessPct:fixedNull(alpha.medianExcessPct)},integrity:{editedObserved:fixedNull(integrity.editedObserved),deletedObserved:fixedNull(integrity.deletedObserved),warningObserved:nullable(integrity.warningObserved,n=>count(n))},connections:{status:one(connections.status,["unavailable","evidence"] as const),items:[] as never[],reason:textValue(connections.reason)},limitations:texts(v.limitations)};}
export type XHistory=ReturnType<typeof history>;
export function normalizeXDossier(raw:unknown,mint:string){
 const v=obj(raw);if(v.version!==1||mintAddress(v.mint)!==mint||v.scope!=="saved_public_x_author_archive"||v.complete!==false||v.live!==false)bad();
 const status=one(v.status,["evidence","empty","unavailable"] as const),asOf=date(v.asOf),cv=obj(v.coverage),tok=obj(v.token);
 const posts=arr(v.posts,100).map(post),byUrl=new Map(posts.map(p=>[p.url,p]));
 if(byUrl.size!==posts.length||posts.some(p=>!asOf||Date.parse(p.at)>Date.parse(asOf)))bad();
 const coverage={posts:count(cv.posts,100),authors:count(cv.authors,100),pricedPosts:count(cv.pricedPosts,100),historyTruncated:flag(cv.historyTruncated),postTruncated:flag(cv.postTruncated),archiveAt:date(cv.archiveAt),stale:flag(cv.stale),reason:textValue(cv.reason)};
 if(coverage.posts!==posts.length||coverage.pricedPosts>posts.length||coverage.authors!==new Set(posts.map(p=>p.handle)).size)bad();
 const firstMentionAt=date(tok.firstMentionAt),firstAuthor=nullable(tok.firstAuthor,handle),earliest=posts.reduce<string|null>((at,p)=>at===null||Date.parse(p.at)<Date.parse(at)?p.at:at,null);
 if((firstMentionAt===null)!==(earliest===null)||firstMentionAt&&earliest&&Date.parse(firstMentionAt)!==Date.parse(earliest)||firstAuthor&&!posts.some(p=>p.handle===firstAuthor&&Date.parse(p.at)===Date.parse(firstMentionAt!)))bad();
 const authors=arr(v.authors,12).map(x=>{const a=obj(x),h=handle(a.handle),firstAt=stamp(a.firstAt),role=one(a.role,["first_observed","later_observed"] as const),mentions=count(a.mentions,100);
 const owned=posts.filter(p=>p.handle===h);if(!owned.length||mentions!==owned.length||Date.parse(firstAt)!==Math.min(...owned.map(p=>Date.parse(p.at))))bad();
 if(earliest && (role==="first_observed")!==(Date.parse(firstAt)===Date.parse(earliest)))bad();
 const evidence=arr(a.evidence,12).map(x=>{const p=post(x),canonical=byUrl.get(p.url);if(!canonical||canonical.handle!==h||canonical.sourceHash!==p.sourceHash||canonical.at!==p.at)bad();return canonical;});
 if(a.label!=="@"+String(a.handle).replace(/^@/,"")&&a.label!=="@"+h)bad();
 return {handle:h,label:"@"+h,role,firstAt,mentions,evidence,history:nullable(a.history,x=>{const value=history(x,mint,firstAt);if(earliest&&Date.parse(value.asOf)!==Date.parse(earliest))bad();return value;}),conclusion:texts(a.conclusion),limitations:texts(a.limitations)};});
 if(new Set(authors.map(a=>a.handle)).size!==authors.length||authors.length>coverage.authors)bad();
 const edges=arr(v.edges,40).map(x=>{const e=obj(x),from=handle(e.from),to=handle(e.to),ev=links(e.evidence,6);if(from===to||!ev.some(url=>byUrl.get(url)?.handle===from)||!ev.some(url=>byUrl.get(url)?.handle===to)||ev.some(url=>!byUrl.has(url)))bad();return {from,to,kind:one(e.kind,["text_similarity"] as const),minutes:number(e.minutes,0,1e8),similarity:number(e.similarity,0,1),evidence:ev};});
 const recurring=arr(v.recurring,20).map(x=>{const r=obj(x),pair=arr(r.authors,2).map(handle);if(pair.length!==2||pair[0]===pair[1])bad();const distinctMints=count(r.distinctMints),utcDays=count(r.utcDays,distinctMints);const support=arr(r.support,6).map(x=>{const a=obj(x),m=mintAddress(a.mint);return {mint:m,gapSeconds:number(a.gapSeconds,0,1e8),similarity:number(a.similarity,0,1),evidence:links(a.evidence,6)};});if(new Set(support.map(s=>s.mint)).size!==support.length||support.length>distinctMints)bad();return {authors:pair as [string,string],distinctMints,utcDays,support};});
 const narratives=arr(tok.narratives,20).map(x=>{const a=obj(x),evidence=links(a.evidence);if(evidence.some(url=>!byUrl.has(url)))bad();return {label:textValue(a.label,100),posts:count(a.posts,posts.length),authors:count(a.authors,coverage.authors),evidence};});
 if((status==="evidence")!==!!posts.length||status!=="evidence"&&(authors.length||edges.length||recurring.length||narratives.length))bad();
 return {version:1 as const,mint,status,scope:"saved_public_x_author_archive" as const,complete:false as const,live:false as const,asOf,coverage,token:{firstMentionAt,firstAuthor,independentEstimate:fixedNull(tok.independentEstimate),coordinationRisk:fixedNull(tok.coordinationRisk),narratives,summary:texts(tok.summary),limitations:texts(tok.limitations)},posts,authors,edges,recurring};}
export type XDossier=ReturnType<typeof normalizeXDossier>;
export type XAuthor=XDossier["authors"][number];
