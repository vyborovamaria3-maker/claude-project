import { NextResponse } from "next/server";
import { boundedJson, explicitOrigin, isHandoffCode, json, localOrigin } from "./local-handoff-http";

const MAIN_ORIGIN="https://localhost:28443";
const SESSION_COOKIE="potapoff_access_token";
export type RuntimeEnv=Record<string,string|undefined>;
type Fetcher=typeof fetch;

export function receiverConfig(env:RuntimeEnv=process.env) {
  if(env.POTAPOFF_LOCAL_SITE_TEST_HANDOFF!=="1" ||
      env.POTAPOFF_LOCAL_SITE_TEST_HANDOFF_ORIGIN!==MAIN_ORIGIN)return null;
  const key=env.POTAPOFF_LOCAL_SITE_TEST_HANDOFF_KEY || "";
  const backend=explicitOrigin(env.POTAPOFF_LOCAL_SITE_TEST_HANDOFF_BACKEND_URL);
  const other=[env.SECRET_KEY,env.SUBSCRIPTION_INTERNAL_KEY,env.SUBSCRIPTION_ADMIN_KEY,env.BACKEND_API_KEY,
      env.POTAPOFF_LOCAL_TELEGRAM_TEST_HANDOFF_KEY];
  if(!backend||key.length<32||key.length>512||key!==key.trim()||other.includes(key))return null;
  return {backend,key};
}
const headers=(key:string)=>({"Content-Type":"application/json","Origin":MAIN_ORIGIN,
  "Sec-Fetch-Site":"same-origin","X-Potapoff-Test-Handoff-Key":key});
function tokenExpiry(token:string):number|null{
  const parts=token.split(".");
  if(parts.length!==3||!parts.every(p=>/^[A-Za-z0-9_-]+$/.test(p)))return null;
  try {
    const payload:unknown=JSON.parse(Buffer.from(parts[1],"base64url").toString("utf8"));
    if(!payload||typeof payload!=="object")return null;
    const exp=(payload as {exp?:unknown}).exp;
    return typeof exp==="number"&&Number.isSafeInteger(exp)&&exp>0?exp:null;
  }catch{return null;}
}
export async function capability(env:RuntimeEnv=process.env,upstream:Fetcher=fetch) {
  const cfg=receiverConfig(env);
  if(!cfg)return json({enabled:false});
  try {
    const r=await upstream(cfg.backend+"/api/v1/auth/local-test-handoff/capability",{
      method:"GET",headers:headers(cfg.key),cache:"no-store",redirect:"error",signal:AbortSignal.timeout(4500)});
    if(!r.ok)return json({enabled:false});
    const v=await boundedJson(r,512);
    return json({enabled:v.enabled===true});
  }catch{return json({enabled:false});}
}
export async function redeem(req:Request,env:RuntimeEnv=process.env,upstream:Fetcher=fetch) {
  const cfg=receiverConfig(env);
  if(!cfg)return json({error:"Not found"},404);
  if(req.method!=="POST"||!localOrigin(req,MAIN_ORIGIN))return json({error:"Same-origin website required"},403);
  let code:string;
  try {
    const body=await boundedJson(req,512);
    if(Object.keys(body).length!==1||!isHandoffCode(body.code))throw new Error("Invalid code");
    code=body.code;
  }catch{return json({error:"Invalid handoff"},422);}
  try {
    const r=await upstream(cfg.backend+"/api/v1/auth/local-test-handoff/redeem",{
      method:"POST",headers:headers(cfg.key),body:JSON.stringify({code}),cache:"no-store",
      redirect:"error",signal:AbortSignal.timeout(12_000)});
    if(!r.ok)return json({error:"Handoff unavailable; use normal sign in"},r.status===429?429:401);
    const v=await boundedJson(r,16*1024);
    if(typeof v.access_token!=="string"||v.access_token.length>8192||v.token_type!=="bearer"||
        typeof v.expires_in!=="number"||!Number.isSafeInteger(v.expires_in)||v.expires_in<=0)throw new Error("Token invalid");
    // Parse the trusted private backend's absolute JWT expiry only to constrain
    // storage. The normal backend verifies actual signatures on every request.
    const expiry=tokenExpiry(v.access_token),now=Math.floor(Date.now()/1000);
    if(expiry===null||expiry<=now)throw new Error("Expired token");
    const maxAge=Math.min(v.expires_in,expiry-now,86400);
    if(maxAge<=0)throw new Error("Expired session");
    const response=NextResponse.json({authenticated:true},{headers:{
      "Cache-Control":"private, no-store, max-age=0","Referrer-Policy":"no-referrer",
    }});
    response.cookies.set(SESSION_COOKIE,v.access_token,{path:"/",secure:true,httpOnly:true,sameSite:"strict",
      expires:new Date(Math.min(expiry,now+maxAge)*1000)});
    return response;
  }catch{
    return json({error:"Handoff unavailable; use normal sign in"},503);
  }
}

