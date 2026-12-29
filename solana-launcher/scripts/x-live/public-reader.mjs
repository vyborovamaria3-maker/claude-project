import { freemem } from "node:os";

const MINT=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const B58="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function validMint(mint){
 if(typeof mint!=="string"||!MINT.test(mint))return false;
 let n=0n;for(const c of mint)n=n*58n+BigInt(B58.indexOf(c));
 let len=0;while(n){len++;n>>=8n;}
 return len+(mint.match(/^1+/)?.[0].length??0)===32;
}
export function tickerProof(raw,mint,now=Date.now()){
 if(!raw||raw.mint!==mint||raw.provenance!=="chain_verified_token_metadata"||
    !Number.isSafeInteger(raw.observedAt)||raw.observedAt>now||now-raw.observedAt>86400000||
    typeof raw.symbol!=="string"||!/^[A-Za-z0-9]{2,12}$/.test(raw.symbol))return null;
 return raw.symbol.toUpperCase();
}
export function searchQuery(mint,ticker){
 if(!validMint(mint))throw Error("invalid_mint");
 if(ticker!==null&&!/^[A-Z0-9]{2,12}$/.test(ticker))throw Error("invalid_ticker");
 return '"'+mint+'"'+(ticker?" OR $"+ticker:"");
}
const ID=/^[1-9][0-9]{0,23}$/;
const HANDLE=/^[A-Za-z0-9_]{1,15}$/;
const literal=(text,mint)=>new RegExp("(^|[^1-9A-HJ-NP-Za-km-z])"+mint+"($|[^1-9A-HJ-NP-Za-km-z])").test(text);
const tickerMatch=(text,ticker)=>ticker!==null&&new RegExp("(^|[^A-Za-z0-9_])\\$"+ticker+"(?![A-Za-z0-9_])","i").test(text);
export function classifyCard(card,mint,ticker){
 if(!card||card.visibility!=="public_guest_verified"||typeof card.text!=="string"||card.text.length>4096||!ID.test(card.id)||!HANDLE.test(card.handle)||
    typeof card.time!=="string"||!Number.isFinite(Date.parse(card.time)))return null;
 // Only literal exact mint is evidence. Cashtags are contextual even if from a verified symbol.
 const kind=literal(card.text,mint)?"exact_mint":tickerMatch(card.text,ticker)?"ticker_context":null;
 if(!kind)return null;
 return {id:card.id,url:"https://x.com/"+card.handle+"/status/"+card.id,handle:card.handle,postedAt:new Date(card.time).toISOString(),kind,visibility:"public_guest_verified"};
}
export function resultFromObservation(obs,mint,ticker,now=Date.now()){
 const report={version:1,mint,checkedAt:new Date(now).toISOString(),scope:"bounded_public_web_search",complete:false,archiveSaved:false,
   verifiedSession:obs.auth===true,ticker,tickerVerified:ticker!==null,fromCache:false,status:"inconclusive",rows:[]};
 if(obs.challenge||obs.loginRequired||obs.rateLimited||!obs.auth){report.status=obs.challenge?"challenge":obs.rateLimited?"rate_limited":obs.loginRequired||!obs.auth?"session_not_authorized":"inconclusive";return report;}
 if(obs.http!==200)return report;
 const ids=new Set();
 for(const card of Array.isArray(obs.cards)?obs.cards.slice(0,20):[]){const row=classifyCard(card,mint,ticker);if(row&&!ids.has(row.id)){ids.add(row.id);report.rows.push(row);}}
 if(report.rows.length)report.status="evidence";
 else if(obs.explicitEmpty===true&&Array.isArray(obs.cards)&&obs.cards.length===0)report.status="empty";
 return report;
}
const safeHost=host=>["x.com","twitter.com","twimg.com"].some(x=>host===x||host.endsWith("."+x));
const freeMiB=()=>Math.floor(freemem()/1048576);
export async function readPublicX({mint,ticker=null,storageState,chromium,executablePath,proxyServer,signal}){
 const query=searchQuery(mint,ticker);if(freeMiB()<1800)throw Error("memory_guard");
 if(typeof storageState!=="string"||!storageState)throw Error("session_not_configured");
 if(proxyServer&&proxyServer!=="http://127.0.0.1:10809")throw Error("invalid_proxy");
 let browser,ctx,closed=false;const close=async()=>{closed=true;await browser?.close().catch(()=>{});};
 const watchdog=setInterval(()=>{if(freeMiB()<1100||signal?.aborted)void close();},250);
 const hard=setTimeout(()=>void close(),23000);
 try{
  browser=await chromium.launch({executablePath,headless:true,...(proxyServer?{proxy:{server:proxyServer}}:{})});
  if(closed||signal?.aborted){await close();throw Error("cancelled");}
  ctx=await browser.newContext({storageState}); // Existing app state stays on host; never export it.
  await ctx.route("**/*",route=>{let u;try{u=new URL(route.request().url());}catch{return route.abort();}
   return safeHost(u.hostname)&&!["image","media","font"].includes(route.request().resourceType())?route.continue():route.abort();});
  const page=await ctx.newPage();const response=await page.goto("https://x.com/search?q="+encodeURIComponent(query)+"&src=typed_query&f=live",{waitUntil:"domcontentloaded",timeout:12000});
  if(signal?.aborted||closed)throw Error("cancelled");
  // An account-switcher marker ALONE is not a completed search. Wait for a terminal search state.
  await page.waitForFunction(()=>{const t=document.body?.innerText||"";
   return Boolean(document.querySelector('article[data-testid="tweet"]'))||
    /no results for|результатов не найдено|log in to x|sign in to x|verify that you are human|prove you are human|captcha|unusual activity|rate limit exceeded|too many requests/i.test(t);
  },{},{timeout:8000}).catch(()=>{});
  if(signal?.aborted||closed)throw Error("cancelled");
  const obs=await page.evaluate(()=>{const body=document.body?.innerText||"";
   const articles=[...document.querySelectorAll('article[data-testid="tweet"]')].slice(0,20);
   const candidates=[];
   for(const a of articles){
    // Authenticated search is only a discovery surface. Do not read post text here.
    if(a.querySelector('[data-testid="icon-lock"],[aria-label*="Protected"],[aria-label*="protected"]'))continue;
    const links=[...a.querySelectorAll('a[href]')].filter(x=>x.querySelector("time"));
    if(links.length!==1)continue;
    const href=links[0].getAttribute("href")||"";const match=href.match(/^\/([A-Za-z0-9_]{1,15})\/status\/([1-9][0-9]{0,23})$/);
    if(match)candidates.push({handle:match[1],id:match[2]});
   }
   return {auth:Boolean(document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]')),
    loginRequired:/log in to x|sign in to x/i.test(body),challenge:/verify that you are human|prove you are human|captcha|unusual activity/i.test(body),
    rateLimited:/rate limit exceeded|too many requests/i.test(body),
    explicitEmpty:Boolean(document.querySelector('[data-testid="emptyState"]'))&&/no results for|результатов не найдено/i.test(body)&&articles.length===0,candidates};
  });
  const cards=[];
  // A fresh unauthenticated context must independently render the exact public status.
  // Never rely on absence of a lock icon in an authenticated account's search results.
  // A guest login wall/challenge is not bypassed; candidate remains unknown.
  if(obs.auth&&!obs.challenge&&!obs.loginRequired&&!obs.rateLimited&&response?.status()===200&&!obs.explicitEmpty){
   const guest=await browser.newContext();
   await guest.route("**/*",route=>{let u;try{u=new URL(route.request().url());}catch{return route.abort();}
    return safeHost(u.hostname)&&!["image","media","font"].includes(route.request().resourceType())?route.continue():route.abort();});
   const seen=new Set();
   for(const {handle,id} of obs.candidates.slice(0,3)){
    if(signal?.aborted||closed)break;
    if(!HANDLE.test(handle)||!ID.test(id)||seen.has(id))continue;seen.add(id);
    const p=await guest.newPage();
    try{
     const r=await p.goto("https://x.com/"+handle+"/status/"+id,{waitUntil:"domcontentloaded",timeout:3500});
     if(r?.status()!==200)continue;
     // Exact final page identity only; no auth page, redirects or challenge handling.
     if(new URL(p.url()).hostname!=="x.com"||new URL(p.url()).pathname!=="/"+handle+"/status/"+id)continue;
     await p.locator('article[data-testid="tweet"]').first().waitFor({timeout:1500}).catch(()=>{});
     const row=await p.evaluate(({handle,id})=>{
      const body=document.body?.innerText||"";
      if(/verify that you are human|prove you are human|captcha|unusual activity|rate limit exceeded|too many requests/i.test(body))return null;
      const link="/"+handle+"/status/"+id;
      for(const a of document.querySelectorAll('article[data-testid="tweet"]')){
       if(a.querySelector('[data-testid="icon-lock"],[aria-label*="Protected"],[aria-label*="protected"]'))continue;
       const times=[...a.querySelectorAll('a[href]')].filter(x=>x.getAttribute("href")===link&&x.querySelector("time"));
       if(times.length!==1)continue;
       const texts=a.querySelectorAll('[data-testid="tweetText"]');
       if(texts.length!==1||a.querySelector('article,[data-testid="quoteTweet"],[data-testid="card.wrapper"]'))continue;
       const text=texts[0].innerText;
       if(typeof text==="string")return {text:text.slice(0,4096),handle,id,time:times[0].querySelector("time")?.getAttribute("datetime"),visibility:"public_guest_verified"};
      }
      return null;
     },{handle,id});
     if(row)cards.push(row);
    }catch{/* public guest view unavailable, do not retry */}
    finally{await p.close().catch(()=>{});}
   }
   await guest.close().catch(()=>{});
  }
  return resultFromObservation({...obs,cards,http:response?.status()},mint,ticker);
 }finally{clearInterval(watchdog);clearTimeout(hard);await close();}
}
export class OnePublicSearch {
 #last=0;#busy=false;#cache=new Map();
 constructor(reader,clock=Date.now){this.reader=reader;this.clock=clock;}
 async get(mint,ticker,signal){
  if(!validMint(mint))throw Error("invalid_mint");const now=this.clock(),key=mint+":"+(ticker||"");const cached=this.#cache.get(key);
  if(cached&&now-cached.at<120000)return {code:200,body:{...cached.body,fromCache:true}};
  if(this.#busy||this.#last&&now-this.#last<60000)return {code:429,body:{error:"collector_cooldown",retry_after_seconds:Math.max(1,Math.ceil((60000-(now-this.#last))/1000))}};
  this.#busy=true;this.#last=now;
  try{const body=await this.reader({mint,ticker,signal});
   if(["evidence","empty"].includes(body.status)){this.#cache.set(key,{at:this.clock(),body});while(this.#cache.size>16)this.#cache.delete(this.#cache.keys().next().value);}
   return {code:200,body};
  }finally{this.#busy=false;}
 }
}
