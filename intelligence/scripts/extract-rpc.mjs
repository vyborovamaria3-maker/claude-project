import {isSolanaSignature} from "@claude-project/contracts";
import {isWalletCreator} from "../dist/wallet-research.js";

// https://github.com/pump-fun/pump-public-docs/blob/main/idl/pump.json
const pump="6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function readCreator(ix){
  if(typeof ix.data!=="string" || ix.data.length>1700)return null;
  let n=0n;
  for(const c of ix.data){
    const digit=alphabet.indexOf(c);
    if(digit<0)return null;
    n=n*58n+BigInt(digit);
  }
  if(ix.data.startsWith("1"))return null;
  const hex=n.toString(16);
  const data=Buffer.from(hex.length%2?"0"+hex:hex,"hex");
  const tag=data.subarray(0,8).toString("hex");
  const v2=tag==="d6904cec5f8b31b4";
  if(!v2 && tag!=="181ec828051c0777")return null;
  if(ix.accounts.length<(v2?16:14))return null;
  let pos=8;
  for(let i=0;i<3;i++){
    if(pos+4>data.length)return null;
    pos+=4+data.readUInt32LE(pos);
  }
  if(pos+32>data.length)return null;
  const bytes=data.subarray(pos,pos+32);
  let value=BigInt("0x"+bytes.toString("hex")),creator="";
  while(value){
    creator=alphabet[Number(value%58n)]+creator;
    value/=58n;
  }
  for(const b of bytes){
    if(b!==0)break;
    creator="1"+creator;
  }
  return {creator,user:ix.accounts[v2?5:7],instruction:v2?"create_v2":"create"};
}

export function verifyLaunch(l,tx){
  const fail=status=>({status,creator:null});
  const message=tx?.transaction?.message;
  if(!tx)return fail("unavailable");
  if(!Number.isSafeInteger(tx.slot) || tx.slot<=0 || tx.meta?.err!==null || !isSolanaSignature(l.signature) ||
    tx.transaction?.signatures?.[0]!==l.signature || tx.slot!==Number(l.slot) ||
    tx.blockTime!==l.created || !Array.isArray(message?.instructions) ||
    !Array.isArray(message.accountKeys))return fail("transaction_mismatch");
  const matches=message.instructions.filter(ix=>ix?.programId===pump &&
    Array.isArray(ix.accounts) && ix.accounts[0]===l.mint).map(readCreator).filter(Boolean);
  if(matches.length!==1)return fail("unsupported_or_ambiguous");
  const {creator,user,instruction}=matches[0];
  const signers=new Set(message.accountKeys.filter(a=>a?.signer===true).map(a=>a.pubkey));
  if(!signers.has(l.mint) || !signers.has(user) || !isWalletCreator(user) ||
    !isWalletCreator(creator) || creator===l.mint || creator===pump)return fail("invalid_identity");
  if(isWalletCreator(l.creator) && l.creator!==creator)return fail("creator_conflict");
  return {status:"verified_instruction",creator,user,instruction,creatorSigned:signers.has(creator)};
}

async function batch(calls,key,request){
  let response;
  try{
    response=await request("https://extract.cash/rpc",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(30000),
      headers:{"X-API-Key":key,"Content-Type":"application/json"},
      body:JSON.stringify(calls.map((c,i)=>({...c,jsonrpc:"2.0",id:i+1})))
    });
  }catch(error){
    if(error.name==="TimeoutError")return calls.map(()=>({status:"rpc_timeout"}));
    throw error;
  }
  if([502,503,504].includes(response.status))
    return calls.map(()=>({status:"gateway_error",code:response.status}));
  if(!response.ok)throw Error("extract_http_"+response.status);
  const rows=await response.json();
  const results=new Map();
  if(!Array.isArray(rows))throw Error("rpc_invalid_batch");
  for(const row of rows){
    if(row.jsonrpc!=="2.0" || !Number.isInteger(row.id) || row.id<1 ||
       row.id>calls.length || results.has(row.id))throw Error("rpc_invalid_id");
    results.set(row.id,row.error
      ? {status:"rpc_error",code:Number.isInteger(row.error.code)?row.error.code:null}
      : Object.hasOwn(row,"result")?{result:row.result}:{status:"malformed_response"});
  }
  return calls.map((_,i)=>results.get(i+1)??{status:"missing_response"});
}

export async function inspectLaunches(launches,key,request=fetch){
  if(launches.length>600 || launches.some(l=>!isSolanaSignature(l.signature)))
    throw Error("invalid_launch_batch");
  const audit=[];
  for(let i=0;i<launches.length;i+=10){
    const page=launches.slice(i,i+10);
    const results=await batch(page.map(l=>({method:"getTransaction",params:[l.signature,
      {encoding:"jsonParsed",commitment:"finalized",maxSupportedTransactionVersion:1}]})),key,request);
    page.forEach((l,j)=>{
      const reply=results[j];
      const identity=reply.status?{...reply,creator:null}:verifyLaunch(l,reply.result);
      audit.push({mint:l.mint,signature:l.signature,slot:Number(l.slot),created:l.created,
        sqlCreator:l.creator,...identity});
    });
  }
  // Anchor history only on a transaction signed by the declared creator.
  const selected=audit.flatMap((a,i)=>a.creatorSigned?[i]:[]).slice(0,10);
  if(selected.length){
    const pages=await batch(selected.map(i=>({method:"getSignaturesForAddress",
      params:[audit[i].creator,{before:audit[i].signature,limit:20,commitment:"finalized"}]})),key,request);
    selected.forEach((i,j)=>{
      const l=launches[i],rows=pages[j].result;
      if(!Array.isArray(rows) || rows.length>20){
        audit[i].historyStatus=pages[j].status??"unavailable";
        return;
      }
      const valid=new Map();
      for(const row of rows){
        if(!row || row.err!==null || !isSolanaSignature(row.signature) || row.signature===l.signature ||
          !Number.isSafeInteger(row.slot) || row.slot<=0 || row.slot>=Number(l.slot) ||
          !Number.isSafeInteger(row.blockTime) || row.blockTime<=0 || row.blockTime>=l.created)continue;
        valid.set(row.signature,{signature:row.signature,slot:row.slot,at:row.blockTime});
      }
      audit[i].history={returned:rows.length,complete:false,priorSuccessful:[...valid.values()]};
    });
  }
  return audit;
}


export function rpcCoverage(audit){
  const signed=audit.filter(a=>a.creatorSigned);
  const history=signed.filter(a=>a.history);
  const statuses={};
  for(const a of audit)statuses[a.status]=(statuses[a.status]??0)+1;
  const creators=new Map();
  for(const a of signed)creators.set(a.creator,(creators.get(a.creator)??0)+1);
  const repeats=[...creators.values()].filter(count=>count>1);
  const prior=history.flatMap(a=>a.history.priorSuccessful);
  return {statuses,signedLaunches:signed.length,
    distinctSignedCreators:creators.size,repeatCreators:repeats.length,
    launchesByRepeatCreators:repeats.reduce((n,count)=>n+count,0),
    historyPages:history.length,
    historyRows:history.reduce((n,a)=>n+a.history.returned,0),
    priorSuccessfulRows:prior.length,distinctPriorSignatures:new Set(prior.map(r=>r.signature)).size};
}
