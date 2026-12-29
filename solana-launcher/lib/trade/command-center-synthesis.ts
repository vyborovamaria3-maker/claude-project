import type {AnalysisData} from "../../app/trade/analysis/page";
import type {SourceSnapshot} from "./unified-source-coordinator";
import type {UnifiedValues,UnifiedKolResponse} from "./unified-source-loaders";
import type {MarketFields} from "./command-center-market";
import {finiteDisplayNumber} from "./display-number.ts";
import {classifyXArchiveRow} from "./x-archive-capsule.mjs";
import {publicPostUrl} from "./telegram-archive-read.ts";
import {publicExcerpt,observedTopic} from "./command-center-public-text.ts";
export type ReadLine={label:string;text:string};
export type Synthesis={state:"empty"|"limited"|"attention"|"mixed"|"buy_observed"|"sell_observed"|"activity";title:string;support:string;counter:string;next:string};
type Side="buy"|"sell";
export type Trade={at:number|null;side:Side;who:string;id:string;quote:string;amount:number|null};
export type Post={at:number|null;who:string|null;url:string;topic:string|null};
const SOL="So11111111111111111111111111111111111111112";
const windowMs=3600000;
const validAddr=(v:unknown):v is string=>typeof v==="string"&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);
const validSig=(v:unknown):v is string=>typeof v==="string"&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(v);
const validTweet=(v:unknown):v is string=>typeof v==="string"&&/^[1-9][0-9]{0,23}$/.test(v);
const verifiedHash=(v:unknown)=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v);
const username=(v:unknown)=>typeof v==="string"&&/^@?[a-zA-Z0-9_]{1,15}$/.test(v)?"@"+v.replace(/^@/,"").toLowerCase():null;
const validAmount=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v)&&v>0;
const stamp=(v:unknown):number|null=>typeof v==="number"&&Number.isFinite(v)&&v>=946684800000&&v<=Date.now()+300000?Math.round(v):null;
const iso=(s:unknown)=>typeof s==="string"?stamp(Date.parse(s)):null;
const secondsOrMs=(v:unknown)=>typeof v==="number"?stamp(v<10000000000?v*1000:v):null;
const abbreviated=(v:string)=>v.slice(0,5)+"…"+v.slice(-4);
const unit=(v:string)=>v===SOL?"SOL":v==="USD"?"USD":abbreviated(v);
const fmt=(v:number)=>new Intl.NumberFormat("ru-RU",{maximumSignificantDigits:5}).format(v);
const pct=(v:number)=>new Intl.NumberFormat("ru-RU",{maximumFractionDigits:0}).format(v*100)+"%";
const scopeOk=(s?:string)=>s==="ready"||s==="empty"||s==="partial";
const line=(label:string,text:string):ReadLine=>({label,text});
function flow(rows:Trade[]) {
  const b=rows.filter(r=>r.side==="buy"),s=rows.filter(r=>r.side==="sell");
  if(!rows.length||rows.some(r=>!validAmount(r.amount))||new Set(rows.map(r=>r.quote)).size!==1)return null;
  const buy=b.reduce((z,r)=>z+r.amount!,0),sell=s.reduce((z,r)=>z+r.amount!,0),v=buy-sell;
  if(!Number.isFinite(buy+sell)||!Number.isFinite(v))return null;
  const direction:Side|"flat"=Math.abs(v)<Math.max(buy,sell,Number.MIN_VALUE)*1e-10?"flat":v>0?"buy":"sell";
  return {buy,sell,v,direction,unit:unit(rows[0].quote)};
}
function frequency(items:string[]){
 const m=new Map<string,number>();for(const i of items)m.set(i,(m.get(i)??0)+1);
 return [...m].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
}
export function chainRows(mint:string,d:AnalysisData|null):Trade[]{
 if(!d)return [];
 const p=d.previewCoverage,seen=new Map<string,Trade>();
 if(p){for(const r of (Array.isArray(p.confirmedSwaps)?p.confirmedSwaps:[]).slice(0,1500)){
  if(!r||r.baseMint!==mint||r.quoteMint===r.baseMint||!validSig(r.signature)||!validAddr(r.trader)||!validAddr(r.quoteMint)||!["buy","sell"].includes(r.side)||
     !["pump_amm_exact_event_settlement","pump_bonding_curve_settlement"].includes(r.source)||
     (r.quoteMint===SOL?r.status!=="verified_sol_swap":r.status!=="verified_other_quote_swap")||!validAmount(r.baseAmount)||!validAmount(r.quoteAmount))continue;
  const key=[r.signature,r.trader,r.side,r.quoteMint,r.baseAmountRaw??r.baseAmount,r.quoteAmountRaw??r.quoteAmount].join(":");
  if(!seen.has(key))seen.set(key,{at:secondsOrMs(r.timestamp),who:r.trader,id:r.signature,side:r.side,quote:r.quoteMint,amount:r.quoteAmount});
 }}else{for(const r of (Array.isArray(d.trades)?d.trades:[]).slice(0,1600)){
  if(!r||!validSig(r.sig)||!validAddr(r.w)||!validAmount(r.s)||(r.t!==0&&r.t!==1))continue;
  const key=[r.sig,r.w,r.t,r.s,r.n].join(":");if(!seen.has(key))seen.set(key,{at:secondsOrMs(r.ts),who:r.w,id:r.sig,side:r.t===1?"buy":"sell",quote:SOL,amount:r.s});
 }}
 return [...seen.values()];
}
function describeChain(rows:Trade[],d:AnalysisData|null,market:MarketFields|null){
 const out:ReadLine[]=[];
 if(!d)return out;
 const buys=rows.filter(r=>r.side==="buy"),sells=rows.filter(r=>r.side==="sell"),buyers=frequency(buys.map(r=>r.who)),sellers=new Set(sells.map(r=>r.who)),round=buyers.filter(([w])=>sellers.has(w)).length;
 if(rows.length){
  const rep=buyers.find(([,count])=>count>1);out.push(line("Поведение", "Адреса в выборке: покупателей — "+buyers.length+", продавцов — "+sellers.size+". "+(round?"В обе стороны торговали "+round+": это оборот, а не только накопление.":rep?abbreviated(rep[0])+" покупал повторно ("+rep[1]+"); это один участник, не новые покупатели.":buyers.length>1?"Входы принадлежат разным адресам; общего владельца это не исключает.":"Несколько независимых входов не подтверждены.")));
  const quotes=frequency(rows.map(r=>r.quote)).map(([q])=>q),parts:string[]=[];
  for(const q of quotes.slice(0,2)){const list=rows.filter(r=>r.quote===q),g=flow(list);if(g){const prefix=g.v>0?"+":g.v<0?"−":"";parts.push(prefix+fmt(Math.abs(g.v))+" "+g.unit);}}
  if(parts.length)out.push(line("Денежный поток","Покупки минус продажи, только по показанным сделкам: "+parts.join("; ")+(quotes.length>1?". Разные котировки не суммируются.":".")));
  const q=quotes[0],subset=buys.filter(r=>r.quote===q),total=subset.reduce((z,r)=>z+(r.amount??0),0);
  const totals=new Map<string,number>();for(const r of subset)totals.set(r.who,(totals.get(r.who)??0)+(r.amount??0));const top=[...totals].sort((a,b)=>b[1]-a[1])[0];
  if(subset.length>=2&&top&&Number.isFinite(total)&&total>0)out.push(line("Концентрация входов",abbreviated(top[0])+" дал ≈"+pct(top[1]/total)+" объёма покупок с котировкой "+unit(q)+". Это доля выборки, не доля токенов на кошельке."));
 }
 const ws=(Array.isArray(d.wallets)?d.wallets:[]).filter(w=>w&&validAddr(w.address)&&Number.isSafeInteger(w.buys)&&w.buys>0);
 const unique=(arr:{address:string}[])=>new Set(arr.map(x=>x.address)).size;
 const smart=unique(ws.filter(w=>w.isSmart===true)),flag=unique(ws.filter(w=>w.isWashTrader===true)),bundle=unique(ws.filter(w=>typeof w.bundleId==="string"&&!!w.bundleId));
 const dev=validAddr(d.dev?.address)?d.dev!.address:null;
 const exits=dev&&rows.some(r=>r.who===dev&&r.side==="sell");
 if(exits)out.push(line("DEV","Подтверждена продажа адресом DEV. Это установленная сторона сделки, не доказательство намерений."));
 if(smart||flag||bundle)out.push(line("Метки покупателей",[...(smart?["Smart: "+smart]:[]),...(flag?["возможная круговая торговля: "+flag]:[]),...(bundle?["возможный bundle: "+bundle]:[])].join(" · ")+". Это метки локальной модели, не подтверждение общего владельца."));
 const liq=finiteDisplayNumber(market?.liquidityUsd);if(market?.coverage?.market===true&&liq!==null&&liq>=0)out.push(line("Рыночный контекст","Источник сообщает о ликвидности пары "+fmt(liq)+" USD. Это не глубина стакана и не гарантия выхода без проскальзывания."));
 return out;
}
type S=UnifiedValues;
export function publicSources(mint:string,d:AnalysisData|null,x:S["twitter"]|null,a:S["telegramArchive"]|null,t:S["telegramLive"]|null,fresh:S["twitterLive"]|null=null){
 const xs=new Map<string,Post>(),ts=new Map<string,Post>();
 for(const r of (x?.records??[])){if(!validTweet(r.id)||r.publicUrl!=="https://x.com/i/web/status/"+r.id||classifyXArchiveRow(r)!=="archive_literal")continue;
 xs.set(r.id,{at:stamp(r.postedAt),who:username(r.handle),url:r.publicUrl,topic:null});}
 const c=d?.campaignAssessment,matchedCampaignIds=new Set<string>();
 if(c?.version==="token-campaign-v1"&&c.mint===mint&&c.available&&c.status==="available"&&Array.isArray(c.records))for(const r of c.records.slice(0,12)){
  if(!r||r.earlierContext!==false||!validTweet(r.tweetId)||!username(r.author)||!verifiedHash(r.textHash)||!stamp(r.postedAt))continue;
  const words=publicExcerpt(r.text,mint,xs.has(r.tweetId));if(!words)continue;
  matchedCampaignIds.add(r.tweetId);xs.set(r.tweetId,{at:stamp(r.postedAt),who:username(r.author),topic:observedTopic(words),url:"https://x.com/i/web/status/"+r.tweetId});
 }
 for(const row of fresh?.rows??[]){if(row.kind!=="exact_mint"||row.visibility!=="public_guest_verified"||!validTweet(row.id))continue;if(!xs.has(row.id))xs.set(row.id,{at:iso(row.postedAt),who:username(row.handle),url:row.url,topic:null});}
 const channels=new Set(t?.sources.filter(s=>s.status==="checked_bounded").map(s=>s.channel.toLowerCase())??[]);
 for(const r of t?.rows??[]){const u=publicPostUrl(r.source_url);if(!u)continue;const who="@"+new URL(u).pathname.split("/")[1].toLowerCase();if(channels.has(who))ts.set(u.toLowerCase(),{url:u,who,at:iso(r.occurred_at),topic:null});}
 if(t?.global_public?.status==="checked_bounded")for(const r of t.global_public.rows){const u=publicPostUrl(r.source_url);if(!u)continue;const who="@"+new URL(u).pathname.split("/")[1].toLowerCase();if(!ts.has(u.toLowerCase()))ts.set(u.toLowerCase(),{url:u,who,at:iso(r.occurred_at),topic:null});}
 if(a?.kind==="records")for(const post of a.posts??[]){const u=publicPostUrl(post.url);if(!u)continue;const p=ts.get(u.toLowerCase());if(p&&typeof post.publicExcerpt==="string")p.topic=observedTopic(post.publicExcerpt);}
 return {x:[...xs.values()],tg:[...ts.values()],channels,matchedCampaignIds};
}
function sourceLines(rows:Post[],name:"X"|"Telegram",contextCount:number){
 const out:ReadLine[]=[];if(!rows.length){if(contextCount)out.push(line("Надёжность связи","Контекстных связей: "+contextCount+". Они не подтверждают, что автор публиковал этот адрес."));return out;}
 const authors=frequency(rows.map(r=>r.who).filter((w):w is string=>!!w)),knownTimes=rows.map(r=>r.at).filter((at):at is number=>at!==null).sort((a,b)=>a-b);
 const repeat=authors.find(([,n])=>n>1);
 if(repeat)out.push(line("Повторяемость",repeat[0]+" встречается в "+repeat[1]+" публичных постах. Повтор одного источника — не независимое подтверждение."));
 else if(authors.length>1)out.push(line("Распространение",authors.length+(name==="X"?" разных публичных авторов":" разных публичных каналов")+" приводят адрес. Независимость или согласованность публикаций не установлена."));
 else out.push(line("Распространение",authors.length?"Пока подтверждён только один "+(name==="X"?"автор":"канал")+". На этой основе нельзя говорить о широкой поддержке.":"Подтверждён адрес в посте, но автор не установлен."));
 if(knownTimes.length>=2){
  const mins=Math.round((knownTimes[knownTimes.length-1]-knownTimes[0])/60000);
  out.push(line("Хронология",mins===0?"Доступные метки времени попадают в одну минуту. Это может быть повтор сообщения, а не новая волна интереса.":"Между первым и последним подтверждённым постом выборки "+(mins<120?mins+" мин":mins<2880?fmt(mins/60)+" ч":fmt(mins/1440)+" дн.")+". Это период доступной выборки, не возраст кампании."));
 }
 const topics=frequency(rows.map(r=>r.topic).filter((r):r is string=>!!r));if(topics.length)out.push(line("О чём пишут",topics.slice(0,2).map(([v,n])=>"«"+v+"»"+(n>1?" ("+n+" упоминания)":"")).join("; ")+". Выделено из доступных текстов; это не подтверждает заявление."));
 return out;
}
export function smartRows(data:UnifiedKolResponse|null,mint:string,cohort:"kol"|"smart"){
 if(!data?.configured||!data.available||["not_configured","unavailable","cache_miss"].includes(data.gmgnStatus??""))return {rows:[] as Trade[],incomplete:true};
 const rows=cohort==="kol"?data.kolTrades:data.smartMoneyTrades;
 const matches=(Array.isArray(rows)?rows:[]).filter(r=>r.tokenAddress===mint),unique=new Map<string,Trade>();let incomplete=false;
 for(const r of matches){if(!validSig(r.transactionHash)||!validAddr(r.maker)||(r.side!=="buy"&&r.side!=="sell")){incomplete=true;continue;}
  const id=r.transactionHash+":"+r.maker+":"+r.side,previous=unique.get(id),amount=validAmount(r.amountUsd)?r.amountUsd:null;
  if(!amount||previous&&previous.amount!==amount)incomplete=true;
  if(!previous)unique.set(id,{who:r.maker,at:secondsOrMs(r.timestamp),quote:"USD",id:r.transactionHash,side:r.side,amount});
 }
 return {rows:[...unique.values()],incomplete};
}
function describeSmart(k:UnifiedKolResponse|null,mint:string){
 const smart=smartRows(k,mint,"smart"),kol=smartRows(k,mint,"kol");const out:ReadLine[]=[];
 const a=!smart.incomplete?flow(smart.rows):null,b=!kol.incomplete?flow(kol.rows):null;
 if(a&&b){const both=a.direction==="flat"||b.direction==="flat"?"Одна из групп без перевеса.":a.direction===b.direction?"Направление выборок совпадает.":"Группы движутся в разные стороны.";
  out.push(line("Сравнение групп","Smart Money: "+fmt(a.v)+" USD нетто; KOL: "+fmt(b.v)+" USD нетто. "+both+" Группы не суммируются."));}
 const chosen=smart.rows.length?smart:kol,tag=smart.rows.length?"Smart Money":"KOL",rows=chosen.rows;
 if(rows.length){
  const buyers=new Set(rows.filter(r=>r.side==="buy").map(r=>r.who)),sellers=new Set(rows.filter(r=>r.side==="sell").map(r=>r.who)),both=[...buyers].filter(w=>sellers.has(w)).length;
  out.push(line("Участники",tag+": адресов с покупками — "+buyers.size+", с продажами — "+sellers.size+". "+(both?"Адресов со сделками в обе стороны: "+both+".":"В этой выборке один и тот же адрес не покупал и не продавал одновременно.")));
  if(!chosen.incomplete&&rows.length>=2){const sum=rows.reduce((z,r)=>z+r.amount!,0),by=new Map<string,number>();for(const r of rows)by.set(r.who,(by.get(r.who)??0)+r.amount!);const top=[...by].sort((a,b)=>b[1]-a[1])[0];if(sum>0&&Number.isFinite(sum)&&top)out.push(line("Концентрация оборота",abbreviated(top[0])+" составляет ≈"+pct(top[1]/sum)+" оборота выборки "+tag+". Большой оборот не означает столько же новых денег."));}
  const common=new Set(kol.rows.map(r=>r.id));if(smart.rows.some(r=>common.has(r.id)))out.push(line("Пересечение","Одна и та же транзакция есть в обеих лентах. Это не два независимых входа."));
 }
 if(k?.localKol&&(k.localKol.status==="evidence"||k.localKol.status==="historical"))out.push(line("Локальная история","Архив профилей KOL описывает прошлые события. Он не подтверждает текущий баланс кошелька или сигнал FOMO."));
 return {smart,kol,notes:out};
}
function nearestIndependent<T extends {at:number|null}>(a:T[],b:T[],independent:(x:T,y:T)=>boolean){
 const left=a.filter(x=>x.at!==null).sort((x,y)=>x.at!-y.at!),right=b.filter(x=>x.at!==null).sort((x,y)=>x.at!-y.at!);
 let best=Infinity,share=false,j=0;
 for(const x of left){while(j<right.length&&right[j].at!<x.at!-windowMs)j++;for(let k=j;k<right.length&&right[k].at!<=x.at!+windowMs;k++){const y=right[k];if(!independent(x,y)){share=true;continue;}best=Math.min(best,Math.abs(x.at!-y.at!));if(best===0)return {minutes:0,share};}}
 return {minutes:Number.isFinite(best)?Math.round(best/60000):null,share};
}
export function deeper(mint:string,data:AnalysisData|null,snap:SourceSnapshot<UnifiedValues>,market:MarketFields|null=null){
 const d=data?.mint===mint?data:null,s=snap.mint===mint?snap.slots:null;
 const x=scopeOk(s?.twitter.phase)&&s?.twitter.data?.mint===mint?s.twitter.data:null;
 const fresh=scopeOk(s?.twitterLive?.phase)&&s?.twitterLive?.data?.mint===mint?s.twitterLive.data:null;
 const a=scopeOk(s?.telegramArchive.phase)?s?.telegramArchive.data??null:null;
 const t=scopeOk(s?.telegramLive.phase)&&s?.telegramLive.data?.verified_session&&s.telegramLive.data.mint===mint?s.telegramLive.data:null;
 const k=scopeOk(s?.kol.phase)&&s?.kol.data?.mint===mint?s.kol.data:null;
 const chain=chainRows(mint,d),publics=publicSources(mint,d,x,a,t,fresh),gm=describeSmart(k,mint);
 const contextual=(x?.records??[]).filter(r=>classifyXArchiveRow(r)!=="archive_literal").length;
 const notes={blockchain:describeChain(chain,d,market),twitter:sourceLines(publics.x,"X",contextual),telegram:sourceLines(publics.tg,"Telegram",0),kols:gm.notes};
 const ca=d?.campaignAssessment;
 if(ca?.available&&ca.mint===mint&&Array.isArray(ca.records)){
  const after=ca.records.filter(r=>publics.matchedCampaignIds.has(r.tweetId)&&r.phase==="after_prior_jump"&&verifiedHash(r.evidenceHash)).length;
  if(after)notes.twitter.push(line("До или после цены","Уже после наблюдаемого роста опубликовано постов: "+after+". Эти авторы не доказали ранний вход."));
 }
 const intersects=[...new Set(publics.x.map(p=>p.topic).filter((v):v is string=>!!v&&publics.tg.some(q=>q.topic===v)))];
 const social=nearestIndependent<Post>(publics.x,publics.tg,(o,p)=>o.url!==p.url);
 const topicPairs=intersects.map(topic=>({topic,mins:nearestIndependent<Post>(publics.x.filter(p=>p.topic===topic),publics.tg.filter(p=>p.topic===topic),(o,p)=>o.url!==p.url).minutes})).filter((p):p is {topic:string;mins:number}=>p.mins!==null).sort((a,b)=>a.mins-b.mins);
 const joinText=topicPairs.length?
  "X и Telegram обсуждают «"+topicPairs[0].topic+"»; именно эти публикации разделяют "+topicPairs[0].mins+" мин. Это подтверждает внимание, не сам факт.":
  publics.x.length&&publics.tg.length?"Адрес подтверждён и в X, и в Telegram. "+(social.minutes!==null?"Посты попали в одно окно 60 мин, но это не доказывает независимые сообщения.":"Сопоставимого окна в 60 минут не подтверждено."):"";
 const groups=frequency(chain.map(x=>x.quote)),one=groups.length===1?flow(chain):null;
 const sm=gm.smart.rows.length?gm.smart:gm.kol,group=gm.smart.rows.length?"Smart Money":"KOL";
 const sr=!sm.incomplete&&!k?.stale&&!k?.errors?.length&&k?.gmgnStatus!=="partial"?flow(sm.rows):null;
 // Compare directions only inside actual matched 60-minute windows, not net flow across unrelated days.
 type Pair={ch:Trade;pr:Trade;delta:number};let agree:Pair|null=null,contrast:Pair|null=null,duplicate=false;
 const ch=chain.filter(r=>r.at!==null).sort((a,b)=>a.at!-b.at!),pr=sm.rows.filter(r=>r.at!==null).sort((a,b)=>a.at!-b.at!);let j=0;
 for(const left of ch){while(j<pr.length&&pr[j].at!<left.at!-windowMs)j++;for(let z=j;z<pr.length&&pr[z].at!<=left.at!+windowMs;z++){const right=pr[z];if(left.id===right.id||left.who===right.who){duplicate=true;continue;}
  const pair={ch:left,pr:right,delta:Math.abs(left.at!-right.at!)};
  if(left.side===right.side){if(!agree||pair.delta<agree.delta)agree=pair;}else if(!contrast||pair.delta<contrast.delta)contrast=pair;}}
 const titles={empty:"Для вывода по токену пока нет проверенных наблюдений.",limited:"Доступна лишь часть картины; устойчивое направление не подтверждено.",attention:"Интерес к токену виден в публичных источниках; это не подтверждение спроса.",mixed:"Есть разнонаправленные сделки в одном временном окне.",buy_observed:"Покупки наблюдаются в двух выборках, но это не прогноз цены.",sell_observed:"Продажи наблюдаются в двух выборках; устойчивый выход пока не доказан.",activity:"Торговая активность подтверждена, но общего направления нет."};
 let state:Synthesis["state"]=chain.length||sm.rows.length||publics.x.length||publics.tg.length?"limited":"empty";
 let support=joinText|| (chain.length?"Есть подписанные сделки по этому адресу.":sm.rows.length?"Есть записи GMGN с адресами и подписями.":publics.x.length||publics.tg.length?"Есть публичный пост с точным адресом токена.":"Проверяемых сделок или публикаций для сравнения пока нет.");
 let counter=groups.length>1?"В сделках разные котировки; общий денежный поток не рассчитан.":one&&sr?"Суммы в котировке токена и USD не складываются.":"Недоступные источники не считаются нулями.";
 if(!chain.length&&!sm.rows.length&&(publics.x.length||publics.tg.length))state="attention";
 if(chain.length&&sm.rows.length){
  if(k?.stale||k?.errors?.length||k?.gmgnStatus==="partial"||sm.incomplete){counter="Снимок "+group+" устарел, неполон или не имеет полных подтверждений; он не доказывает текущий поток.";}
  else if(contrast){state="mixed";const delta=Math.round(contrast.delta/60000);support="В блокчейне — "+(contrast.ch.side==="buy"?"покупка":"продажа")+", у другого адреса в "+group+" — "+(contrast.pr.side==="buy"?"покупка":"продажа")+". Между сделками "+delta+" мин."+(joinText?" "+joinText:"");counter=agree?"В том же окне есть и согласованные сделки: выборку нельзя считать односторонней.":"Разные участники и направления не дают общего сигнала входа.";}
  else if(agree){const pos=agree.ch.side==="buy";state=pos?"buy_observed":"sell_observed";support="Два разных адреса и две разные транзакции: "+(pos?"покупки":"продажи")+" в блокчейне и "+group+" с интервалом "+Math.round(agree.delta/60000)+" мин.";counter="Это совпадение подтверждает наблюдаемые сделки, но не общий контроль кошельков, устойчивость потока или будущую цену.";}
  else {state="activity";counter=duplicate?"Часть источников показывает тот же адрес или ту же транзакцию. Это не независимое подтверждение.":"Разные подписи и адреса в общем окне 60 мин не подтверждены; срезы по времени нельзя складывать.";}
 }
 const ownership=validAddr(d?.dev?.address)&&chain.some(r=>r.who===d!.dev!.address&&r.side==="sell");if(ownership)counter="Среди продавцов есть адрес DEV. "+counter;
 const next=!chain.length?"Нужна подписанная сделка по этому mint с кошельком и временем; одних постов недостаточно.":!sm.rows.length?"Проверить независимую сделку KOL/Smart Money и продолжение истории, не только первые транзакции.":!(contrast||agree)?"Нужны независимые сделки и явные даты в одном окне. Отдельно проверить распределение держателей.":"Проверить следующие сделки тех же кошельков и распределение держателей. Метки и текущая выборка не заменяют эту проверку.";
 return {notes,summary:{state,title:titles[state],support,counter,next},socialComparison:joinText};
}
