import {issueTgReceipt} from "@/lib/trade/tg-observed-receipt.mjs";
import { checkRateLimit, getClientIp } from "@/lib/rateLimit";
import { requireProdAuth } from "@/lib/routeAuth";
import { verifiedTelegramTickerProof } from "@/lib/trade/telegram-ticker-proof";
import { NextRequest, NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { getBackendBaseUrl } from "@/lib/authProxy";
import { passthroughJson } from "@/lib/trade/backend-social-proxy";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function deny(code:number,error:string){return NextResponse.json({error},{status:code});}
export async function POST(request:NextRequest) {
 const host=request.headers.get("host"), origin=request.headers.get("origin");
 try {
  // Cross-site requests must never drive Telegram reads using a victim's cookie.
  if(!host || !origin || new URL(origin).host!==host || request.headers.get("sec-fetch-site")!=="same-origin")return deny(403,"same_origin_required");
 } catch {return deny(403,"same_origin_required");}
 const mint=request.nextUrl.searchParams.get("mint")||"";
 try {if(new PublicKey(mint).toBase58()!==mint)return deny(400,"invalid_mint");}catch{return deny(400,"invalid_mint");}
 if(request.nextUrl.searchParams.getAll("mint").length!==1||[...request.nextUrl.searchParams.keys()].some(k=>k!=="mint"))return deny(400,"invalid_query");
 const denied=await requireProdAuth(request,true);if(denied)return denied;
 if(!checkRateLimit("telegram-public:"+getClientIp(request),6,60).success)return deny(429,"rate_limited");
 const authorization=request.headers.get("authorization"),session=request.cookies.get("potapoff_access_token")?.value;
 const auth=authorization?.startsWith("Bearer ")?authorization:session?`Bearer ${session}`:null;
 if(!auth)return deny(401,"unauthorized");
 const headers:Record<string,string>={Accept:"application/json",Authorization:auth};
 const proof=await verifiedTelegramTickerProof(mint,request.signal);
 if(request.signal.aborted)return deny(499,"cancelled");
 if(proof)headers["X-Potapoff-TG-Ticker-Proof"]=proof;
 const base=getBackendBaseUrl();if(!base)return deny(503,"public_bridge_unavailable");
 try {
  // Never replay an explicit read across fallback backends after a timeout.
  const res=await fetch(`${base}/api/v1/social/telegram/public-query/${encodeURIComponent(mint)}`,{method:"POST",headers,cache:"no-store",redirect:"error",signal:AbortSignal.any([request.signal,AbortSignal.timeout(40000)])});
  const reply=await passthroughJson(res);
  if(reply.ok && (reply.headers.get("content-type")||"").includes("json")) {
   try {
    const raw=await reply.clone().text();
    if(raw.length<=64000) {
     const subject=request.headers.get("authorization")||request.cookies.get("potapoff_access_token")?.value||"";
     const key=process.env.TG_PUBLIC_RECEIPT_KEY||process.env.INTERNAL_API_KEY||process.env.BACKEND_API_KEY||"";
     const proof=issueTgReceipt(key,subject,mint,JSON.parse(raw));
     if(proof)reply.headers.set("X-Potapoff-TG-Observation",proof);
    }
   } catch { /* Optional receipt unavailable; the public check itself is still usable. */ }
  }
  return reply;
 } catch {return deny(503,"public_bridge_unavailable");}
}

