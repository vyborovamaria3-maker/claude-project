'use strict';
const B58='[1-9A-HJ-NP-Za-km-z]';
const mintPattern=new RegExp('^'+B58+'{32,44}$'), sigPattern=new RegExp('^'+B58+'{64,88}$');
const mint={test:x=>typeof x==='string'&&mintPattern.test(x)}, sig={test:x=>typeof x==='string'&&sigPattern.test(x)};
const heliusHosts=new Set(['mainnet.helius-rpc.com','api-mainnet.helius-rpc.com','api.helius.xyz']);
const rpcHosts=new Set([...heliusHosts,'api.mainnet-beta.solana.com']);
const publicHosts=new Set(['swap-api.pump.fun','frontend-api.pump.fun','api.dexscreener.com','api.geckoterminal.com']);
const rpcMethods=new Set(['getMultipleAccounts','getAccountInfo','getBalance','getTokenSupply','getTokenLargestAccounts','getTokenAccountsByOwner','getSignaturesForAddress','getTransaction','getAsset','getAssetBatch','getTokenAccounts','getAssetsByOwner','getSlot','getBlockTime','getTransactionsForAddress']);
const fail=()=>{throw new Error('read_only_provider_policy_denied')};
function isRecord(v){return v&&typeof v==='object'&&!Array.isArray(v)}
function count(v){return Array.isArray(v)?v.length:0}
function parseBound(n,max){return /^\d+$/.test(String(n))&&Number(n)>=1&&Number(n)<=max}
function validateQuery(u,allowed){const seen=new Set();for(const [k,v] of u.searchParams){if(seen.has(k)||!allowed.includes(k)||v.length>300)fail();seen.add(k)}return u.searchParams}
function validRPC(body){
 if(!isRecord(body)||body.jsonrpc!=='2.0'||!rpcMethods.has(body.method)||(!Number.isSafeInteger(body.id)&&!(typeof body.id==='string'&&/^[a-zA-Z0-9_-]{1,48}$/.test(body.id)))||Object.keys(body).some(k=>!['jsonrpc','id','method','params'].includes(k)))fail();
 const p=body.params;
 if(p!==undefined&&!Array.isArray(p)&&!isRecord(p))fail();
 if(JSON.stringify(body).length>65536)fail();
 if(body.method==='getMultipleAccounts'&&(!Array.isArray(p?.[0])||!count(p[0])||count(p[0])>100||p[0].some(x=>!mint.test(x))))fail();
 if(body.method==='getAssetBatch'&&(!isRecord(p)||!Array.isArray(p.ids)||!count(p.ids)||count(p.ids)>100||p.ids.some(x=>!mint.test(x))))fail();
 if(body.method==='getSignaturesForAddress'&&(!mint.test(p?.[0]||'')||(p?.[1]?.limit!==undefined&&!parseBound(p[1].limit,1000))))fail();
 if(body.method==='getTransaction'&&!sig.test(p?.[0]||''))fail();
 if(body.method==='getTransactionsForAddress'){
  const q=p?.[1];if(!Array.isArray(p)||p.length!==2||!mint.test(p[0])||!isRecord(q)||Object.keys(q).some(k=>!['transactionDetails','sortOrder','limit','paginationToken','filters','commitment','maxSupportedTransactionVersion','encoding'].includes(k)))fail();
  if(q.transactionDetails!=='full'||q.sortOrder!=='desc'||!parseBound(q.limit,100)||q.commitment!==undefined&&q.commitment!=='finalized'||q.encoding!==undefined&&!['json','jsonParsed'].includes(q.encoding)||q.maxSupportedTransactionVersion!==undefined&&![0,1].includes(q.maxSupportedTransactionVersion))fail();
  if(q.paginationToken!==undefined&&!/^\d{1,20}:\d{1,9}$/.test(q.paginationToken))fail();
  const f=q.filters;if(!isRecord(f)||Object.keys(f).some(k=>!['status','tokenAccounts','blockTime','slot','tokenTransfer'].includes(k))||f.status!=='succeeded'||f.tokenAccounts!==undefined&&!['none','balanceChanged'].includes(f.tokenAccounts))fail();
  for(const k of ['blockTime','slot'])if(f[k]!==undefined&&(!isRecord(f[k])||Object.keys(f[k]).some(j=>!['gt','gte','lt','lte'].includes(j)||!Number.isSafeInteger(f[k][j])||f[k][j]<0)))fail();
  if(f.tokenTransfer!==undefined&&(!isRecord(f.tokenTransfer)||Object.keys(f.tokenTransfer).some(k=>!['mint','direction'].includes(k))||!mint.test(f.tokenTransfer.mint||'')||f.tokenTransfer.direction!==undefined&&!['in','out'].includes(f.tokenTransfer.direction)))fail();
 }
 if(['getAccountInfo','getBalance','getTokenSupply','getTokenLargestAccounts','getTokenAccountsByOwner'].includes(body.method)&&!mint.test(p?.[0]||''))fail();
 if(body.method==='getAsset'&&!mint.test(p?.id||p?.[0]||''))fail();
 if(['getTokenAccounts','getAssetsByOwner'].includes(body.method)&&(!isRecord(p)||(p.limit!==undefined&&!parseBound(p.limit,1000))||(!mint.test(p.ownerAddress||p.owner||p.mint||''))))fail();
 return body;
}
function classify(raw,method='GET',body){
 let u;try{u=new URL(raw)}catch{fail()};if(u.protocol!=='https:'||u.port||u.username||u.password||u.hash)fail();
 const host=u.hostname, path=u.pathname;method=String(method).toUpperCase();
 if(rpcHosts.has(host)&&path==='/'&&method==='POST'){
  validateQuery(u,['api-key']);return {type:'helius-rpc',body:validRPC(body),estimate:10};
 }
 if(heliusHosts.has(host)&&new RegExp('^/v0/addresses/('+B58+'{32,44})/transactions/?$').test(path)&&method==='GET'){
  const q=validateQuery(u,['api-key','limit','commitment','before-signature','after-signature','token-accounts','type','source']);
  if(q.has('limit')&&!parseBound(q.get('limit'),100))fail();if(q.has('commitment')&&!['confirmed','finalized'].includes(q.get('commitment')))fail();
  for(const k of ['before-signature','after-signature'])if(q.has(k)&&!sig.test(q.get(k)))fail();
  if(q.has('token-accounts')&&!['balanceChanged','all','none'].includes(q.get('token-accounts')))fail();
  q.delete('api-key');return {type:'helius-enhanced',path:path.replace(/\/$/,''),query:q.toString(),estimate:110};
 }
 if(heliusHosts.has(host)&&/^\/v0\/transactions\/?$/.test(path)&&method==='POST'){
  validateQuery(u,['api-key']);if(!isRecord(body)||!Array.isArray(body.transactions)||!count(body.transactions)||count(body.transactions)>100||body.transactions.some(x=>!sig.test(x))||Object.keys(body).some(k=>k!=='transactions'))fail();return {type:'helius-parse',body,estimate:110};
 }
 if(!publicHosts.has(host)||method!=='GET'||body!==undefined&&body!==null)fail();
 let allow;
 if(host==='swap-api.pump.fun'&&new RegExp('^/v[12]/coins/'+B58+'{32,44}(?:/(trades|candles))?$').test(path))allow=['limit','cursor','interval','createdTs','offset'];
 if(host==='frontend-api.pump.fun'&&new RegExp('^/coins/'+B58+'{32,44}(?:/holders)?$').test(path))allow=['limit','offset'];
 if(host==='api.dexscreener.com'&&(path==='/token-boosts/top/v1'||path.startsWith('/latest/dex/tokens/')&&path.slice('/latest/dex/tokens/'.length).split(',').length<=30&&path.slice('/latest/dex/tokens/'.length).split(',').every(m=>mint.test(m))))allow=[];
 if(host==='api.geckoterminal.com'&&new RegExp('^/api/v2/networks/solana/(tokens/'+B58+'{32,44}/pools|pools/'+B58+'{32,44}/ohlcv/(minute|hour|day))$').test(path))allow=['page','aggregate','before_timestamp','limit','currency','token'];
 if(!allow)fail();const q=validateQuery(u,allow);
 if(q.has('limit')&&!parseBound(q.get('limit'),1000))fail();if(q.has('offset')&&!/^\d{1,7}$/.test(q.get('offset')))fail();if(q.has('createdTs')&&!/^\d{1,16}$/.test(q.get('createdTs')))fail();if(q.has('page')&&!parseBound(q.get('page'),10))fail();
 return {type:'public-market',url:u.toString(),estimate:0};
}
function recognized(raw){try{const u=new URL(raw);return rpcHosts.has(u.hostname)||publicHosts.has(u.hostname)}catch{return false}}
function sanitize(raw){const u=new URL(raw);u.searchParams.delete('api-key');return u.toString();}
module.exports={classify,recognized,sanitize};