/**
 * Bounded, local-only DEV evidence reader. Existing finalized Alchemy raw archive
 * (chain_seed_events), not legacy derived "trader"/funding labels. No writes/RPC.
 * The recorded transaction alone proves a fact, not complete history or intent.
 */
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { normalizeFullTransaction } from "../../scripts/blockchain-alchemy-provider.cjs";
import { decodePumpSwap } from "../../scripts/blockchain-pump-swap-decoder.cjs";
import { decodePumpAmmSwap } from "../../scripts/local-pump-amm-evidence.cjs";

export type ContextDb = {
  prepare(sql: string): {
    all(...params: (number|string|null)[]): unknown[];
    get(...params: (number|string|null)[]): unknown;
  };
};
export type LaunchContextBudget = { remaining: number; remainingBytes?: number };
type TradeObservation = { wallet:string; signature:string; atMs:number };
type FundingObservation = { from:string; to:string; signature:string; atMs:number; amountSol:number; mint:string };
export type LaunchContext = {
  buys: TradeObservation[];
  sells: TradeObservation[];
  funding: FundingObservation[];
  priorMarketVolumeUsd: number | null;
  earlyWindowComplete: boolean;
  capped: boolean;
};

const DAY_MS=86_400_000;
const SURVIVAL_WINDOW_MS=3*60*60*1000;
const ROW_BYTES=512*1024;
const MAX_ROWS=160;
const MAX_BYTES=8*1024*1024;
const SYSTEM="11111111111111111111111111111111";
const B58="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const EMPTY=():LaunchContext=>({
  buys:[], sells:[], funding:[], priorMarketVolumeUsd:null,
  // No current archive provides complete signed swap coverage for all venues.
  // Never infer absence of a developer sale from a bounded sample.
  earlyWindowComplete:false,capped:false
});
function encodedSize(input: unknown, size:number):input is string {
  if(typeof input!=="string"||input.length<size||input.length>Math.ceil(size*1.38))return false;
  let n=0n; let zeros=0;
  while(input[zeros]==="1")zeros++;
  for(const char of input){const digit=B58.indexOf(char);if(digit<0)return false;n=n*58n+BigInt(digit);}
  const bytes=n===0n?0:Math.ceil(n.toString(16).length/2);
  return zeros+bytes===size;
}
const isAddress=(x:unknown):x is string=>encodedSize(x,32);
const isSignature=(x:unknown):x is string=>encodedSize(x,64);
type Rec=Record<string,unknown>;
const obj=(x:unknown):Rec|null=>x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Rec:null;
const list=(x:unknown):unknown[]=>Array.isArray(x)?x:[];
const integer=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x);
type EvidenceRow={kind:string;address:string;signature:string;block_time:number;slot:number;payload_bytes:number;payload_hash:string|null};
type ReadTx={ signature:string;atMs:number;raw:Rec;signers:Set<string>;hash:string };
function validRow(data:unknown): data is EvidenceRow {
  const r=obj(data);
  return !!r&&typeof r.kind==="string"&&isAddress(r.address)&&isSignature(r.signature)
    &&integer(r.block_time)&&r.block_time>0&&integer(r.slot)&&r.slot>=0
    &&integer(r.payload_bytes)&&r.payload_bytes>0&&r.payload_bytes<=ROW_BYTES
    &&(r.payload_hash===null||typeof r.payload_hash==="string"&&/^[a-f0-9]{64}$/.test(r.payload_hash));
}
function safeBudget(b:LaunchContextBudget):void {
  b.remaining=integer(b.remaining)?Math.max(0,Math.min(MAX_ROWS,b.remaining)):0;
  b.remainingBytes=integer(b.remainingBytes)?Math.max(0,Math.min(MAX_BYTES,b.remainingBytes)):b.remainingBytes===undefined?MAX_BYTES:0;
}
function readTx(db:ContextDb,r:EvidenceRow,budget:LaunchContextBudget): ReadTx|null {
  if (r.payload_bytes>budget.remainingBytes!)return null;
  budget.remainingBytes!-=r.payload_bytes;
  const row=obj(db.prepare("SELECT payload_gzip FROM chain_seed_events WHERE kind=? AND address=? AND signature=? AND payload_bytes=? AND payload_hash IS ? AND slot=? AND block_time=? AND length(payload_gzip)<=?")
    .get(r.kind,r.address,r.signature,r.payload_bytes,r.payload_hash??null,r.slot,r.block_time,ROW_BYTES));
  if(!row||!(row.payload_gzip instanceof Uint8Array))return null;
  const unpacked=gunzipSync(row.payload_gzip,{maxOutputLength:Math.min(ROW_BYTES,r.payload_bytes)});
  if(unpacked.length!==r.payload_bytes)return null;
  if(r.payload_hash!==null&&createHash("sha256").update(unpacked).digest("hex")!==r.payload_hash)return null;
  const cached=obj(JSON.parse(unpacked.toString("utf8")));
  // Only raw provider archive entries. Helius enhanced rows do not expose
  // signer account flags. Legacy finalized Alchemy signature loader may lack
  // payload_hash; exact raw signature+timestamp+slot still required.
  if(!cached||cached.source!=="alchemy"||cached.provider!=="alchemy"||cached.signature!==r.signature
      ||cached.timestamp!==r.block_time||cached.slot!==r.slot||cached.transactionError!==null)return null;
  const raw=obj(cached.raw), meta=obj(raw?.meta), trx=obj(raw?.transaction), msg=obj(trx?.message);
  if(!raw||meta?.err!==null||raw.blockTime!==r.block_time||raw.slot!==r.slot||list(trx?.signatures)[0]!==r.signature
      ||!msg||!Array.isArray(msg.accountKeys)||!Array.isArray(msg.instructions))return null;
  // Bound parser complexity on retained evidence. Oversized or unsupported layouts are unknown.
  const groups=list(meta.innerInstructions);
  if(msg.accountKeys.length>128||msg.instructions.length>64||list(meta.logMessages).length>384||
      list(meta.preTokenBalances).length>128||list(meta.postTokenBalances).length>128||groups.length>64||
      groups.some(g=>list(obj(g)?.instructions).length>96)||
      groups.reduce((sum:number,g)=>sum+list(obj(g)?.instructions).length,0)>192)return null;
  const signers=new Set(list(msg.accountKeys).flatMap(k=>{const key=obj(k);return key?.signer===true&&isAddress(key.pubkey)?[key.pubkey]:[];}));
  if(!signers.size)return null;
  return {signature:r.signature,atMs:r.block_time*1000,raw,signers,
    hash:createHash("sha256").update(JSON.stringify(raw)).digest("hex")};
}
function signedSwap(t:ReadTx,mint:string):{wallet:string;signature:string;atMs:number;side:"buy"|"sell"}|null {
  // Rebuild deltas from raw evidence, not the cached normalized transaction.
  // The provider module exposes a pure parser; do not instantiate its network client.
  const norm=normalizeFullTransaction(t.raw);
  if(!norm||norm.signature!==t.signature)return null;
  const direct=decodePumpSwap(norm,mint);
  const amm=decodePumpAmmSwap(norm,mint);
  if(!!direct===!!amm)return null; // ambiguous duplicate or unsupported route
  const side=direct?.type??amm?.type, wallet=direct?.trader??amm?.trader, amount=direct?.amountTokens??amm?.amountTokens;
  if(!isAddress(wallet)||!t.signers.has(wallet)||(side!=="buy"&&side!=="sell")||typeof amount!=="number"||!Number.isFinite(amount)||amount<=0)return null;
  // Custodial beneficiaries, forwarded recipients and other inferred identities
  // do not pass merely because a different token owner signed the transaction.
  if(direct&&("custodyOwner" in direct||"executedBy" in direct||"fundedBy" in direct))return null;
  const deltas=list(norm.tokenBalanceDeltas).map(obj).filter(d=>d?.mint===mint&&d.owner===wallet);
  if(deltas.length!==1)return null;
  const d=deltas[0];
  if(typeof d?.deltaRaw!=="string"||!/^[-]?\d{1,40}$/.test(d.deltaRaw))return null;
  const delta=BigInt(d.deltaRaw);
  if(side==="buy"?delta<=0n:delta>=0n)return null;
  // Compare exact owner balance movement to the amount decoded from the program
  // event/settlement. Floating point is only checked within its rounding margin.
  if(!integer(d.decimals)||d.decimals<0||d.decimals>18)return null;
  const moved=Math.abs(Number(delta))/10**d.decimals;
  if(!Number.isFinite(moved)||Math.abs(moved-amount)>Math.max(Math.abs(amount),Math.abs(moved))*1e-12)return null;
  return {wallet,signature:t.signature,atMs:t.atMs,side};
}
function fundingTransfers(t:ReadTx,creator:string,mint:string):FundingObservation[] {
  const msg=obj(obj(t.raw.transaction)?.message);
  const instructions=list(msg?.instructions);
  if(!list(msg?.accountKeys).some(k=>obj(k)?.pubkey===creator||k===creator))return [];
  const amounts=new Map<string,bigint>();
  // Only genuine signed top-level system transfers. CPI, rent refunds,
  // transferWithSeed, inferred balance deltas and token transfers are excluded.
  for(const entry of instructions){
    const ix=obj(entry), p=obj(ix?.parsed), info=obj(p?.info);
    if(ix?.programId!==SYSTEM||p?.type!=="transfer"||!isAddress(info?.source)||info.source===creator
      ||info.destination!==creator||!t.signers.has(info.source)||!integer(info.lamports)||info.lamports<=0)continue;
    amounts.set(info.source,(amounts.get(info.source)??0n)+BigInt(info.lamports));
  }
  return [...amounts.entries()].filter(([,n])=>n<=BigInt(Number.MAX_SAFE_INTEGER)).map(([from,n])=>({
    from,to:creator,signature:t.signature,atMs:t.atMs,amountSol:Number(n)/1e9,mint
  }));
}
/** The cutoff governs observed chain event time. The prelaunch funding window
 * is one day; a received transfer is not proof of earmarking or ownership.
 * Trades are an observed sample through 24h and +24…27h activity, not the full launch tape.
 */
