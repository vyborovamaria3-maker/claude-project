import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { extractPumpFunLaunches } from '../../scripts/blockchain-pumpfun-discovery.cjs';
import type { Link } from './dev-dossier-model';

type Row = Record<string,unknown>;
export type LocalDb = { prepare(sql:string): {all(...params:(string|number|null)[]): unknown[];get(...params:(string|number|null)[]):unknown} };
export type Budget={remaining:number;remainingBytes:number};
const PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const ALPHABET='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
// Exact decoded length. Do not equate any alphabetic 32–44-character string with a mint.
export function isBase58Bytes(v:unknown,bytes:number):v is string{
  if(typeof v!=='string'||v.length<bytes||v.length>Math.ceil(bytes*1.37))return false;
  let n=0n;for(const c of v){const d=ALPHABET.indexOf(c);if(d<0)return false;n=n*58n+BigInt(d);}
  let length=0;while(n>0n){length++;n>>=8n;}
  for(const c of v){if(c!=='1')break;length++;}return length===bytes;
}
export function epochMs(t:unknown, cutoff:number, unit:'ms'|'sec'):number|null {
  if(typeof t!=='number'||!Number.isSafeInteger(t)||t<=0)return null;
  const n=unit==='sec'?t*1000:t;
  // Prevent a seconds/milliseconds confusion from becoming a January 1970 launch.
  return Number.isSafeInteger(n)&&n>=Date.UTC(2020,0,1)&&n<=cutoff?n:null;
}
export function dict(v:unknown):Row|null{return v&&typeof v==='object'&&!Array.isArray(v)?v as Row:null;}
export function object(s:unknown):Row|null{
  if(typeof s!=='string'||s.length>8192)return null;try{return dict(JSON.parse(s));}catch{return null;}
}
export function chooseLink(list:Link[],mint:string):Link|null{
  const c=list.filter(x=>x.mint===mint&&isBase58Bytes(x.creator,32));
  const strong=c.filter(x=>x.evidence==='verified'&&isBase58Bytes(x.reference,64));
  if(strong.length){
    const first=strong[0];
    const dates=new Set(strong.map(x=>x.createdAtMs).filter(x=>x!=null));
    if(strong.some(x=>x.creator!==first.creator||x.reference!==first.reference)||dates.size>1)return null;
    return strong.find(x=>x.createdAtMs!=null)??first;
  }
  if(!c.length||c.some(x=>x.creator!==c[0].creator))return null;
  return c.find(x=>x.evidence==='observed')??c[0];
}
// Only a previously captured, *currently matching* receipt can validate an index projection.
// Never infer creator from enhanced fallback account indexes, owner, user, a fee payer or first trader.
export function fromReceipt(raw:Row,mint:string,expectedCreator:string|null,source:string|null,observed:number|null,now:number):Link|null{
  const sig=raw.signature;if(!isBase58Bytes(sig,64)||raw.transactionError!=null||raw.error!=null)return null;
  const info=(list:unknown):Row[]=>Array.isArray(list)? list.map(dict).filter((x):x is Row=>x!==null):[];
  if(source==='alchemy_raw_pump_fun_create_v2_and_event'||(source==null&&!!dict(raw.raw))){
    const provider=raw.sourceProvider??raw.source;if(provider!=='alchemy'&&provider!=='ALCHEMY')return null;
    const canonical=dict(raw.raw);if(!canonical)return null;
    const meta=dict(canonical.meta);
    if(!meta||meta.err!==null)return null;
    const signatures=dict(canonical.transaction)?.signatures;
    if(!Array.isArray(signatures)||signatures[0]!==sig)return null;
    if(raw.slot!=null&&canonical.slot!=null&&raw.slot!==canonical.slot)return null;
    const chainTime=epochMs(canonical.blockTime,now,'sec');
    const envelopeTime=epochMs(raw.timestamp,now,'sec');
    const createdAtMs=chainTime!=null&&envelopeTime!=null&&chainTime!==envelopeTime?null:chainTime;
    const parsed=extractPumpFunLaunches([raw]) as Array<{creator:string;mint:string;signature:string;evidenceSource:string;evidence?:{eventCreator?:string}}>;
    const matches=parsed.filter(x=>x.evidenceSource==='alchemy_raw_pump_fun_create_v2_and_event'&&x.mint===mint&&x.signature===sig&&
      x.evidence?.eventCreator===x.creator&&isBase58Bytes(x.creator,32)&&(expectedCreator==null||x.creator===expectedCreator));
    if(matches.length!==1)return null;
    return {mint,creator:matches[0].creator,evidence:'verified',reference:sig,createdAtMs,observedAtMs:observed,source:'Alchemy · decoded Pump.fun create_v2 + CreateEvent'};
  }
  if(source!=null&&source!=='helius_enhanced_pump_fun_create_instruction')return null;
  if(raw.source!=='PUMP_FUN'||!['CREATE','TOKEN_MINT'].includes(String(raw.type))||raw.transactionError!==null)return null;
  // Check original parsed named fields (not the legacy projected account indices).
  const xs=info(raw.instructions).flatMap(x=>[x,...info(x.innerInstructions)]),created=new Set<string>();
  for(const x of xs){const parsed=dict(x.parsed), fields=dict(parsed?.info);
    const name=String(parsed?.type??x.instructionName??x.name??'').toLowerCase().replace(/_/g,'');
    if(x.programId!==PUMP||!['create','createv2','createtoken'].includes(name)||!fields||!isBase58Bytes(fields.creator,32))continue;
    if((fields.mint??fields.tokenMint)===mint)created.add(fields.creator);
  }
  const owner=[...created][0];
  if(created.size!==1||(expectedCreator!=null&&owner!==expectedCreator))return null;
  return {mint,creator:owner,evidence:'verified',reference:sig,createdAtMs:epochMs(raw.timestamp,now,'sec'),observedAtMs:observed,source:'Helius · parsed Pump.fun create.creator + mint'};
}
// Enumerate only program-attributed creation candidates from a creator-target receipt.
// A transfer, fee-payer, token balance or metadata authority is never a candidate.
export function receiptMints(raw:Row):string[]{
  if(raw.transactionError!=null||raw.error!=null)return [];
  if(dict(raw.raw)&&(raw.sourceProvider==='alchemy'||raw.source==='alchemy')){
    const xs=extractPumpFunLaunches([raw]) as Array<{mint:string;evidenceSource:string}>;
    return [...new Set(xs.filter(x=>x.evidenceSource==='alchemy_raw_pump_fun_create_v2_and_event'&&isBase58Bytes(x.mint,32)).map(x=>x.mint))].slice(0,4);
  }
  if(raw.source!=='PUMP_FUN'||!['CREATE','TOKEN_MINT'].includes(String(raw.type))||!Array.isArray(raw.instructions))return [];
  const xs=raw.instructions.flatMap(v=>{const x=dict(v);return x?[x,...(Array.isArray(x.innerInstructions)?x.innerInstructions.map(dict).filter((z):z is Row=>z!=null):[])]:[];});
  return [...new Set(xs.filter(x=>x.programId===PUMP).map(x=>dict(dict(x.parsed)?.info)).filter(x=>x!=null)
    .map(x=>x.mint??x.tokenMint).filter((x):x is string=>isBase58Bytes(x,32)))].slice(0,4);
}
export function unpack(row:Row,budget:Budget,now:number):{raw:Row;observed:number|null}|null{
  if(budget.remaining<=0||budget.remainingBytes<=0)return null;
  budget.remaining--;
  const bytes=row.payload_bytes;
  if(typeof bytes!=='number'||!Number.isSafeInteger(bytes)||bytes<=0||bytes>256*1024)return null;
  if(bytes>budget.remainingBytes){budget.remainingBytes=0;return null;}budget.remainingBytes-=bytes;
  try{
    if(!(row.packed instanceof Uint8Array)||row.packed.byteLength>256*1024)return null;
    const decoded=gunzipSync(row.packed,{maxOutputLength:bytes});
    if(decoded.length!==bytes||typeof row.payload_hash!=='string'||createHash('sha256').update(decoded).digest('hex')!==row.payload_hash)return null;
    const result=dict(JSON.parse(decoded.toString('utf8')));
    // Require binding to the exact indexed signature, not a JSON payload merely claiming this role.
    if(!result||!isBase58Bytes(result.signature,64)||result.signature!==row.signature)return null;
    const canonical=dict(result.raw), slot=canonical?.slot??result.slot;
    if(row.slot!=null&&slot!=null&&row.slot!==slot)return null;
    const stored=epochMs(row.block_time,now,'sec'), actual=epochMs(canonical?.blockTime??result.timestamp,now,'sec');
    if(stored!=null&&actual!=null&&stored!==actual)return null;
    return {raw:result,observed:epochMs(row.observed_at,now,'ms')};
  }catch{return null;}
}
export const RECEIPT_COLS=`signature,slot,block_time,payload_hash,payload_bytes,observed_at,CASE WHEN payload_bytes BETWEEN 1 AND 262144 AND length(payload_gzip)<=262144 THEN payload_gzip END AS packed`;
export function portalEvent(row:Row,mint:string,now:number):Link|null{
  const p=object(row.js),creator=p?.creator??p?.traderPublicKey;
  if(!p||p.mint!==mint||row.mint!==mint||row.source!=='pumpportal'||row.kind!=='launch'||p.txType!==row.tx_type||
     !['create','create_v2'].includes(String(p.txType))||!isBase58Bytes(creator,32)||
     row.trader!==p.traderPublicKey||p.err!=null||p.error!=null||p.transactionError!=null)return null;
  const id=p.signature;
  const signed=isBase58Bytes(id,64)&&row.event_id==='launch:'+mint+':'+id+':'+String(p.txType);
  // A signed provider notice identifies an observation but is not independently decoded creator proof.
  // traderPublicKey may be the transaction initiator rather than the on-chain creator.
  return {mint,creator,evidence:'observed',reference:signed?id:null,createdAtMs:null,observedAtMs:epochMs(row.observed_at,now,'ms'),source:'PumpPortal · observed launch (not chain proof)',symbol:typeof p.symbol==='string'?p.symbol:null};
}
export function portalMigration(row:Row,mint:string,now:number){
  const p=object(row.js);
  if(!p||p.mint!==mint||row.mint!==mint||row.source!=='pumpportal'||row.kind!=='migration'||
    !['migrate','migration'].includes(String(p.txType))||row.tx_type!==p.txType||!isBase58Bytes(p.signature,64)||
    row.event_id!=='migration:'+mint+':'+p.signature+':'+p.txType||p.err!=null||p.error!=null||p.transactionError!=null)return null;
  const atMs=epochMs(p.blockTime,now,'sec'),observedAtMs=epochMs(row.observed_at,now,'ms');
  return atMs==null&&observedAtMs==null?null:{mint,atMs,observedAtMs,reference:p.signature};
}
