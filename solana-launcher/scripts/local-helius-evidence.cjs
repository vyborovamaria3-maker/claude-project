"use strict";
const ADDRESS=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, SIG=/^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const SOL="So11111111111111111111111111111111111111112";
const positive=n=>typeof n==="number"&&Number.isFinite(n)&&n>0;
const validUnits=(raw,dec,n)=>typeof raw==="string"&&/^[1-9]\d{0,19}$/.test(raw)
 &&BigInt(raw)<=18446744073709551615n&&Number.isSafeInteger(dec)&&dec>=0&&dec<=18
 &&positive(n)&&n===Number(raw)/10**dec;
function confirmedSwap(t,tx,mint){
 if(!t||!tx||!ADDRESS.test(mint)||t.signature!==tx.signature||!SIG.test(t.signature)||!ADDRESS.test(t.trader)||
  !ADDRESS.test(t.quoteMint)||t.quoteMint===mint||!Number.isSafeInteger(t.timestamp)||t.timestamp<0||
  t.timestamp!==tx.timestamp||!["buy","sell"].includes(t.type)||
  !validUnits(t.baseAmountRaw,t.baseDecimals,t.amountTokens)||!validUnits(t.quoteAmountRaw,t.quoteDecimals,t.quoteAmount))return null;
 const isSol=t.quoteMint===SOL,price=t.quoteAmount/t.amountTokens;
 if(!positive(price)||(isSol&&(t.quoteDecimals!==9||!positive(t.amountSol)||!positive(t.priceSol)||t.amountSol!==t.quoteAmount)))return null;
 if(!["alchemy","pump_amm_exact_event_settlement"].includes(t.source))return null;
 return {status:isSol?"verified_sol_swap":"verified_other_quote_swap",signature:t.signature,trader:t.trader,
 timestamp:t.timestamp,slot:Number.isSafeInteger(tx.slot)&&tx.slot>=0?tx.slot:null,side:t.type,
 baseMint:mint,baseAmount:t.amountTokens,baseAmountRaw:t.baseAmountRaw,baseDecimals:t.baseDecimals,
 quoteMint:t.quoteMint,quoteAmount:t.quoteAmount,quoteAmountRaw:t.quoteAmountRaw,quoteDecimals:t.quoteDecimals,
 priceInQuote:price,source:t.source==="pump_amm_exact_event_settlement"?"pump_amm_exact_event_settlement":"pump_bonding_curve_settlement"};
}

// Scope is one configured read-only provider bridge in one launcher process. Cache contains only public
// evidence/continuation, never access tokens or account data. Discard failed, canceled, and expired work.
// An aborting follower cannot cancel a different subscriber, and the final subscriber cancels the read.
function createPageCache({ttlMs=30000,maxEntries=32,maxPending=4,clock=Date.now}={}){
 const completed=new Map(),pending=new Map();
 function read(key,loader,signal){
  if(signal?.aborted)return Promise.reject(signal.reason||Error("request_aborted"));
  const now=clock();for(const [k,v] of completed)if(v.until<=now)completed.delete(k);
  const old=completed.get(key);if(old)return Promise.resolve({value:old.value,state:"hit"});
  let entry=pending.get(key);const state=entry?"joined":"miss";
  if(!entry){
   if(pending.size>=maxPending)return Promise.reject(Error("local_preview_capacity"));
   const controller=new AbortController();entry={controller,waiters:0,settled:false,promise:null};pending.set(key,entry);
   entry.promise=Promise.resolve().then(()=>{controller.signal.throwIfAborted();return loader(controller.signal)}).then(value=>{
    if(!controller.signal.aborted){
     if(completed.size>=maxEntries)completed.delete(completed.keys().next().value);
     completed.set(key,{value,until:clock()+ttlMs});
    }return value;
   }).finally(()=>{entry.settled=true;if(pending.get(key)===entry)pending.delete(key)});
  }
  entry.waiters++;
  return new Promise((resolve,reject)=>{
   let done=false;
   const finish=fn=>v=>{if(done)return;done=true;signal?.removeEventListener("abort",onAbort);entry.waiters--;fn(v);
    if(!entry.settled&&entry.waiters===0){entry.controller.abort(Error("all_preview_readers_left"));if(pending.get(key)===entry)pending.delete(key);}
   };
   const end=finish(resolve),fail=finish(reject),onAbort=()=>fail(signal.reason||Error("request_aborted"));
   signal?.addEventListener("abort",onAbort,{once:true});entry.promise.then(value=>end({value,state}),fail);if(signal?.aborted)onAbort();
  });
 }
 return {read};
}
module.exports={confirmedSwap,createPageCache};