export function readLaunchContext(
  db:ContextDb,mint:string,creator:string,createdAtMs:number,cutoffMs:number,
  budget:LaunchContextBudget={remaining:56,remainingBytes:2*1024*1024}
):LaunchContext {
  const result=EMPTY();
  if(!isAddress(mint)||!isAddress(creator)||!integer(createdAtMs)||createdAtMs<=DAY_MS||
      !integer(cutoffMs)||cutoffMs<createdAtMs)return result;
  safeBudget(budget);
  if(budget.remaining<1||!budget.remainingBytes){result.capped=true;return result;}
  const launchSec=Math.ceil(createdAtMs/1000);
  const lastSec=Math.floor(Math.min(cutoffMs,createdAtMs+DAY_MS)/1000);
  const survivalLastSec=Math.floor(Math.min(cutoffMs,createdAtMs+DAY_MS+SURVIVAL_WINDOW_MS)/1000);
  const fromSec=Math.ceil((createdAtMs-DAY_MS)/1000);
  const fundingLastSec=Math.ceil(createdAtMs/1000)-1;
  const seen=new Map<string,ReadTx>(); const conflicting=new Set<string>();
  const collect=(kind:"token"|"wallet"|"creator",address:string,lo:number,hi:number,cap:number,latestFirst=false)=>{
    if(lo>hi)return;
    const take=Math.min(cap,budget.remaining);
    if(take<1||!budget.remainingBytes){result.capped=true;return;}
    // Require the documented collector time index; do not fall back to an
    // unbounded archive scan on a missing or obsolete schema.
    const rows=db.prepare("SELECT kind,address,signature,block_time,slot,payload_bytes,payload_hash FROM chain_seed_events INDEXED BY idx_chain_seed_events_latest WHERE kind=? AND address=? AND block_time>=? AND block_time<=? ORDER BY block_time "+(latestFirst?"DESC":"ASC")+" LIMIT ?")
      .all(kind,address,lo,hi,take+1);
    result.capped ||= rows.length>take;
    for(const row of rows.slice(0,take)){
      budget.remaining--;
      if(!validRow(row)||row.kind!==kind||row.address!==address||row.block_time<lo||row.block_time>hi)continue;
      if(row.payload_bytes>budget.remainingBytes!){result.capped=true;continue;}
      let tx:ReadTx|null=null;
      try{tx=readTx(db,row,budget);}catch{/* corrupt/unrecognized payload => unknown */}
      if(!tx)continue;
      const prior=seen.get(tx.signature);
      if(prior&&prior.hash!==tx.hash){conflicting.add(tx.signature);seen.delete(tx.signature);}
      if(!conflicting.has(tx.signature))seen.set(tx.signature,tx);
    }
  };
  try{
    // Wallet/creator archive is essential for DEV-specific movement; token
    // archive may contain repeated public buyers, but misses some swap paths.
    collect("wallet",creator,launchSec,lastSec,8);
    collect("creator",creator,launchSec,lastSec,8);
    collect("token",mint,launchSec,lastSec,16);
    collect("wallet",creator,fromSec,fundingLastSec,4,true);
    collect("creator",creator,fromSec,fundingLastSec,4,true);
    // Do not mistake an earlier capped query for coverage of the +24h target.
    // A separate indexed trailing window allows a positive activity observation.
    collect("token",mint,lastSec+1,survivalLastSec,4);
    collect("wallet",creator,lastSec+1,survivalLastSec,3);
    collect("creator",creator,lastSec+1,survivalLastSec,3);
  }catch{/* table/index not installed, old schema or DB busy => no further reads */}
  for(const tx of [...seen.values()].sort((a,b)=>a.atMs-b.atMs||a.signature.localeCompare(b.signature))){
    if(tx.atMs>=createdAtMs&&tx.atMs<=Math.min(cutoffMs,createdAtMs+DAY_MS+SURVIVAL_WINDOW_MS)){
      try{
        const trade=signedSwap(tx,mint);
        if(trade){const row={wallet:trade.wallet,signature:trade.signature,atMs:trade.atMs};
          (trade.side==="buy"?result.buys:result.sells).push(row);}
      }catch{/* decoder cannot prove this route */}
    } else if (tx.atMs>=createdAtMs-DAY_MS&&tx.atMs<createdAtMs){
      result.funding.push(...fundingTransfers(tx,creator,mint));
    }
  }
  // Existing DEV forensics' nearest launch-day volume can be after launch
  // and has no timestamped source snapshot. It cannot be used as prior volume.
  return result;
}
