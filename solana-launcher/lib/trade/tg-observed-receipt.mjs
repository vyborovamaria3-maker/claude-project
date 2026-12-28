import {createHmac,timingSafeEqual} from 'node:crypto';
const ttl=120000, domain='potapoff:tgbounded:receipt:1', mintRE=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, handleRE=/^@[A-Za-z][A-Za-z0-9_]{3,31}$/;
const time=x=>typeof x==='string' && /^\d{4}-\d\d-\d\dT/.test(x)?Date.parse(x):NaN;
const integer=(n,max)=>Number.isInteger(n)&&n>=0&&n<=max;
const safeUrl=url=>typeof url==='string'&&url.length<=120&&/^https:\/\/t\.me\/([A-Za-z][A-Za-z0-9_]{3,31})\/([1-9][0-9]{0,15})$/.exec(url);
const mask=x=>!['joinchat','share','proxy','socks','login','invoice','addstickers','addemoji','contact','settings','giftcode'].includes(x.toLowerCase());
const keying=(secret,auth)=>typeof secret==='string'&&Buffer.byteLength(secret)>=32&&typeof auth==='string'&&auth.length>0&&auth.length<=8192;
const mac=(secret,auth,mint,body)=>createHmac('sha256',secret).update(domain).update('\0').update(auth).update('\0').update(mint).update('\0').update(body).digest();
export function projectTg(report,mint,now=Date.now()){
 if(!mintRE.test(mint)||!report||report.mint!==mint||report.scope!=='configured_public_broadcasts_only'||report.verified_session!==true||report.full_telegram_coverage!==false||report.archive_saved!==false||!['checked_configured_subset','partial'].includes(report.status))return null;
 const checked=time(report.checked_at);
 if(!Number.isFinite(checked)||checked>now+3000||checked+ttl<=now||!Array.isArray(report.sources)||!report.sources.length||report.sources.length>4||!Array.isArray(report.rows)||report.rows.length>20)return null;
 const names=new Map();let checkedSources=0;
 for(const s of report.sources){
  if(!s||!handleRE.test(s.channel)||!mask(s.channel.slice(1))||names.has(s.channel.toLowerCase())||!integer(s.checked,5)||!integer(s.matching,s.checked))return null;
  const good=s.status==='checked_bounded';
  if(report.status==='checked_configured_subset'&&!good||!good&&s.matching!==0)return null;
  names.set(s.channel.toLowerCase(),{good,n:s.matching,found:0});
  if(good)checkedSources++;
 }
 if(!checkedSources)return null;
 const byUrl=new Map();
 for(const v of report.rows){const m=safeUrl(v?.source_url),t=time(v?.occurred_at);if(v?.platform!=='telegram'||v?.evidence_kind!=='exact_public_text'||!m||!mask(m[1])||!Number.isFinite(t)||t<0||t>checked+30000)return null;
  const src=names.get('@'+m[1].toLowerCase());if(!src?.good)return null;
  const url='https://t.me/'+m[1].toLowerCase()+'/'+m[2];if(byUrl.has(url))continue;
  if(++src.found>src.n)return null;byUrl.set(url,{url,occurredAt:new Date(t).toISOString()});
 }
 if([...names.values()].some(s=>s.found!==s.n))return null;
 return {version:1,mint,checkedAt:checked,state:report.status==='checked_configured_subset'?'checked_subset':'partial_subset',checkedSources,configuredSources:names.size,uniquePublicMatches:byUrl.size,truncated:byUrl.size>3,links:[...byUrl.values()].slice(0,3)};
}
export function issueTgReceipt(secret,auth,mint,report,now=Date.now()){
 if(!keying(secret,auth))return null;
 const scope=projectTg(report,mint,now);if(!scope)return null;
 const body=Buffer.from(JSON.stringify(scope)).toString('base64url');
 return body+'.'+mac(secret,auth,mint,body).toString('base64url');
}
export function verifyTgReceipt(secret,auth,mint,value,now=Date.now()){
 if(!keying(secret,auth)||!mintRE.test(mint)||typeof value!=='string'||value.length>2400||!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(value))return null;
 const [body,tag]=value.split('.');const expected=mac(secret,auth,mint,body);
 const received=Buffer.from(tag,'base64url');if(received.length!==expected.length||received.toString('base64url')!==tag||!timingSafeEqual(expected,received))return null;
 try{const x=JSON.parse(Buffer.from(body,'base64url').toString('utf8'));return x.version===1&&x.mint===mint&&Number.isFinite(x.checkedAt)&&x.checkedAt<=now+3000&&now-x.checkedAt<ttl?x:null;}catch{return null;}
}
