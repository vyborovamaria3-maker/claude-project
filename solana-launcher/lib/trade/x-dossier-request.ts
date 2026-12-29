/** Strict local X dossier boundary. No provider, redirects or cross-origin reads. */
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const headers = {
  "Cache-Control":"private, no-store, max-age=0",
  "X-Content-Type-Options":"nosniff",
  "Vary":"Cookie, Authorization, Origin",
};
const MAX_BYTES = 1024 * 1024;
type Services = { authorize():Promise<Response|null>; allow():boolean; read(mint:string):Promise<Response>; normalize(value:unknown,mint:string):unknown };
const exactMint = (s:unknown):s is string => {
  if(typeof s!=="string"||s.length<32||s.length>44)return false;
  let n=0n;
  for(const char of s){const digit=ALPHABET.indexOf(char);if(digit<0)return false;n=n*58n+BigInt(digit);}
  let bytes=0;while(n>0n){bytes++;n>>=8n;}
  for(const c of s){if(c!=="1")break;bytes++;}
  return bytes===32;
};
const fail=(status:number,error:string)=>Response.json({error},{status,headers});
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
export async function xDossierRequest(request:Request,svc:Services):Promise<Response>{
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
    return Response.json(svc.normalize(await boundedJson(upstream),mint),{headers});
  }catch{return fail(503,"local_dossier_unavailable");}
}


