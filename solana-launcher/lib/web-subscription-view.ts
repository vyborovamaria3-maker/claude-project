export const USDT="Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
export type Currency="SOL"|"USDT";
export type Settings={network:"solana";live_payments_enabled:boolean;monthly_price_sol:string;monthly_price_usdt:string;methods:Currency[];pending_order_id?:string|null};
export type Order={id:string;currency:Currency;total_amount:number|string;mint:string|null;network:"solana";live_payments_enabled:boolean;
  recipient_wallet:string|null;payment_reference:string|null;payment_url:string|null;status:string;expires_at:string;
  subscription_expires_at:string|null;access_days:number};
export const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADDRESS=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export function amount(n:number|string,c:Currency):string{
  if(typeof n==="number"&&(!Number.isSafeInteger(n)||n<=0))throw Error("Некорректная сумма счёта.");
  if(!/^\d{1,16}$/.test(String(n)))throw Error("Некорректная сумма счёта.");
  const a=BigInt(n);if(a<=0n||a>9007199254740991n)throw Error("Некорректная сумма счёта.");
  const k=c==="SOL"?9:6,s=10n**BigInt(k),r=(a%s).toString().padStart(k,"0").replace(/0+$/,"");
  return (a/s).toString()+(r?"."+r:"");
}
export function checkOrder(raw:Order):Order{
  if(!raw||!ID.test(raw.id)||!(raw.currency==="SOL"||raw.currency==="USDT")||raw.network!=="solana"||
     typeof raw.live_payments_enabled!=="boolean"||
     (raw.currency==="SOL"?raw.mint!==null:raw.mint!==USDT)||raw.access_days!==30||
     !["pending","paid","expired","cancelled","reconciliation_required"].includes(raw.status)||
     !Number.isFinite(Date.parse(raw.expires_at)))throw Error("Ответ по счёту не прошёл проверку.");
  amount(raw.total_amount,raw.currency);
  return raw;
}
export function walletLink(o:Order,now=Date.now()):string|null{
  if(!o.live_payments_enabled||o.status!=="pending"||Date.parse(o.expires_at)<=now||
    !o.recipient_wallet||!ADDRESS.test(o.recipient_wallet)||!o.payment_reference||!ADDRESS.test(o.payment_reference)||!o.payment_url)return null;
  try{
    const u=new URL(o.payment_url),p=u.searchParams;
    if([...p.keys()].some(k=>!["amount","reference","spl-token","label","message"].includes(k)||p.getAll(k).length!==1)||
      u.protocol!=="solana:"||u.pathname!==o.recipient_wallet||u.host||u.hash||
      p.getAll("reference").length!==1||p.get("reference")!==o.payment_reference||
      p.getAll("amount").length!==1||p.get("amount")!==amount(o.total_amount,o.currency)||
      (o.currency==="SOL"?p.has("spl-token"):p.getAll("spl-token").length!==1||p.get("spl-token")!==USDT))return null;
    return u.href;
  }catch{return null;}
}
