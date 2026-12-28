import type {NextRequest} from "next/server";
import { boundedJson, explicitOrigin, json } from "./local-handoff-http";
type Env=Record<string,string|undefined>;
export async function sessionDisplay(req:Pick<NextRequest,"cookies">,env:Env=process.env,upstream:typeof fetch=fetch){
  const token=req.cookies.get("potapoff_access_token")?.value;
  if(!token||!/^[-_A-Za-z0-9.]{1,8192}$/.test(token))return json({display:null},401);
  const backend=explicitOrigin(env.BACKEND_URL);
  if(!backend)return json({display:null},503);
  try{
    // Cookie is forwarded only as server-only Authorization to the exact
    // configured backend. Never forward a browser-provided Authorization.
    const r=await upstream(backend+"/api/v1/users/session-display",{
      headers:{Authorization:"Bearer "+token},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(3000)});
    if(!r.ok)return json({display:null},r.status===401||r.status===403?401:503);
    const v=await boundedJson(r,2048);
    if(Object.keys(v).length!==1||typeof v.display!=="string"||!v.display.trim()||v.display.length>160)
      return json({display:null});
    return json({display:v.display});
  }catch{return json({display:null},503);}
}

