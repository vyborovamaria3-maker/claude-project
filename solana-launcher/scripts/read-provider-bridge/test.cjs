'use strict';
const assert=require('node:assert/strict'), {once}=require('node:events');
const {classify}=require('./policy.cjs'),{createServer,createLedger}=require('./server.cjs');
const mint='11111111111111111111111111111112', key=require('node:crypto').randomBytes(32).toString('hex'),token=require('node:crypto').randomBytes(36).toString('hex');
const enhanced='https://api-mainnet.helius-rpc.com/v0/addresses/'+mint+'/transactions?limit=1&api-key=sentinel';
const rpc='https://mainnet.helius-rpc.com/?api-key=sentinel';
const publicData='https://api.dexscreener.com/latest/dex/tokens/'+mint;
const okRpc={jsonrpc:'2.0',id:1,method:'getTokenSupply',params:[mint]};
const rejected=[['https://evil.example/path','GET'],['http://api.dexscreener.com/latest/dex/tokens/'+mint,'GET'],['https://api.dexscreener.com.evil.example/latest/dex/tokens/'+mint,'GET'],['https://api.dexscreener.com:8080/latest/dex/tokens/'+mint,'GET'],['https://api.dexscreener.com@evil.example/latest/dex/tokens/'+mint,'GET'],[publicData,'POST',{}],['https://swap-api.pump.fun/v1/coins/'+mint+'/buy','GET'],[enhanced+'&limit=1000','GET'],[rpc,'POST',{...okRpc,method:'sendTransaction'}],[rpc,'POST',{...okRpc,method:'getProgramAccounts'}],[rpc,'POST',[okRpc]],[rpc,'POST',{...okRpc,method:'getMultipleAccounts',params:[Array(101).fill(mint)]}],[enhanced+'&url=https://evil.example','GET'],[enhanced.replace('/transactions','/transactions/../../send'),'GET']];
(async()=>{
 for(const a of rejected)assert.throws(()=>classify(...a));
 assert.equal(classify(enhanced,'GET').type,'helius-enhanced');assert.equal(classify(rpc,'POST',okRpc).type,'helius-rpc');assert.equal(classify(publicData,'GET').type,'public-market');
 const gtfa={jsonrpc:'2.0',id:1,method:'getTransactionsForAddress',params:[mint,{transactionDetails:'full',sortOrder:'desc',limit:1,filters:{status:'succeeded',tokenAccounts:'balanceChanged'}}]};
 assert.equal(classify(rpc,'POST',gtfa).type,'helius-rpc');
 assert.equal(classify(rpc,'POST',{...gtfa,params:[mint,{...gtfa.params[1],maxSupportedTransactionVersion:1}]}).type,'helius-rpc'); assert.throws(()=>classify(rpc,'POST',{...gtfa,params:[mint,{...gtfa.params[1],maxSupportedTransactionVersion:2}]}));
 for(const q of [{...gtfa.params[1],limit:101},{...gtfa.params[1],sortOrder:'asc'},{...gtfa.params[1],filters:{status:'any'}},{...gtfa.params[1],paginationToken:'unsafe/token'},{...gtfa.params[1],transactionDetails:'signatures'}])assert.throws(()=>classify(rpc,'POST',{...gtfa,params:[mint,q]}));
 let calls=[];const server=createServer({token,key,ledger:createLedger(null,120),maxPerMinute:20,fetchImpl:async(url,init)=>{calls.push({url:String(url),method:init.method,body:init.body,redirect:init.redirect});return new Response(JSON.stringify({ok:true}),{status:200,headers:{'content-type':'application/json'}})}});server.listen(0,'127.0.0.1');await once(server,'listening');const addr='http://127.0.0.1:'+server.address().port;
 const req=(url,method='GET',body,auth=true)=>fetch(addr+'/v1/read',{method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:'Bearer '+token}:{})},body:JSON.stringify({url,method,...(body===undefined?{}:{body})})});
 try{
  assert.equal((await req(enhanced,'GET',undefined,false)).status,401);for(const a of rejected)assert.equal((await req(...a)).status,403);assert.equal(calls.length,0);
  assert.equal((await req(enhanced)).status,200);assert.equal(calls.length,1);assert.equal(new URL(calls[0].url).searchParams.get('api-key'),key);assert.equal(calls[0].redirect,'error');
  assert.equal((await req(enhanced)).headers.get('x-local-provider-cache'),'hit');assert.equal(calls.length,1);
  assert.equal((await req(rpc,'POST',okRpc)).status,200);assert.equal(calls.length,2);assert.equal(JSON.parse(calls[1].body).method,'getTokenSupply');
  assert.equal((await req(enhanced.replace('limit=1','limit=2'))).status,429);assert.equal(calls.length,2);
  assert.equal((await req(publicData)).status,200);assert.equal(calls.length,3);assert.equal(new URL(calls[2].url).searchParams.has('api-key'),false);
  const budget=await fetch(addr+'/v1/budget',{headers:{authorization:'Bearer '+token}});assert.equal((await budget.json()).estimatedCredits,120);
 }finally{server.close();await once(server,'close')}
 let retryCalls=0,heliusFailures=0;const rs=createServer({token,key,ledger:createLedger(null,1000),fetchImpl:async(url)=>{const u=new URL(url);if(u.hostname==='api.dexscreener.com'){retryCalls++;if(retryCalls===1)throw Object.assign(new Error('fixture transient'),{code:'ECONNRESET'});return new Response('{"pairs":[]}',{headers:{'content-type':'application/json'}})}heliusFailures++;throw Object.assign(new Error('fixture transient'),{code:'ECONNRESET'})}});rs.listen(0,'127.0.0.1');await once(rs,'listening');const rbase='http://127.0.0.1:'+rs.address().port;
 const rr=(url,method='GET',body)=>fetch(rbase+'/v1/read',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify({url,method,...(body===undefined?{}:{body})})});
 try{assert.equal((await rr(publicData)).status,200);assert.equal(retryCalls,2,'Only one free public retry');assert.equal((await rr(rpc,'POST',okRpc)).status,502);assert.equal(heliusFailures,1,'Never auto-retry Helius credits');}finally{rs.close();await once(rs,'close')}
 // Preload test: no actual external network. Capture original fetch before requiring wrapper.
 const original=globalThis.fetch;let seen=[];globalThis.fetch=async (input,init)=>{seen.push({url:String(input),init});return new Response('{}',{headers:{'content-type':'application/json'}})};
 process.env.LOCAL_PROVIDER_BRIDGE_URL='http://read-provider-bridge:28999/';process.env.LOCAL_PROVIDER_BRIDGE_TOKEN=token;
 require('./preload.cjs');await fetch(enhanced,{headers:{'Authorization':'Bearer fixture-caller-sentinel'}});assert.equal(seen[0].url,'http://read-provider-bridge:28999/v1/read');assert.equal(new URL(JSON.parse(seen[0].init.body).url).searchParams.has('api-key'),false);assert.equal(seen[0].init.headers.Authorization,'Bearer '+token);assert.equal(seen[0].init.redirect,'error');assert.equal(seen[0].init.cache,'no-store');
 const denied=await fetch(rpc,{method:'POST',body:JSON.stringify({...okRpc,method:'sendTransaction'})});assert.equal(denied.status,403);assert.equal(seen.length,1);
 await fetch('http://backend:8000/health');assert.equal(seen[1].url,'http://backend:8000/health');globalThis.fetch=original;
 const subprocess=require('node:child_process');
 const clean={...process.env};for(const k of Object.keys(clean))if(k.startsWith('LOCAL_PROVIDER_')||k==='LOCAL_ANALYSIS_PREVIEW_ENABLED'||k==='NODE_OPTIONS')delete clean[k];
 const execopts={cwd:__dirname,encoding:'utf8',env:clean,timeout:5000};
 const disabled=subprocess.spawnSync(process.execPath,['server.cjs'],execopts);assert.notEqual(disabled.status,0);assert.match(disabled.stderr,/Explicit local read-only bridge enablement required/);
 const broken=subprocess.spawnSync(process.execPath,['--require','./preload.cjs','-e','process.exit(0)'],{...execopts,env:{...clean,LOCAL_ANALYSIS_PREVIEW_ENABLED:'1'}});assert.notEqual(broken.status,0);assert.match(broken.stderr,/Invalid local read-only provider bridge config/);
 const malformedId={...okRpc,id:{invalid:1}};assert.throws(()=>classify(rpc,'POST',malformedId));
 const reflected=createServer({token,key,fetchImpl:async()=>new Response(JSON.stringify({bad:key}),{headers:{'content-type':'application/json'}})});reflected.listen(0,'127.0.0.1');await once(reflected,'listening');try{const p=await fetch('http://127.0.0.1:'+reflected.address().port+'/v1/read',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify({url:publicData,method:'GET'})});assert.equal(p.status,502);assert(!String(await p.text()).includes(key));}finally{reflected.close();await once(reflected,'close');}
 console.log('PROVIDER_BRIDGE_FIXTURES_OK policy_denials='+rejected.length+' auth_budget_cache_preload=true upstream_calls='+calls.length);
})().catch(e=>{console.error(e.name+': '+e.message);process.exitCode=1});