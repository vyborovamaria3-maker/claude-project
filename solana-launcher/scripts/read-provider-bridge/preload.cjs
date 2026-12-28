'use strict';
// Only enabled by the isolated local overlay. No provider credential is present here.
const {classify,recognized,sanitize}=require('./policy.cjs');
const bridge=process.env.LOCAL_PROVIDER_BRIDGE_URL, token=process.env.LOCAL_PROVIDER_BRIDGE_TOKEN;
if(bridge||token||process.env.LOCAL_ANALYSIS_PREVIEW_ENABLED==='1'){
 // A partial local-mode setup is an error, never an unauthenticated direct provider fallback.
 let origin;try{origin=new URL(bridge||'')}catch{throw Error('Invalid local read-only provider bridge config')};if(origin.protocol!=='http:'||origin.hostname!=='read-provider-bridge'||origin.port!=='28999'||origin.pathname!=='/'||origin.username||origin.password||origin.search||origin.hash||!token||token.length<32)throw Error('Invalid local read-only provider bridge config');
 const original=globalThis.fetch.bind(globalThis);
 globalThis.fetch=async function bridgeFetch(input,init){
  const raw=typeof input==='string'||input instanceof URL?String(input):input.url;
  if(!recognized(raw))return original(input,init);
  const method=String(init?.method||(typeof input==='object'&&input?.method)||'GET').toUpperCase();
  let body;try{const b=init?.body??(input instanceof Request&&method==='POST'?await input.clone().text():undefined);if(b!==undefined&&b!==null)body=JSON.parse(String(b));classify(raw,method,body)}catch{return new Response(JSON.stringify({error:'read_only_provider_policy_denied'}),{status:403,headers:{'content-type':'application/json'}})}
  // Fixed HTTP bridge service DNS, request contains no Helius API key. Never send caller headers.
  const signal=init?.signal||(input instanceof Request?input.signal:undefined);
  return original(origin.href+'v1/read',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},body:JSON.stringify({url:sanitize(raw),method,...(body===undefined?{}:{body})}),cache:'no-store',redirect:'error',signal});
 };
}