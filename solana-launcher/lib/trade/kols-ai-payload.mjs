const WALLET=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE=/^[1-9A-HJ-NP-Za-km-z]{64,100}$/;
const CAP=24;
const isAmount=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0;
const actualTime=n=>{if(typeof n!=='number'||!Number.isFinite(n)||n<=0)return null;const t=n>10_000_000_000?n:n*1000;return t<4_102_444_800_000?new Date(t).toISOString():null;};

/** Input is server-cached GMGN observations, not user-posted wallet identities. */
export function buildKolAiPayload(mint,cached){
 if(!cached||!WALLET.test(mint)||!Array.isArray(cached.kol)||!Array.isArray(cached.smart))return null;
 const now=actualTime(cached.fetchedAt);if(!now)return null;
 const all=Object.entries({kol:cached.kol,smartmoney:cached.smart}).flatMap(([source,rows])=>rows.filter(r=>r&&r.tokenAddress===mint).map(r=>({source,row:r,time:actualTime(r.timestamp)})));
 const invalid=all.filter(({row:r,time})=>!(WALLET.test(r.maker||'')&&SIGNATURE.test(r.transactionHash||'')&&['buy','sell'].includes(r.side)&&time!==null)).length;
 const valid=all.filter(({row:r,time})=>WALLET.test(r.maker||'')&&SIGNATURE.test(r.transactionHash||'')&&['buy','sell'].includes(r.side)&&time!==null).sort((a,b)=>a.time.localeCompare(b.time));
 // A transaction may occur in both feeds; retain once, do not double count its volume or create duplicate edges.
 const trades=new Map();for(const {source,row:r,time} of valid){const key=[r.transactionHash,r.maker,r.side].join(':');const existing=trades.get(key);if(existing){existing.categories.add(source);if(existing.amountUsd!==r.amountUsd)existing.amountUsd=null;continue;}trades.set(key,{maker:r.maker,signature:r.transactionHash,side:r.side,amountUsd:isAmount(r.amountUsd)?r.amountUsd:null,time,categories:new Set([source])});}
 const rows=[...trades.values()].slice(-CAP);if(!rows.length)return null;
 const features=[];const add=(key,label,value,note)=>features.push({key,group:'GMGN bounded trade observations',label,value,numericValue:typeof value==='number'?value:null,source:'chain',confidence:value===null?0:0.55,observedAt:now,missing:value===null,note});
 add('chain.gmgn.coverage','Sample coverage','partial','Source: cached GMGN tracked-wallet feed. Not on-chain independently verified. Not all transactions, not complete KOL identities. No X, Telegram, market or full-chain evidence supplied; do not infer their absence or price direction.');
 add('chain.gmgn.sample_count','Retained unique GMGN observations',rows.length,'Exact count of retained sample only; not total activity.');
 add('chain.gmgn.discarded_invalid','Discarded structurally invalid observations',invalid,'Rows without matching wallet, signature, side or observed timestamp never create graph edges.');
 add('chain.gmgn.provider_rows','Provider feed rows',all.length,'Original provider rows may contain duplicate feeds and unverified maker tags.');
 for(const source of ['kol','smartmoney']){
  const subset=rows.filter(r=>r.categories.has(source));const root='chain.gmgn.'+source;const known=subset.length>0&&subset.every(r=>r.amountUsd!==null);
  add(root+'.observed_count','Retained '+source+' observations',subset.length, 'Count only in retained sample. Categories overlap and must never be added as independent trades.');
  add(root+'.observed_wallets','Retained '+source+' wallet strings',subset.length?new Set(subset.map(r=>r.maker)).size:null,'A wallet touch is not identity or control of a social account.');
  add(root+'.buy_usd','Observed '+source+' buy USD',known?subset.filter(r=>r.side==='buy').reduce((s,r)=>s+r.amountUsd,0):null,'Partial provider amount, not independent USD valuation.');
  add(root+'.sell_usd','Observed '+source+' sell USD',known?subset.filter(r=>r.side==='sell').reduce((s,r)=>s+r.amountUsd,0):null,'Partial provider amount, not market flows.');
 }
 const wallets=[...new Set(rows.map(r=>r.maker))];const nodes=[{id:'token:'+mint,type:'token',label:mint,attributes:{mint,coverage:'partial'}},...wallets.map(wallet=>({id:'wallet:'+wallet,type:'wallet',label:wallet,attributes:{wallet,source:'GMGN observed, not independent verification'}}))];
 const edges=rows.map((r,i)=>{const key='chain.gmgn.observation_'+(i+1);add(key,'GMGN provider observation',r.signature+' | '+r.time+' | '+r.side,'Wallet '+r.maker+'; feed '+[...r.categories].join(', ')+'; amount USD '+(r.amountUsd??'unknown')+'. Reported by GMGN only.');return {id:'gmgn-observed-'+(i+1),source:'wallet:'+r.maker,target:'token:'+mint,type:'trades',confidence:0.55,evidenceIds:[],attributes:{side:r.side,amountUsd:r.amountUsd,source:'gmgn',feed:[...r.categories].join(','),signature:r.signature,observedAt:r.time,supportingFeatureKey:key}};});
 const snapshot={snapshotId:`gmgn-observed-${mint}-${cached.fetchedAt}`,version:'gmgn-kol-v2',graphVersion:'gmgn-observed-v2',mint,symbol:null,tokenName:null,createdAt:now,featureCount:features.length,missingFeatureCount:features.filter(f=>f.missing).length,features,graph:{version:'gmgn-observed-v2',nodes,edges,stats:{nodes:nodes.length,edges:edges.length,xAccounts:0,tgChannels:0,wallets:wallets.length,bundles:0,socialWalletLinks:0,sharedLinks:0,copyEdges:0,amplificationEdges:0}},evidence:[],rawSummary:{xPosts:0,telegramMessages:0,trades:rows.length,wallets:wallets.length,bundles:0,chainTruncated:true,marketAvailable:false,marketStale:true}};
 return {messages:[],context:{tokenAddress:mint,symbol:null,tokenName:null,windowStart:rows[0].time,windowEnd:rows.at(-1).time,analysisMode:'full_intelligence',analysisRole:'analyst',intelligenceSnapshot:snapshot},persist:false};
}
