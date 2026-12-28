/** Bounded JSON and exact origin helpers shared by isolated handoff routes. */
export function json(data: unknown, status=200) {
  return Response.json(data,{status,headers:{
    "Cache-Control":"private, no-store, max-age=0","Referrer-Policy":"no-referrer",
    "X-Content-Type-Options":"nosniff"
  }});
}
export function localOrigin(req:Request,expected:string) {
  return req.headers.get("origin")===expected && req.headers.get("sec-fetch-site")==="same-origin";
}
export async function boundedJson(value:Request|Response,max:number) : Promise<Record<string,unknown>> {
  if (value.headers.get("content-type")?.split(";",1)[0].trim().toLowerCase() !== "application/json" || !value.body) {
    throw new Error("JSON required");
  }
  const len=value.headers.get("content-length");
  if (len !== null && (!/^\d+$/.test(len)||Number(len)>max)) throw new Error("Invalid body length");
  const reader=value.body.getReader(), decoder=new TextDecoder("utf-8",{fatal:true});
  let bytes=0,text="";
  try {
    while (true) {
      const row=await reader.read();
      if(row.done)break;
      bytes+=row.value.byteLength;
      if(bytes>max){await reader.cancel();throw new Error("Body exceeds limit");}
      text+=decoder.decode(row.value,{stream:true});
    }
    const body:unknown=JSON.parse(text+decoder.decode());
    if(!body || typeof body!=="object"||Array.isArray(body))throw new Error("Invalid object");
    return body as Record<string,unknown>;
  } finally {reader.releaseLock();}
}
export function isHandoffCode(code:unknown):code is string {
  return typeof code==="string" && /^[A-Za-z0-9_-]{43}$/.test(code)
    && Buffer.from(code,"base64url").length===32 && Buffer.from(code,"base64url").toString("base64url")===code;
}
export function explicitOrigin(value:string|undefined):string|null {
  try {
    const u=new URL(value || "");
    if((u.protocol!=="http:"&&u.protocol!=="https:")||u.username||u.password||u.search||u.hash||
      (u.pathname!=="/"&&u.pathname!==""))return null;
    return u.origin;
  }catch{return null;}
}

