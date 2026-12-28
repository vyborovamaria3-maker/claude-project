"use strict";
const {runLocalRead}=require("./local-read-scheduler.cjs");
const { normalizeFullTransaction } = require("./blockchain-alchemy-provider.cjs");
const { decodePumpSwap } = require("./blockchain-pump-swap-decoder.cjs");
const {decodePumpAmmSwap}=require("./local-pump-amm-evidence.cjs");
const SOL="So11111111111111111111111111111111111111112";
const MINT=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIG=/^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
function localPreviewLimit(env=process.env){const raw=env.LOCAL_ANALYSIS_PREVIEW_LIMIT??"5";const n=Number(raw);if(!/^\d+$/.test(String(raw))||!Number.isSafeInteger(n)||n<1||n>100)throw Error("Local analysis preview limit must be 1–100");return n;}
function localPreviewEnabled(env=process.env){return env.LOCAL_ANALYSIS_PREVIEW_ENABLED==='1'&&env.LOCAL_PROVIDER_BRIDGE_URL==='http://read-provider-bridge:28999/'&&Boolean(env.LOCAL_PROVIDER_BRIDGE_TOKEN);}
function decodePreview(result,mint,limit){
 if(!MINT.test(mint)||!Number.isSafeInteger(limit)||limit<1||limit>100||!result||!Array.isArray(result.data)||result.data.length>limit)throw Error('Invalid bounded Helius response');
 const seen=new Set(),sol=[],times=[],observed=[];let malformed=0,nonSol=0,unsupported=0,version1Rows=0,verifiedPumpAmmSwaps=0;
 for(const row of result.data){
  const version=row?.version??row?.transaction?.version;if(version!==undefined&&version!==null&&!['legacy',0,1].includes(version)){malformed++;continue;}if(version===1)version1Rows++;
  let normalized;try{normalized=normalizeFullTransaction(row);}catch{malformed++;continue;}
  if(!normalized||!SIG.test(normalized.signature)||seen.has(normalized.signature)||!Number.isFinite(normalized.timestamp)||normalized.transactionError!==null){malformed++;continue;}
  seen.add(normalized.signature);times.push(normalized.timestamp);
  const evidence={signature:normalized.signature,timestamp:normalized.timestamp,slot:Number.isFinite(normalized.slot)?normalized.slot:null,version:version===1?1:version===0?0:version==='legacy'?'legacy':null,status:'unclassified'};observed.push(evidence);
  let trade;try{trade=decodePumpSwap(normalized,mint)||decodePumpAmmSwap(normalized,mint)}catch{malformed++;continue;}
  if(!trade){unsupported++;continue;}
  if(trade.source==="pump_amm_exact_event_settlement")verifiedPumpAmmSwaps++;
  if(trade.quoteMint!==SOL){nonSol++;evidence.status="verified_other_quote_swap";continue;}
  if(!MINT.test(trade.trader)||!['buy','sell'].includes(trade.type)||![trade.amountSol,trade.amountTokens,trade.priceSol].every(x=>Number.isFinite(x)&&x>0)){malformed++;continue;}
  evidence.status="verified_sol_swap";sol.push(trade);
 }
 sol.sort((a,b)=>a.timestamp-b.timestamp);const wallets=new Set(sol.map(x=>x.trader));const volume=sol.reduce((n,x)=>n+x.amountSol,0);
 const coverage={provider:'helius-getTransactionsForAddress',mode:'single-page-pump-proof-preview',status:'partial',pageLimit:limit,recordsRead:result.data.length,version1Rows,verifiedPumpAmmSwaps,verifiedSolSwaps:sol.length,verifiedOtherQuoteSwaps:nonSol,unsupportedRows:unsupported,malformedRows:malformed,hasMore:Boolean(result.paginationToken),sampleStart:times.length?Math.min(...times):null,sampleEnd:times.length?Math.max(...times):null,observedTransactions:observed};
 return {mint,summary:{totalVolumeSol:volume,totalVolumeUsd:null,totalTrades:sol.length,totalRawTrades:result.data.length,uniqueWallets:wallets.size,periodStart:coverage.sampleStart,periodEnd:coverage.sampleEnd,historyTruncated:true,maxTradesRequested:limit},wallets:[],dev:null,bundles:[],timeline:[],trades:sol.map(t=>({ts:t.timestamp,w:t.trader,t:t.type==='buy'?1:0,s:t.amountSol,n:t.amountTokens,p:t.priceSol,sig:t.signature,u:null})),truncated:true,fetchedAt:Date.now(),previewCoverage:coverage};
}
/** @param {string} mint @param {{fetchImpl?: typeof fetch, limit?: number, signal?: AbortSignal, env?: NodeJS.ProcessEnv}} [options] */
async function fetchLocalHeliusPreview(mint,{fetchImpl=globalThis.fetch,limit=100,signal,env=process.env}={}){
 if(!localPreviewEnabled(env))throw Error('Local Helius preview is not enabled');
 if(!MINT.test(mint)||!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('Invalid bounded Helius request');
 const deadline=AbortSignal.timeout(25000);const combined=signal?AbortSignal.any([signal,deadline]):deadline;
 // A single, explicitly bounded page. No pagination or wallet enrichment here.
 const response=await runLocalRead('helius',()=>fetchImpl('https://mainnet.helius-rpc.com/',{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',signal:combined,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getTransactionsForAddress',params:[mint,{transactionDetails:'full',sortOrder:'desc',limit,filters:{status:'succeeded',tokenAccounts:'balanceChanged'},commitment:'finalized',maxSupportedTransactionVersion:1,encoding:'jsonParsed'}]})}),combined);
 if(!response.ok)throw Error('Helius preview HTTP '+response.status);
  const payload=await response.json();if(payload?.error){const code=Number.isSafeInteger(payload.error.code)?payload.error.code:'unknown';const message=String(payload.error.message||'').toLowerCase();const klass=/credit|quota|limit exceeded|rate limit/.test(message)?'quota_or_rate':/invalid|parameter|unsupported/.test(message)?'invalid_or_unsupported':/plan|upgrade|subscription/.test(message)?'plan':/timeout|deadline|unavailable|busy|internal/.test(message)?'provider_unavailable':'other';throw Error(`Helius preview RPC error ${code} (${klass})`);}
 return decodePreview(payload?.result,mint,limit);
}
module.exports={localPreviewEnabled,localPreviewLimit,decodePreview,fetchLocalHeliusPreview};