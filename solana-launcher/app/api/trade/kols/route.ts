import "server-only";
import {createHash} from "node:crypto";
import {PublicKey} from "@solana/web3.js";
import {NextRequest, NextResponse} from "next/server";
import {requireProdAuth} from "@/lib/routeAuth";
import {getBackendBaseUrl} from "@/lib/authProxy";
import {checkRateLimit,getClientIp} from "@/lib/rateLimit";
import {getSnapshot,peekGmgnSnapshot,runtimeGmgnApiKey} from "@/lib/trade/gmgn-ai-source";
import {boundedJson,localKolProjection,localKolUnavailable,makeReadCache} from "@/lib/trade/unified-x-kol-source.mjs";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=25;
const headers={"Cache-Control":"private, no-store"};
const localRead=makeReadCache({maxEntries:96,maxPending:6});
class AuthError extends Error {constructor(readonly status:number){super("authorization");} }
function bearer(req:NextRequest) {
  const h=req.headers.get("authorization");
  if(h?.startsWith("Bearer "))return h;
  const token=req.cookies.get("potapoff_access_token")?.value;
  return token?`Bearer ${token}`:null;
}

async function fetchCore(req:NextRequest,mint:string) {
  const auth=bearer(req);
  // Keep the private KOL endpoint protected in development too.
  if(!auth)throw new AuthError(401);
  const scope=createHash("sha256").update(auth).digest("base64url");
  try {
    return await localRead(scope+":"+mint,async()=>{
      const endpoint=new URL("/api/v1/kols/token/"+encodeURIComponent(mint),getBackendBaseUrl());
      if(endpoint.protocol!=="http:"&&endpoint.protocol!=="https:")throw Error("bad_core_url");
      const res=await fetch(endpoint,{headers:{Accept:"application/json",Authorization:auth},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(3500)});
      if(!res.ok){
        await res.body?.cancel().catch(()=>{});
        if(res.status===401||res.status===403)throw new AuthError(res.status);
        throw Error(res.status===429?"source_rate_limited":"source_unavailable");
      }
      return localKolProjection(await boundedJson(res),mint);
    },result=>result.status==="evidence"?45000:10000);
  } catch(e) {
    if(e instanceof AuthError)throw e;
    const err=e instanceof Error?e:null;
    return {value:localKolUnavailable(err?.message==="local_capacity"?"local_capacity":err?.message==="source_rate_limited"?"source_rate_limited":err?.name==="TimeoutError"?"source_timeout":"source_unavailable"),cached:false};
  }
}
async function gmgn() {
  const configured=Boolean(runtimeGmgnApiKey());
  const current=peekGmgnSnapshot();
  if(!configured)return {configured,status:"not_configured",snapshot:null};
  // This route used to spawn three provider processes just from opening a tab.
  // Never do that in the unified path unless a local operator has explicitly opted in
  // to included GMGN reads. An installed API key by itself is not a spending approval.
  const allowed=process.env.POTAPOFF_GMGN_INCLUDED_READS==="1";
  if(!allowed)return {configured,status:current?(current.errors.length?"partial":"cached"):"cache_miss",snapshot:current};
  try {
    const s=await getSnapshot();
    return {configured,status:s.errors.length===3?"unavailable":s.errors.length?"partial":"sample",snapshot:s};
  }catch{return {configured,status:"unavailable",snapshot:null};}
}
export async function GET(req:NextRequest) {
  const denied=await requireProdAuth(req);if(denied)return denied;
  const mint=req.nextUrl.searchParams.get("mint")?.trim()||"";
  try{if(new PublicKey(mint).toBase58()!==mint)throw Error();}catch{return NextResponse.json({error:"invalid_mint"},{status:400,headers});}
  if(!bearer(req))return NextResponse.json({error:"unauthorized"},{status:401,headers});
  const rate=checkRateLimit("kol-evidence:"+getClientIp(req),12,60);
  if(!rate.success)return NextResponse.json({error:"rate_limited"},{status:429,headers:{...headers,"Retry-After":String(rate.retryAfter??60)}});
  try {
    const [core,remote]=await Promise.all([fetchCore(req,mint),gmgn()]);
    const {snapshot:s}=remote;
    const kolTrades=(s?.kol??[]).filter(r=>r.tokenAddress===mint),smartMoneyTrades=(s?.smart??[]).filter(r=>r.tokenAddress===mint),liveSignals=(s?.live??[]).filter(r=>r.tokenAddress===mint);
    const gmgnAvailable=Boolean(s&&(s.errors.length===0||kolTrades.length||smartMoneyTrades.length||liveSignals.length));
    return NextResponse.json({mint,available:gmgnAvailable,configured:remote.configured,gmgnStatus:remote.status,liveCoverage:false,localKol:{...core.value,cached:core.cached},kolTrades,smartMoneyTrades,liveSignals,
      fetchedAt:s?.fetchedAt??null,gmgnFeedFetchedAt:s?.feedFetchedAt??null,stale:s?.stale??false,errors:s?.errors??[],cacheTtlMs:90000,complete:false,
      ...(remote.status==="not_configured"?{error:"gmgn_not_configured"}:remote.status==="cache_miss"?{error:"gmgn_no_included_snapshot"}:{})
    },{headers});
  }catch(e){if(e instanceof AuthError)return NextResponse.json({error:e.status===401?"unauthorized":"subscription_required"},{status:e.status,headers});return NextResponse.json({error:"kol_source_unavailable"},{status:503,headers});}
}
