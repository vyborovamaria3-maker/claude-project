/** Project the legacy long-JSON snapshot into the actual strict upstream schema.
 * No fabricated Telegram messages and no truncated pseudo-JSON facts. */
export function projectBlockchainAiSnapshot(input){
 const facts=input.features.filter(row=>row.key.startsWith('blockchain.')&&!row.key.startsWith('blockchain.structured_snapshot_json')&&!['blockchain.report_contract','blockchain.claim_evidence_index','blockchain.transport_schema','blockchain.projection_coverage'].includes(row.key));
 const limit=160;const features=[{key:'blockchain.projection_coverage',group:'Blockchain coverage',label:'Partial structured transport',value:'Scalar facts only',numericValue:null,source:'chain',confidence:1,observedAt:input.createdAt,missing:false,note:'Only retained scalar blockchain facts are supplied. Full graph, long JSON, complete wallet/bundle history, and X/Telegram observations are not supplied. Zero counts in rawSummary are transport placeholders if source is unknown. Ground claims in exact retained keys; do not infer missing activity or fabricate links.'}];
 const seen=new Set([features[0].key]);
 for(const row of facts){if(features.length>=limit)break;if(typeof row.key!=='string'||row.key.length>160||seen.has(row.key))continue;seen.add(row.key);
  const val=row.value;const value=(typeof val==='string'&&val.length<=512&&val.trim())||(typeof val==='number'&&Number.isFinite(val))?val:null;
  const source=['chain','derived','market','x','telegram'].includes(row.source)?row.source:'chain';const confidence=typeof row.confidence==='number'&&Number.isFinite(row.confidence)?Math.max(0,Math.min(row.confidence,1)):0;
  features.push({key:row.key,group:typeof row.group==='string'&&row.group.trim()?row.group.slice(0,160):'Blockchain',label:typeof row.label==='string'&&row.label.trim()?row.label.slice(0,160):row.key,value,numericValue:typeof value==='number'?value:null,source,confidence:value===null?0:confidence,observedAt:row.observedAt,missing:value===null||row.missing===true,...(typeof row.note==='string'?{note:row.note.slice(0,1000)}:{})});
 }
 // Structural compatibility intentionally represents no observed social graph, and marks all omitted coverage explicitly.
 const rawSummary={...input.rawSummary,chainTruncated:true,marketStale:input.rawSummary.marketAvailable!==true||input.rawSummary.marketStale===true};
 return {...input,snapshotId:input.snapshotId.slice(0,160),featureCount:features.length,missingFeatureCount:features.filter(f=>f.missing).length,features,rawSummary};
}
