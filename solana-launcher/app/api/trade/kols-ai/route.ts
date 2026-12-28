import { NextRequest, NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { requireProdAuth } from "@/lib/routeAuth";
import { getCachedGmgnAiInput } from "@/lib/trade/gmgn-ai-source";
import { aiManualReceipt, manualAiOnce, manualAiErrorStatus } from "@/lib/trade/manual-ai-receipts";
import { buildKolAiPayload } from "@/lib/trade/kols-ai-payload.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 110;
const AI_BASE=(process.env.MEMECOIN_INTELLIGENCE_URL||"http://host.docker.internal:3001").replace(/\/$/,"");
const API_KEY=process.env.MEMECOIN_INTELLIGENCE_API_KEY||process.env.INTERNAL_API_KEY||"";
const noCache={"Cache-Control":"private, no-store"};
function bad(error:string,status=400){return NextResponse.json({available:false,error},{status,headers:noCache});}
function validMint(value:unknown):value is string{try{return typeof value==="string" && new PublicKey(value).toBase58()===value;}catch{return false;}}
type Assessment={currentSituation?:string;interpretation?:string;entryImpact?:string;supportingFeatureKeys?:string[];confidence?:number};
type ModelResult={provider?:unknown;model?:unknown;result?:{summary?:unknown;overallConfidence?:unknown;reasoningSummary?:unknown;sourceAssessments?:{chain?:Assessment}}};
function safeText(value:unknown,max=2000){return typeof value==="string"&&value.trim()?value.trim().slice(0,max):null;}
function confidence(value:unknown){return typeof value==="number"&&Number.isFinite(value)&&value>=0&&value<=1?Math.min(value,0.55):null;}

export async function POST(request:NextRequest){
 const denied=await requireProdAuth(request);if(denied)return denied;
 const receipt=aiManualReceipt(request,"kols-ai");if(!receipt)return bad("explicit_ai_request_required");
 if(Number(request.headers.get("content-length"))>1024)return bad("request_too_large",413);
 let body:unknown;
 try{const bytes=await request.text();if(Buffer.byteLength(bytes)>1024)return bad("request_too_large",413);body=JSON.parse(bytes);}catch{return bad("invalid JSON");}
 if(!body || typeof body!=="object"||Array.isArray(body))return bad("invalid request");
 const proposed=body as {mint?:unknown;fetchedAt?:unknown};
 if(!validMint(proposed.mint)||typeof proposed.fetchedAt!=="number"||!Number.isSafeInteger(proposed.fetchedAt)||Object.keys(proposed).some(k=>k!=="mint"&&k!=="fetchedAt"))return bad("invalid mint/snapshot");
 const {mint,fetchedAt}=proposed;
 try{
  const reply=await manualAiOnce(receipt,{mint,fetchedAt},async()=>{
   // Never run GMGN from this POST. The selected token must have an authoritative recent GET observation in this process.
   const cached=getCachedGmgnAiInput(mint,fetchedAt);if(!cached)return bad("Нет актуального снимка GMGN для этого токена. Сначала обновите GMGN.",409);
   const payload=buildKolAiPayload(mint,cached);if(!payload)return NextResponse.json({available:false,insufficient:true,summary:"Нет пригодных наблюдений GMGN с сигнатурами; связь кошельков и активность неизвестны."},{headers:noCache});
   const wire=JSON.stringify(payload);if(Buffer.byteLength(wire)>48_000)return bad("AI snapshot exceeds safe limit",413);
   const response=await fetch(`${AI_BASE}/api/telegram-ai/analyze`,{method:"POST",headers:{"content-type":"application/json",...(API_KEY?{"x-api-key":API_KEY,authorization:`Bearer ${API_KEY}`}:{})},body:wire,cache:"no-store",signal:AbortSignal.timeout(80_000)});
   const envelope=await response.json().catch(()=>({})) as ModelResult;
   if(!response.ok)return bad("Провайдер AI не вернул проверенный ответ. Наблюдения GMGN не потеряны.",502);
   const modelResult=envelope.result;
   const summary=safeText(modelResult?.summary,6000);const chain=modelResult?.sourceAssessments?.chain;
   if(!summary||!chain||!safeText(chain.currentSituation)||!safeText(chain.interpretation)||!safeText(chain.entryImpact))return bad("AI provider returned an incomplete report",502);
   // Content is still AI interpretation; never treat it as provider-verified identities. Ignore social/market assessments not grounded in this input.
   const validKeys=new Set(payload.context.intelligenceSnapshot.features.filter(f=>!f.missing).map(f=>f.key));
   const assessment={currentSituation:safeText(chain.currentSituation),interpretation:safeText(chain.interpretation),entryImpact:safeText(chain.entryImpact),supportingFeatureKeys:Array.isArray(chain.supportingFeatureKeys)?chain.supportingFeatureKeys.filter(k=>typeof k==="string"&&validKeys.has(k)).slice(0,20):[],confidence:confidence(chain.confidence)};
   return NextResponse.json({available:true,provider:safeText(envelope.provider,128),model:safeText(envelope.model,128),summary,confidence:confidence(modelResult?.overallConfidence),assessment,reasoningSummary:Array.isArray(modelResult?.reasoningSummary)?modelResult.reasoningSummary.map(s=>safeText(s)).filter(Boolean).slice(0,6):[],coverage:"partial",source:"gmgn-observed-only"},{headers:noCache});
  });return reply.clone();
 }catch(error){return bad("AI request unavailable",manualAiErrorStatus(error));}
}
