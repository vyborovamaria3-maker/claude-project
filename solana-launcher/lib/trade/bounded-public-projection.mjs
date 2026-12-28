export const PUBLIC_KEY='local.public.selection.v1';
export function reservePrivateKeys(snapshot){return Array.isArray(snapshot?.features)&&snapshot.features.some(f=>typeof f?.key==='string'&&(f.key.startsWith('local.public.')||f.key.startsWith('x.archive.')));}
export function forBoundedQwen(payload,tg,x,now=Date.now()){
 const s=payload?.context?.intelligenceSnapshot;if(s?.version!=='partial-chain-ai-v1'||!Array.isArray(s.evidence)||!Array.isArray(payload.messages))throw Error('not_bounded');
 // These are pre-existing, linked entries from the submitted UI snapshot, not attested
 // collector results. Never promote client-supplied text to verified public evidence.
 const linkedInView={x:0,telegram:0}; for(const e of s.evidence)if(e?.platform==='x'||e?.platform==='telegram')linkedInView[e.platform]++;
 const modelTg=tg?{state:tg.state,checked:tg.checkedSources,configured:tg.configuredSources,matches:tg.uniquePublicMatches}:null;
 const modelX=x?{state:x.state,exact:x.archiveLiteral,context:x.contextOnly,other:x.unverified,truncated:x.truncated}:null;
 if(!modelTg&&!modelX&&!payload.messages.length)return {payload,linkedInView};
 const scope=modelTg||modelX?{v:1,tg:modelTg,x:modelX}:null;
 const clean={...s,evidence:[],features:s.features.filter(f=>f.key.startsWith('chain.preview.')),rawSummary:{...s.rawSummary,xPosts:0,telegramMessages:0,telegramMatchedBeforeLimit:0,xRiskUniversePosts:0,originalEvidence:0,qwenEvidence:0}};
 if(scope){
   const value=JSON.stringify(scope);if(value.length>512)throw Error('metadata_limit');
   clean.features.push({key:PUBLIC_KEY,group:'Public observations',label:'Bounded authenticated metadata',value,numericValue:null,source:'derived',confidence:1,observedAt:s.createdAt,missing:false,note:'Only checked public sources. No post text, market inference, graph edges, or complete coverage.'});
 }
 return {linkedInView,payload:{...payload,messages:[],context:{...payload.context,windowStart:null,windowEnd:null,intelligenceSnapshot:clean}}};
}

const safeArchiveReceipts=new Map();
export function onceArchiveRead(receipt,mint,read,now=Date.now()){
 if(!/^[a-f0-9]{64}$/.test(receipt)||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint))throw Error('invalid_archive_selection');
 for(const [k,v] of safeArchiveReceipts)if(v.until<=now)safeArchiveReceipts.delete(k);
 const prior=safeArchiveReceipts.get(receipt);if(prior){if(prior.mint!==mint)throw Object.assign(Error('ai_receipt_conflict'),{status:409});return prior.promise;}
 if(safeArchiveReceipts.size>=100)throw Object.assign(Error('source_receipt_capacity'),{status:429});
 const promise=Promise.resolve().then(()=>read(mint));
 safeArchiveReceipts.set(receipt,{mint,promise,until:now+120000});return promise;
}