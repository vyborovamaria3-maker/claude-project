import {issueTgReceipt} from "@/lib/trade/tg-observed-receipt.mjs";
import { NextRequest, NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { backendBaseCandidates, forwardedSubscriberHeaders, passthroughJson } from "@/lib/trade/backend-social-proxy";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function deny(code:number,error:string){return NextResponse.json({error},{status:code});}
export async function POST(request:NextRequest) {
 const host=request.headers.get("host"), origin=request.headers.get("origin");
 try {
  // Cross-site requests must never drive Telegram reads using a victim's cookie.
  if(!host || !origin || new URL(origin).host!==host || request.headers.get("sec-fetch-site")==="cross-site")return deny(403,"same_origin_required");
 } catch {return deny(403,"same_origin_required");}
 const mint=request.nextUrl.searchParams.get("mint")||"";
 try {if(new PublicKey(mint).toBase58()!==mint)return deny(400,"invalid_mint");}catch{return deny(400,"invalid_mint");}
 const headers=forwardedSubscriberHeaders(request);
 if(!headers.Authorization&&!headers.Cookie)return deny(401,"unauthorized");
 const base=backendBaseCandidates()[0];if(!base)return deny(503,"public_bridge_unavailable");
 try {
  // Never replay an explicit read across fallback backends after a timeout.
  const res=await fetch(`${base}/api/v1/social/telegram/public-query/${encodeURIComponent(mint)}`,{method:"POST",headers,cache:"no-store",redirect:"error",signal:AbortSignal.timeout(43000)});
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
