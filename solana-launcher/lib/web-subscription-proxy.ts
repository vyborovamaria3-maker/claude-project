/** Same-origin narrow BFF for ordinary browser subscriptions. Never forward arbitrary URLs,
 * bearer headers, unrelated cookies or error bodies from an arbitrary upstream.
 */
const PATH = "/api/v1/web-subscriptions";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const result = (o: unknown, status: number) => Response.json(o,{status,headers:{"Cache-Control":"no-store",Vary:"Cookie"}});
export async function forwardWebSubscription(request: Request, parts: readonly string[], send:typeof fetch=fetch):Promise<Response>{
  if(process.env.POTAPOFF_WEB_SUBSCRIPTION_ENABLED!=="1")return result({detail:"Not found"},404);
  const external=process.env.POTAPOFF_WEB_SUBSCRIPTION_ORIGIN||"";
  let base: URL;
  try {
    const source=new URL(external);
    if(source.origin!==external||source.protocol!=="https:"||source.username||source.password)throw Error();
    base=new URL(process.env.POTAPOFF_WEB_SUBSCRIPTION_BACKEND_URL||"");
    if(!["https:","http:"].includes(base.protocol)||base.username||base.password||base.pathname!=="/"||base.hash||base.search)throw Error();
  } catch{return result({detail:"Checkout is not configured"},503)}
  const method=request.method.toUpperCase(), verb=parts.join("/");
  const isGET=method==="GET"&&((parts.length===1&&verb==="settings")||(parts.length===2&&parts[0]==="orders"&&UUID.test(parts[1])));
  const isPOST=method==="POST"&&((parts.length===1&&["orders","renewal-login"].includes(verb))||
    (parts.length===3&&parts[0]==="orders"&&UUID.test(parts[1])&&parts[2]==="verify"));
  if(!isGET&&!isPOST)return result({detail:"Not found"},404);
  const site=request.headers.get("sec-fetch-site");
  if(site==="cross-site" || (isPOST && (request.headers.get("origin")!==external||site!=="same-origin"||
    (request.headers.get("content-type")||"").split(";")[0].toLowerCase()!=="application/json")))return result({detail:"Same-origin requests only"},403);
  let body: string|undefined;
  if(isPOST){
    // Refuse oversized or streaming JSON before buffering untrusted body.
    if(Number(request.headers.get("content-length")||"0")>2048)return result({detail:"Request too large"},413);
    try{
      const reader=request.body?.getReader();
      const parts:Uint8Array[]=[];let size=0;
      if(reader)for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>2048){await reader.cancel();return result({detail:"Request too large"},413)}parts.push(value)}
      const bytes=new Uint8Array(size);let offset=0;for(const p of parts){bytes.set(p,offset);offset+=p.byteLength}
      const raw=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
      const data:unknown=JSON.parse(raw||"{}");
      if(data===null||typeof data!=="object"||Array.isArray(data))throw Error();
      const keys=Object.keys(data);
      const allowed=verb==="renewal-login"?["login","password"]:verb==="orders"?["currency","idempotency_key"]:[];
      if(keys.some(k=>!allowed.includes(k)))return result({detail:"Unexpected checkout parameters"},422);
      body=JSON.stringify(data);
    }catch{return result({detail:"Invalid request"},400)}
  }
  const combined=request.headers.get("cookie")||"";
  const creds=combined.split(";").map(x=>x.trim()).filter(x=>/^(?:potapoff_access_token|potapoff_renewal)=[A-Za-z0-9_\-.]{1,4096}$/.test(x)).join("; ");
  const headers:Record<string,string>={"accept":"application/json"};
  if(creds)headers.cookie=creds;
  if(isPOST)Object.assign(headers,{"content-type":"application/json",origin:external,"sec-fetch-site":"same-origin"});
  let upstream;
  try{upstream=await send(new URL(PATH+"/"+verb,base),{method,headers,body,redirect:"error",cache:"no-store",
        signal:AbortSignal.timeout(verb.endsWith("/verify")?25_000:8_000)});}
  catch{return result({detail:"Не удалось связаться с кассой. Не отправляйте платёж повторно."},503)}
  const type=upstream.headers.get("content-type")||"";
  if(!/^application\/json\b/i.test(type))return result({detail:"Checkout returned an unexpected response"},502);
  const outHeaders=new Headers({"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","Vary":"Cookie"});
  const wait=upstream.headers.get("retry-after");if(wait&&/^\d{1,4}$/.test(wait))outHeaders.set("Retry-After",wait);
  if(verb==="renewal-login"&&upstream.ok){
    const cookie=upstream.headers.get("set-cookie")||"";
    if(!/^potapoff_renewal=[A-Za-z0-9._-]+;/i.test(cookie) || /[,\r\n]|;\s*Domain=/i.test(cookie)||
      !/(?:^|;\s*)HttpOnly(?:;|$)/i.test(cookie)||!/(?:^|;\s*)Secure(?:;|$)/i.test(cookie)||
      !/;\s*SameSite=Strict(?:;|$)/i.test(cookie)||!/;\s*Path=\/api\/v1\/web-subscriptions(?:;|$)/i.test(cookie))
      return result({detail:"Could not establish a renewal session"},502);
    outHeaders.set("Set-Cookie",cookie);
  }
  return new Response(upstream.body,{status:upstream.status,headers:outHeaders});
}
