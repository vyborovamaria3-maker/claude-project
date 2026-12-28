'use strict';
const http=require('node:http'), https=require('node:https'), fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const {classify}=require('./policy.cjs');
const BODY_MAX=65536, RESPONSE_MAX=8*1024*1024;
const json=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(value));};
function same(a,b){if(typeof a!=='string'||typeof b!=='string')return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&crypto.timingSafeEqual(x,y);}
function cfgNumber(v,d,min,max){const n=v===undefined?d:Number(v);if(!Number.isSafeInteger(n)||n<min||n>max)throw Error('invalid_bridge_limit');return n}
function loadKey(raw){let u;try{u=new URL(raw)}catch{throw Error('invalid_helius_config')};if(u.protocol!=='https:'||u.hostname!=='mainnet.helius-rpc.com'||u.pathname!=='/'||u.port||u.username||u.password||u.hash||[...u.searchParams.keys()].some(k=>k!=='api-key')||u.searchParams.getAll('api-key').length!==1)throw Error('invalid_helius_config');const key=u.searchParams.get('api-key');if(!key||key.length<10||key.length>256)throw Error('invalid_helius_config');return key;}
function createLedger(file,limit){let day='',credits=0;function current(){return new Date().toISOString().slice(0,10)};if(file&&fs.existsSync(file)){const v=JSON.parse(fs.readFileSync(file,'utf8'));if(typeof v.day!=='string'||!Number.isSafeInteger(v.credits)||v.credits<0)throw Error('invalid_bridge_ledger');day=v.day;credits=v.credits;}
 return {reserve(n){if(day!==current()){day=current();credits=0;}if(credits+n>limit)return false;credits+=n;if(file){const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify({day,credits}),{mode:0o600,flag:'wx'});fs.renameSync(tmp,file);}return true},status(){return {day:current(),estimatedCredits:day===current()?credits:0,limit}}};}
