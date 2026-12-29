import { NextRequest, NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { requireProdAuth } from "@/lib/routeAuth";
import { getBackendBaseUrl } from "@/lib/authProxy";
import { checkRateLimit, getClientIp } from "@/lib/rateLimit";
import { verifiedXPublicTickerProof } from "@/lib/trade/telegram-ticker-proof";
import { normalizeXLive } from "@/lib/trade/x-live-view";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const deny=(status:number,error:string)=>NextResponse.json({error},{status,headers:{"Cache-Control":"private, no-store"}});
export async function POST(req:NextRequest){
 // Feature flag is disabled until private host reader and explicit Caddy route are verified.
 if(process.env.X_PUBLIC_SEARCH_ENABLED!=="1")return deny(503,"public_x_not_configured");
 const origin=req.headers.get("origin"),host=req.headers.get("host");
 try{if(!host||!origin||new URL(origin).host!==host||req.headers.get("sec-fetch-site")!=="same-origin")return deny(403,"same_origin_required");}
 catch{return deny(403,"same_origin_required");}
 const params=req.nextUrl.searchParams,mint=params.get("mint")||"";
 try{if([...params.keys()].length!==1||new PublicKey(mint).toBase58()!==mint)return deny(400,"invalid_mint");}catch{return deny(400,"invalid_mint");}
 const length=req.headers.get("content-length");
 if((length!==null&&length!=="0")||req.headers.has("transfer-encoding"))return deny(400,"body_not_allowed");
 const authorized=await requireProdAuth(req,true);if(authorized)return authorized;
 // Next may supply an empty ReadableStream even for a bodyless POST.
 // Reject actual bytes, rather than incorrectly rejecting the stream object.
 if(req.body){const reader=req.body.getReader();try{
  const first=await reader.read();if(!first.done){await reader.cancel();return deny(400,"body_not_allowed");}
 }finally{reader.releaseLock();}}
 if(!checkRateLimit("x-live:"+getClientIp(req),1,60).success)return deny(429,"collector_cooldown");
 try{
  const base=new URL(getBackendBaseUrl());
  if(!["http:","https:"].includes(base.protocol)||base.username||base.password||base.search||base.hash)throw Error("invalid_backend_base");
  const header=req.headers.get("authorization"),session=req.cookies.get("potapoff_access_token")?.value;
  const auth=header?.startsWith("Bearer ")?header:session?`Bearer ${session}`:null;
  if(!auth)return deny(401,"unauthorized");
  const url=base.href.replace(/\/$/,"")+"/api/v1/social/x/public-query/"+encodeURIComponent(mint);
  const proof=await verifiedXPublicTickerProof(mint,req.signal);
  if(req.signal.aborted)return deny(499,"cancelled");
  const r=await fetch(url,{method:"POST",headers:{Accept:"application/json",Authorization:auth,...(proof?{"X-Potapoff-X-Ticker-Proof":proof}:{})},cache:"no-store",redirect:"error",signal:AbortSignal.any([req.signal,AbortSignal.timeout(42000)])});
  if(!r.ok)return deny([400,401,403,429,503].includes(r.status)?r.status:503,r.status===429?"collector_cooldown":"public_x_unavailable");
  if(!/^application\/json(?:;|$)/i.test(r.headers.get("content-type")||""))throw Error("bad_wire");
  const advertised=Number(r.headers.get("content-length")||0);
  if(advertised>16384||!r.body)throw Error("oversize");
  const reader=r.body.getReader(),dec=new TextDecoder();let n=0,s="";
  try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>16384){await reader.cancel();throw Error("oversize");}s+=dec.decode(value,{stream:true});}s+=dec.decode();}
  finally{reader.releaseLock();}
  return NextResponse.json(normalizeXLive(JSON.parse(s),mint),{headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
 }catch{return deny(503,"public_x_unavailable");}
}
