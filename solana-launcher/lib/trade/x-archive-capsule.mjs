// Metadata-only; shared verbatim by the launcher (source) and bounded model adapter (consumer).
// No network, free-form text, private identifiers, or synthetic graph nodes/edges here.
const prefix = "x.archive.";
export const X_ARCHIVE_FEATURE_PREFIX=prefix, X_ARCHIVE_MAX_RECEIPTS=3;
const source="local_x_collector_archive",scopeKey=prefix+"scope",limit=X_ARCHIVE_MAX_RECEIPTS;
const allowedLevels=new Set(["exact","confirmed","probable","uncertain","unknown"]);
const allowedMethods=new Set(["mint_literal","task_context","other"]);
const publicId=id=>typeof id==="string"&&/^[1-9][0-9]{0,23}$/.test(id);
const scoreOK=n=>n===null||(typeof n==="number"&&Number.isFinite(n)&&n>=0&&n<=1);
const sameKeys=(o,keys)=>!!o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).sort().join("|")===keys.slice().sort().join("|");
function kind(method,level,score) {
  // Collector currently grants literal only on matcher evidence: exact known address in the source text.
  if(method==="mint_literal"&&level==="exact"&&score===1)return "archive_literal";
  if(method==="task_context"&&level==="probable")return "context_only";
  return "unverified_link";
}
export const classifyXArchiveRow=row=>kind(row?.matchMethod,row?.matchLevel,row?.confidence);
const validTime=n=>Number.isSafeInteger(n)&&n>=1_000_000_000_000&&n<4_102_444_800_000;
const scope=(state,n,truncated)=>({source,state,live:false,complete:false,allXCoverage:"unknown",sampleCount:n,truncated,meaning:"Archive links only; task context is not a literal mention. Scores are heuristic, not probabilities."});
export function projectArchive(value,mint) {
  if(typeof mint!=="string"||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint))throw Error("invalid_mint");
  if(value===null)return {scope:scope("unavailable",null,null),readAt:null,links:[]};
  if(!value||!validTime(value.fetchedAt)||value.version!==1||value.mint!==mint||value.provenance!==source||value.live!==false||value.complete!==false||
     value.riskClassificationAvailable!==false||!Array.isArray(value.records)||value.records.length>limit||
     value.records.length!==value.sampleCount||typeof value.truncated!=="boolean"||
     (!value.sampleCount&&value.truncated))throw Error("invalid_archive");
  const seen=new Set(), links=value.records.map(r=>{
    if(!r||!publicId(r.id)||seen.has(r.id)||r.publicUrl!=="https://x.com/i/web/status/"+r.id||!scoreOK(r.confidence))throw Error("invalid_archive_row");
    seen.add(r.id);
    const method=allowedMethods.has(r.matchMethod)?r.matchMethod:"other",level=allowedLevels.has(r.matchLevel)?r.matchLevel:"unknown";
    return {id:r.id,url:r.publicUrl,postedAt:validTime(r.postedAt)?r.postedAt:null,kind:kind(method,level,r.confidence),method,level,score:r.confidence};
  });
  return {scope:scope(links.length?"sample":"empty",links.length,value.truncated),readAt:value.fetchedAt,links};
}
// This separate projection is the ONLY part suitable for an external model.
// URLs, ids, heuristic scores, handles, and source text never leave in this projection.
export function archiveModelFacts(capsule) {
  const {scope:s,links}=capsule;
  if(!sameKeys(s,Object.keys(scope("empty",0,false)))||s.source!==source||s.live!==false||s.complete!==false||s.allXCoverage!=="unknown"||s.meaning!==scope("empty",0,false).meaning||
     !["empty","unavailable","sample"].includes(s.state)||s.state==="unavailable"&&(s.sampleCount!==null||s.truncated!==null)||
     s.state==="empty"&&(s.sampleCount!==0||s.truncated!==false)||
     s.state==="sample"&&(!Number.isSafeInteger(s.sampleCount)||s.sampleCount<1||s.sampleCount>limit||typeof s.truncated!=="boolean")||
     (s.state==="unavailable"?capsule.readAt!==null:!validTime(capsule.readAt))||!Array.isArray(links)||links.length!==(s.sampleCount??0))throw Error("invalid_x_archive_metadata");
  const distinct=new Set(),counts={archiveLiteral:0,contextOnly:0,unverified:0};
  for(const item of links){
    if(!sameKeys(item,["id","url","postedAt","kind","method","level","score"])||!publicId(item.id)||distinct.has(item.id)||item.url!=="https://x.com/i/web/status/"+item.id||
       (item.postedAt!==null&&!validTime(item.postedAt))||!allowedMethods.has(item.method)||!allowedLevels.has(item.level)||!scoreOK(item.score)||item.kind!==kind(item.method,item.level,item.score))throw Error("invalid_x_archive_metadata");
    distinct.add(item.id);counts[item.kind==="archive_literal"?"archiveLiteral":item.kind==="context_only"?"contextOnly":"unverified"]++;
  }
  return {source,scope:"archive_only",state:s.state,live:false,complete:false,allXCoverage:"unknown",truncated:s.truncated,
    archiveLiteral:s.state==="unavailable"?null:counts.archiveLiteral,
    contextOnly:s.state==="unavailable"?null:counts.contextOnly,
    unverified:s.state==="unavailable"?null:counts.unverified};
}
function validFacts(v) {
  if(!sameKeys(v,["source","scope","state","live","complete","allXCoverage","truncated","archiveLiteral","contextOnly","unverified"])||v.source!==source||v.scope!=="archive_only"||v.live!==false||v.complete!==false||v.allXCoverage!=="unknown")return false;
  const counts=[v.archiveLiteral,v.contextOnly,v.unverified];
  if(v.state==="unavailable")return v.truncated===null&&counts.every(c=>c===null);
  if(!counts.every(c=>Number.isSafeInteger(c)&&c>=0&&c<=limit))return false;
  const n=counts.reduce((a,b)=>a+b,0);
  return v.state==="empty"?n===0&&v.truncated===false:v.state==="sample"&&n>0&&n<=limit&&typeof v.truncated==="boolean";
}
// Optional single provenance feature for the established model schema. No links and no score-based ranking.
export function archiveFeatures(capsule,observedAt) {
  return [{key:scopeKey,group:"X archive metadata",label:"Partial archive scope; not current X",value:JSON.stringify(archiveModelFacts(capsule)),numericValue:null,source:"x",confidence:1,observedAt,missing:false,
    note:"Archive receipt counts only. No live search. contextOnly is a heuristic task association, not a literal mention. Unavailable is unknown, not zero."}];
}
export function readArchiveFeatures(features) {
  if(!Array.isArray(features))return null;
  const rows=features.filter(v=>typeof v?.key==="string"&&v.key.startsWith(prefix));
  if(!rows.length)return null;
  const r=rows[0];if(rows.length!==1||r.key!==scopeKey||r.source!=="x"||r.missing!==false||r.confidence!==1||typeof r.value!=="string"||r.value.length>512)throw Error("invalid_x_archive_metadata");
  const f=JSON.parse(r.value);if(!validFacts(f))throw Error("invalid_x_archive_metadata");return f;
}