// A direct IPv4 TLS request avoids intermittent Undici dual-stack/connect-timeout
// failures observed within Docker Desktop. No redirects, no proxy, no reusable
// authenticated connection, no retries, bounded response and absolute deadline.
function nativeProviderRead(url,init){return new Promise((resolve,reject)=>{
 const u=new URL(url);if(u.protocol!=='https:'||u.port||u.username||u.password||u.hash)return reject(new Error('invalid_transport_target'));
 const headers={...init.headers,'Accept-Encoding':'identity'};let settled=false,req;const onAbort=()=>{req?.destroy();finish(Object.assign(new Error("provider_cancelled"),{code:"CLIENT_ABORTED"}));};
 const finish=(error,response)=>{if(settled)return;settled=true;clearTimeout(timer);init.signal?.removeEventListener("abort",onAbort);if(error)reject(error);else resolve(response)};
 const timer=setTimeout(()=>{req?.destroy();finish(Object.assign(new Error('provider_deadline'),{code:'PROVIDER_DEADLINE'}))},init.deadlineMs||20000);
 if(init.signal?.aborted)return onAbort();init.signal?.addEventListener('abort',onAbort,{once:true});
 req=https.request(u,{method:init.method,headers,family:4,agent:false,rejectUnauthorized:true},r=>{
  const status=r.statusCode||502;let bytes=0,parts=[];if(Number(r.headers['content-length']||0)>RESPONSE_MAX){r.destroy();return finish(new Error('response_too_large'));}
  r.on('data',x=>{bytes+=x.length;if(bytes>RESPONSE_MAX){r.destroy();finish(new Error('response_too_large'));}else parts.push(x)});
  r.on('error',e=>finish(e));r.on('end',()=>{try{const h=new Headers({'content-type':String(r.headers['content-type']||'')});for(const name of ['x-helius-credits-consumed','x-rpc-units-consumed','x-helius-rpc-units-consumed'])if(/^\d{1,12}$/.test(String(r.headers[name]||'')))h.set(name,String(r.headers[name]));const body=[204,205,304].includes(status)?null:Buffer.concat(parts);finish(null,new Response(body,{status,headers:h}));}catch(e){finish(e)}});
 });req.on('error',e=>finish(e));if(init.body)req.write(init.body);req.end();
});}
function createServer(opts){const token=opts.token,key=opts.key,fetchImpl=opts.fetchImpl||nativeProviderRead,ledger=opts.ledger||createLedger(null,5000),maxConcurrent=opts.maxConcurrent??2,maxPerMinute=opts.maxPerMinute??24;
 if(!token||token.length<32||!key)throw Error('invalid_bridge_config');let active=0,activePublic=0,stamps=[],cache=new Map(),cacheBytes=0;const CACHE_MAX=16*1024*1024;function drop(k){const item=cache.get(k);if(item){cacheBytes-=item.body.byteLength;cache.delete(k);}}const metrics={};function note(op,status,elapsed,transport){const k=op.type+(op.type==="public-market"?":"+new URL(op.url).hostname:"");const m=metrics[k]||(metrics[k]={calls:0,statuses:{},lastMs:null,lastTransport:null});m.calls++;m.statuses[status]=(m.statuses[status]||0)+1;m.lastMs=elapsed;m.lastTransport=transport||null;}
 function upstream(op){const headers={Accept:'application/json'},request={method:'GET',headers,redirect:'error',signal:AbortSignal.timeout(op.type==='public-market'?18000:23000),deadlineMs:op.type==='public-market'?8000:20000,cache:'no-store'};let target;
  if(op.type==='public-market')target=new URL(op.url);
  else if(op.type==='helius-enhanced'){target=new URL('https://api-mainnet.helius-rpc.com'+op.path);target.search=op.query;target.searchParams.set('api-key',key);}
  else if(op.type==='helius-rpc'){target=new URL('https://mainnet.helius-rpc.com/');target.searchParams.set('api-key',key);request.method='POST';request.body=JSON.stringify(op.body);headers['Content-Type']='application/json';}
  else if(op.type==='helius-parse'){target=new URL('https://api-mainnet.helius-rpc.com/v0/transactions/');target.searchParams.set('api-key',key);request.method='POST';request.body=JSON.stringify(op.body);headers['Content-Type']='application/json';}
  else throw Error('internal_policy');return {target,request};}
 async function limitedBody(req){if(Number(req.headers['content-length']||0)>BODY_MAX)throw Error('body_too_large');let length=0,parts=[];for await(const c of req){length+=c.length;if(length>BODY_MAX){throw Error('body_too_large')}parts.push(c)}return Buffer.concat(parts).toString('utf8');}
 async function safeResponse(r){const body=r.body?.getReader();if(!body)return Buffer.alloc(0);let total=0,parts=[];try{for(;;){const {done,value}=await body.read();if(done)break;total+=value.byteLength;if(total>RESPONSE_MAX){await body.cancel();throw Error('response_too_large')}parts.push(Buffer.from(value))}return Buffer.concat(parts);}finally{body.releaseLock();}}
 return http.createServer(async(req,res)=>{
  if(req.method==='GET'&&req.url==='/health'){return json(res,200,{ok:true,readOnly:true})}
  if(!same(req.headers.authorization,'Bearer '+token))return json(res,401,{error:'unauthorized'});
  if(req.method==='GET'&&req.url==='/v1/budget')return json(res,200,ledger.status());
  if(req.method==='GET'&&req.url==='/v1/metrics')return json(res,200,{active,metrics});
  if(req.method!=='POST'||req.url!=='/v1/read')return json(res,405,{error:'read_only_provider_policy_denied'});
  if(!String(req.headers['content-type']||'').startsWith('application/json'))return json(res,415,{error:'json_required'});
  let op;try{const p=JSON.parse(await limitedBody(req));if(!p||typeof p.url!=='string'||typeof p.method!=='string'||Object.keys(p).some(k=>!['url','method','body'].includes(k)))throw Error('shape');op=classify(p.url,p.method,p.body);}catch{return json(res,403,{error:'read_only_provider_policy_denied'})}
  const cacheKey=JSON.stringify(op);const now=Date.now();const cached=cache.get(cacheKey);if(cached&&cached.until<=now)drop(cacheKey);if(cached&&cached.until>now){res.writeHead(cached.status,{'content-type':'application/json','cache-control':'no-store','x-local-provider-cache':'hit'});return res.end(cached.body);}
  stamps=stamps.filter(t=>now-t<60000);if(active>=maxConcurrent||(op.type==="public-market"&&activePublic>=Math.max(1,maxConcurrent-1))||stamps.length>=maxPerMinute)return json(res,429,{error:'local_read_provider_rate_limit'});
  try{if(op.estimate>0&&!ledger.reserve(op.estimate))return json(res,429,{error:'local_helius_credit_budget_exhausted'});}catch{return json(res,503,{error:'local_provider_budget_storage_unavailable'});}
  stamps.push(now);active++;if(op.type==="public-market")activePublic++;let resultStatus=502,transport=null;const disconnect=new AbortController();res.once("close",()=>{if(!res.writableEnded)disconnect.abort()});
  try{const {target,request}=upstream(op);request.signal=AbortSignal.any([request.signal,disconnect.signal]);let r;try{r=await fetchImpl(target,request);}catch(e){const code=String(e?.cause?.code||e?.code||'');if(op.type!=='public-market'||request.signal.aborted||stamps.length>=maxPerMinute||!['ECONNRESET','ETIMEDOUT','EAI_AGAIN','PROVIDER_DEADLINE'].includes(code))throw e;stamps.push(Date.now());r=await fetchImpl(target,request);}resultStatus=r.status;if(r.status>=300&&r.status<400)return json(res,502,{error:'upstream_redirect_denied'});if(!String(r.headers.get('content-type')||'').toLowerCase().includes('json'))return json(res,502,{error:'upstream_not_json'});
   const b=await safeResponse(r);if(!r.ok)return json(res,r.status>=400&&r.status<=599?r.status:502,{error:'upstream_read_failed'});
   // Prevent upstream credential reflection or accidental logs. Parse only valid JSON; no headers forwarded.
   if(b.includes(Buffer.from(key)))return json(res,502,{error:'upstream_secret_reflection_denied'});try{JSON.parse(b.toString('utf8'));}catch{return json(res,502,{error:'upstream_invalid_json'})}
   if(b.byteLength<=CACHE_MAX){drop(cacheKey);while(cache.size>=128||cacheBytes+b.byteLength>CACHE_MAX)drop(cache.keys().next().value);cache.set(cacheKey,{status:r.status,body:b,until:now+(op.type==='public-market'?5000:30000)});cacheBytes+=b.byteLength;}
   res.writeHead(r.status,{'content-type':'application/json','cache-control':'no-store'});res.end(b);
  }catch(e){const rawCode=String(e?.cause?.code||e?.code||e?.name||'');const code=['ECONNRESET','ETIMEDOUT','EAI_AGAIN','ENOTFOUND','ECONNREFUSED','PROVIDER_DEADLINE','CLIENT_ABORTED','TimeoutError','AbortError'].includes(rawCode)?rawCode:'UPSTREAM_FAILURE';transport=code;return json(res,502,{error:'upstream_read_unavailable',transportCode:code});}finally{active--;if(op.type==="public-market")activePublic--;note(op,resultStatus,Date.now()-now,transport)}
 });
}
if(require.main===module){if(process.env.LOCAL_PROVIDER_BRIDGE_ENABLED!=='1')throw Error('Explicit local read-only bridge enablement required');const token=process.env.LOCAL_PROVIDER_BRIDGE_TOKEN,key=loadKey(process.env.LOCAL_PROVIDER_HELIUS_RPC_URL),limit=cfgNumber(process.env.LOCAL_PROVIDER_HELIUS_DAILY_ESTIMATE,5000,110,20000),maxPerMinute=cfgNumber(process.env.LOCAL_PROVIDER_REQUESTS_PER_MINUTE,24,1,120),ledger=createLedger('/state/helius-estimated-credits.json',limit);const server=createServer({token,key,maxPerMinute,ledger});server.headersTimeout=10000;server.requestTimeout=15000;server.maxConnections=16;server.listen(28999,'0.0.0.0',()=>console.log('read-only provider bridge listening; no credentials logged'));}
module.exports={createServer,createLedger,loadKey};