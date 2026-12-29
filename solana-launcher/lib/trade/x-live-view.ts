export type XLiveRow={id:string;url:string;handle:string;postedAt:string;kind:"exact_mint"|"ticker_context";visibility:"public_guest_verified"};
export type XLiveReport={version:1;mint:string;checkedAt:string;scope:"bounded_public_web_search";complete:false;archiveSaved:false;verifiedSession:boolean;ticker:string|null;tickerVerified:boolean;fromCache:boolean;status:"evidence"|"empty"|"inconclusive"|"challenge"|"rate_limited"|"session_not_authorized";rows:XLiveRow[]};
const invalid=():never=>{throw Error("invalid_response");};
const obj=(x:unknown):Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:invalid();
const iso=(x:unknown):x is string=>typeof x==="string"&&x.length<=40&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(x)&&Number.isFinite(Date.parse(x))&&Date.parse(x)>=946684800000&&Date.parse(x)<4102444800000;
export function normalizeXLive(raw:unknown,mint:string):XLiveReport{
 const x=obj(raw);const ticker=x.ticker;
 if(x.version!==1||x.mint!==mint||x.scope!=="bounded_public_web_search"||x.complete!==false||x.archiveSaved!==false||
   !iso(x.checkedAt)||typeof x.verifiedSession!=="boolean"||typeof x.fromCache!=="boolean"||
   !(ticker===null||typeof ticker==="string"&&/^[A-Z0-9]{2,12}$/.test(ticker))||x.tickerVerified!==(ticker!==null)||
   !["evidence","empty","inconclusive","challenge","rate_limited","session_not_authorized"].includes(String(x.status))||
   !Array.isArray(x.rows)||x.rows.length>3)invalid();
 const seen=new Set<string>();
 const rows=(x.rows as unknown[]).map((value):XLiveRow=>{
  const r=obj(value),id=r.id,handle=r.handle,kind=r.kind;
  if(typeof id!=="string"||!/^[1-9][0-9]{0,23}$/.test(id)||seen.has(id)||typeof handle!=="string"||!/^[A-Za-z0-9_]{1,15}$/.test(handle)||
    r.url!=="https://x.com/"+handle+"/status/"+id||!iso(r.postedAt)||Date.parse(r.postedAt as string)>Date.parse(x.checkedAt as string)||r.visibility!=="public_guest_verified"||
    !(kind==="exact_mint"||kind==="ticker_context"&&ticker!==null))invalid();
  seen.add(id as string);return {id:id as string,url:r.url as string,handle:handle as string,postedAt:r.postedAt as string,kind:kind as XLiveRow["kind"],visibility:"public_guest_verified"};
 });
 if((x.status==="evidence")!==!!rows.length||((x.status==="evidence"||x.status==="empty")&&!x.verifiedSession))invalid();
 return {version:1,mint,checkedAt:x.checkedAt as string,scope:"bounded_public_web_search",complete:false,archiveSaved:false,verifiedSession:x.verifiedSession as boolean,ticker:ticker as string|null,tickerVerified:x.tickerVerified as boolean,fromCache:x.fromCache as boolean,status:x.status as XLiveReport["status"],rows};
}
