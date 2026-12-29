import {createHmac} from "node:crypto";
import {isLocalReadBridge,localMarket} from "@/scripts/local-token-evidence.cjs";
const TICKER=/^[A-Za-z0-9][A-Za-z0-9_]{1,14}$/;
type Market={pair?:{symbol?:unknown;pairAddress?:unknown};meta?:{source?:unknown;fetchedAt?:unknown;verifiedPairCount?:unknown;stale?:unknown}};
export function makeTickerProof(mint:string,market:unknown,key:string,now=Date.now(),purpose:"tg"|"x"="tg"):string|null{
 if(!key||key.length<16||typeof market!=="object"||market===null)return null;
 const v=market as Market,symbol=v.pair?.symbol,at=v.meta?.fetchedAt;
 if(typeof symbol!=="string"||!TICKER.test(symbol)||typeof at!=="number"||!Number.isSafeInteger(at)||at<now-60_000||at>now||
    v.meta?.source!=="dexscreener-most-liquid-solana-base-pair"||v.meta?.stale!==false||
    typeof v.meta.verifiedPairCount!=="number"||!Number.isSafeInteger(v.meta.verifiedPairCount)||v.meta.verifiedPairCount<1)return null;
 const body=`${purpose}-ticker-v1|${mint}|${symbol.toUpperCase()}|${at}`;
 return symbol.toUpperCase()+"."+at+"."+createHmac("sha256",key).update(body).digest("hex");
}
async function verifiedTickerProof(mint:string,signal:AbortSignal,key:string,purpose:"tg"|"x"):Promise<string|null>{
 // No client-supplied ticker. Only the existing exact-pair public market
 // adapter, whose requests are shared/capped. Never call Helius/tokenInfo here.
 if(!isLocalReadBridge()||!key||signal.aborted)return null;
 let timer:ReturnType<typeof setTimeout>|undefined;
 let abort:()=>void=()=>{};
 try{
  const result=await Promise.race([
   localMarket(mint).catch(()=>null),
   new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),3500); abort=()=>resolve(null);signal.addEventListener("abort",abort,{once:true});})
  ]);
  if(signal.aborted)return null;
  return makeTickerProof(mint,result,key,Date.now(),purpose);
 }finally{if(timer!==undefined)clearTimeout(timer);signal.removeEventListener("abort",abort);}
}


export const verifiedTelegramTickerProof=(mint:string,signal:AbortSignal)=>verifiedTickerProof(mint,signal,process.env.BACKEND_API_KEY||"","tg");
export const verifiedXPublicTickerProof=(mint:string,signal:AbortSignal)=>verifiedTickerProof(mint,signal,process.env.X_PUBLIC_TICKER_PROOF_KEY||"","x");
