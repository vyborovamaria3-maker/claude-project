// Deterministic read-only dossier from the already loaded, mint-scoped source results.
import type {AnalysisData} from "../../app/trade/analysis/page";
import type {SourceSnapshot} from "./unified-source-coordinator";
import type {UnifiedValues,UnifiedKolResponse} from "./unified-source-loaders";
import {chainRows,publicSources,smartRows,type Trade,type Post,type Synthesis} from "./command-center-synthesis.ts";
import {publicExcerpt} from "./telegram-archive-read.ts";
import {classifyXArchiveRow} from "./x-archive-capsule.mjs";
export type ReportLine={label:string;text:string;href?:string};
export type DossierSection={title:string;lead:string;rows:ReportLine[];scope:string};
export type Dossier={coverage:string;sections:DossierSection[];scenarios:ReportLine[]};
type RecordData=Record<string,unknown>;
const obj=(x:unknown):RecordData=>x!==null&&typeof x==="object"&&!Array.isArray(x)?x as RecordData:{};
const arr=(x:unknown):unknown[]=>Array.isArray(x)?x:[];
const addr=(s:unknown):s is string=>typeof s==="string"&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
const hash=(s:unknown):s is string=>typeof s==="string"&&/^[0-9a-f]{64}$/.test(s);
const handle=(s:unknown):s is string=>typeof s==="string"&&/^[a-zA-Z0-9_]{1,15}$/.test(s);
const postId=(s:unknown):s is string=>typeof s==="string"&&/^[1-9][0-9]{0,23}$/.test(s);
const num=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v);
const pos=(v:unknown):v is number=>num(v)&&v>0;
const int=(v:unknown):v is number=>num(v)&&Number.isSafeInteger(v)&&v>=0;
const time=(v:unknown):v is number=>num(v)&&v>=946684800000&&v<=Date.now()+300000;
const tsec=(v:unknown):number|null=>num(v)&&time(v*1000)?v*1000:null;
const minute=60000,hour=60*minute;
const SOL="So11111111111111111111111111111111111111112";
const short=(a:string)=>a.slice(0,5)+"…"+a.slice(-4);
const fmt=(n:number)=>new Intl.NumberFormat("ru-RU",{maximumSignificantDigits:5}).format(n);
const money=(q:string)=>q===SOL?"SOL":short(q);
const duration=(ms:number)=>ms<minute?"менее минуты":ms<hour?Math.round(ms/minute)+" мин":fmt(ms/hour)+" ч";
const stamp=(ms:number)=>new Date(ms).toLocaleString("ru-RU",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});
const percent=(r:number)=>fmt(r*100)+"%";
const line=(label:string,text:string,href?:string):ReportLine=>({label,text,...(href?{href}:{})});
const txUrl=(id:string)=>"https://solscan.io/tx/"+id;
const walletUrl=(id:string)=>"https://solscan.io/account/"+id;
const xUrl=(id:string)=>"https://x.com/i/web/status/"+id;
const scopeOk=(s?:string)=>s==="ready"||s==="empty"||s==="partial";
function walletProfiles(d:AnalysisData|null,rows:Trade[],k:UnifiedKolResponse|null,mint:string):DossierSection {
 const section:DossierSection={title:"Кошельки и качество входов",lead:"Недостаточно подписанных сделок для профиля участников.",rows:[],scope:"Глобальная репутация, владельцы адресов и фактическая доля держателей не установлены."};
 if(!d||!rows.length)return section;
 const grouped=new Map<string,Trade[]>();for(const r of rows){const a=grouped.get(r.who)??[];a.push(r);grouped.set(r.who,a);}
 const sm=[...smartRows(k,mint,"smart").rows,...smartRows(k,mint,"kol").rows],smSet=new Set(sm.map(r=>r.who));
 const met=new Map<string,RecordData>();for(const w of arr(d.wallets)){const o=obj(w);if(addr(o.address))met.set(o.address,o);}
 // Rank by evidenced risk, provider overlap, then count of distinct signatures; never by mixed quote volume.
 const rank=[...grouped].sort((a,b)=>{const weight=([who,events]:[string,Trade[]])=>Number(who===d.dev?.address&&events.some(e=>e.side==="sell"))*20+Number(met.get(who)?.isWashTrader===true)*8+Number(smSet.has(who))*4+Math.min(new Set(events.map(e=>e.id)).size,3);
  return weight(b)-weight(a)||a[0].localeCompare(b[0]);});
 section.lead="В наблюдаемой выборке "+grouped.size+" адресов, без вывода об их владельцах. "+(smSet.size&&rank.some(([a])=>smSet.has(a))?"Есть адреса, совпадающие с лентой KOL/Smart Money; совпадение не доказывает независимые действия.":"Глобальная репутация участников не подтверждена.");
 for(const [who,events] of rank.slice(0,3)){
  const w=met.get(who)??{},buy=events.filter(e=>e.side==="buy"),sell=events.filter(e=>e.side==="sell");
  const count=(r:Trade[])=>new Set(r.map(x=>x.id)).size;
  const dated=events.filter((r):r is Trade & {at:number}=>r.at!==null).sort((a,b)=>a.at-b.at),firstBuy=dated.find(r=>r.side==="buy"),exit=firstBuy?dated.find(r=>r.side==="sell"&&r.at>=firstBuy.at):null;
  const notes=[count(buy)+" подписей покупок, "+count(sell)+" подписей продаж."];
  if(firstBuy&&exit)notes.push("Между наблюдаемым входом и последующей продажей "+duration(exit.at-firstBuy.at)+". Это не полный срок позиции.");
  else if(firstBuy)notes.push("После наблюдаемого входа продажа в этой выборке не установлена.");
  else notes.push("Открытие позиции не подтверждено.");
  for(const q of [...new Set(events.map(e=>e.quote))].slice(0,2)){const es=events.filter(e=>e.quote===q);if(es.every(e=>pos(e.amount))){const net=es.reduce((z,e)=>z+(e.side==="buy"?1:-1)*e.amount!,0);if(num(net))notes.push("Нетто "+(net>0?"+":"")+fmt(net)+" "+money(q)+" (только эти сделки).");}}
  if(who===d.dev?.address&&sell.length)notes.push("Адрес DEV в исходном отчёте; продажа наблюдалась, намерение неизвестно.");
  if(!d.previewCoverage){
   const global=tsec(w.firstSeenGlobal);
   if(w.freshnessVerified===true&&global!==null&&typeof w.isFresh==="boolean")notes.push("Первая активность по проверке источника: "+stamp(global)+(w.isFresh?". Источник пометил свежим.":". Источник не пометил свежим."));
   if(w.balanceVerified===true&&num(w.solBalance)&&w.solBalance>=0)notes.push("Проверенный снимок SOL-баланса: "+fmt(w.solBalance)+" SOL; не остаток этого токена.");
   if(w.pnlMethod==="token-local-fifo-mark-to-market"&&num(w.pnlSol))notes.push(w.pnlComplete===true&&w.historyTruncated===false&&d.summary?.historyTruncated===false?"Локальная FIFO-оценка по этому токену: "+fmt(w.pnlSol)+" SOL (включает оценку открытой позиции).":"FIFO PnL неполон; фактическая прибыль неизвестна.");
   if(w.isWashTrader===true){
    const reasons=arr(w.washReasons).map(r=>typeof r==="string"?r:"").map(r=>{
      const cycle=/^(\d+) quick buy\/sell cycles \(<(\d+)s\)$/.exec(r);
      const volume=/^Buy\/sell volumes near-equal \((\d+)%\)$/.exec(r);
      const trades=/^(\d+) trades but ~zero net position$/.exec(r);
      return cycle?cycle[1]+" быстрых циклов покупки/продажи (<"+cycle[2]+" сек.)":volume?"близкие объёмы ("+volume[1]+"%)":trades?trades[1]+" сделок при близкой к нулевой позиции":null;
    }).filter(Boolean).slice(0,3);
    notes.push("Локальная модель отметила возможный wash"+(reasons.length?": "+reasons.join(", "):"")+". Это эвристика, не установленный факт манипуляции.");
   }
   if(typeof w.bundleId==="string"&&w.bundleId&&w.bundleMethod==="synchronous-buy-5s-amount-within-5pct")notes.push("Эвристика bundle: близкие по сумме покупки за 5 секунд, не доказательство одного владельца.");
   if(w.smartClassificationAvailable===true&&w.isSmart===true)notes.push("Есть классификационная метка Smart источника, не рейтинг прибыли.");
  }
  const peers=sm.filter(r=>r.who===who);if(peers.length){const ids=new Set(events.map(x=>x.id));notes.push(peers.some(p=>ids.has(p.id))?"GMGN и блокчейн содержат ту же подпись — это одно наблюдение.":"Адрес также найден в выборке GMGN; подписи различаются, общий контроль не установлен.");}
  section.rows.push(line(short(who),notes.join(" "),walletUrl(who)));
 }
 const dev=rank.some(([who,events])=>who===d.dev?.address&&events.some(e=>e.side==="sell"));
 if(d.previewCoverage)section.scope="Helius, "+d.previewCoverage.recordsRead+" транз. по адресу: полный PnL, глобальный возраст, балансы и владение не возвращены в этом режиме.";
 else section.scope="Локальный профиль по этому mint, часть метрик эвристические. Это не рейтинг кошельков по истории всех токенов.";
 if(dev)section.scope+=" Продажа DEV — факт сделки, не доказательство его намерений.";
 return section;
}
type PriceWitness={id:string;who:string;at:number;phase:string;proof:string;prior:{from:number;to:number;gain:number}|null;windows:{h:number;entry:number;exit:number;returnGross:number;volume:number}[];thin:number};
function validPrice(raw:unknown,h:number,when:number):{window:PriceWitness["windows"][number]|null;thin:boolean} {
 const p=obj(raw);
 if(!time(p.entryAt)||!time(p.exitAt)||p.entryAt<when||p.entryAt>when+5*minute||p.exitAt-p.entryAt<h*hour||p.exitAt-p.entryAt>h*hour+5*minute||
    !pos(p.entryUsd)||!pos(p.exitUsd)||!pos(p.entryVolumeUsd)||!pos(p.exitVolumeUsd)||!num(p.grossReturn))return {window:null,thin:false};
 const result=p.exitUsd/p.entryUsd-1;
 if(!num(result)||Math.abs(result-p.grossReturn)>Math.max(1,Math.abs(result))*1e-8)return {window:null,thin:false};
 const depth=Math.min(p.entryVolumeUsd,p.exitVolumeUsd);
 if(p.quality==="thin_candle"||depth<100)return {window:null,thin:true};
 if(p.quality!=="observed_price")return {window:null,thin:false};
 return {window:{h,entry:p.entryAt,exit:p.exitAt,returnGross:result,volume:depth},thin:false};
}
function verifiedPrior(raw:unknown,at:number):PriceWitness["prior"] {
 const p=obj(raw);if(!time(p.fromAt)||!time(p.toAt)||p.fromAt>p.toAt||p.fromAt<Math.floor(at/(5*minute))*5*minute-24*hour||p.toAt+5*minute>at||
 !pos(p.fromUsd)||!pos(p.toUsd)||!num(p.gain)||!num(p.fromVolumeUsd)||!num(p.toVolumeUsd)||Math.min(p.fromVolumeUsd,p.toVolumeUsd)<100||p.quality!=="observed_price")return null;
 const gain=p.toUsd/p.fromUsd-1;if(!num(gain)||Math.abs(gain-p.gain)>Math.max(1,Math.abs(gain))*1e-8)return null;
 return {from:p.fromAt,to:p.toAt,gain};
}
function campaignReport(mint:string,d:AnalysisData|null,x:UnifiedValues["twitter"]|null){
 const section:DossierSection={title:"Авторы, момент публикаций и цена",lead:"Нет подтверждённых ценовых окон после точных публикаций.",scope:"Архив не равен всему X. Свечи дают условное изменение цены; это не личная прибыль автора и не гарантия исполнимости сделок.",rows:[]};
 const c=d?.campaignAssessment,witness:PriceWitness[]=[],authors=new Set<string>(),ids=new Set<string>();
 if(c?.version!=="token-campaign-v1"||c.mint!==mint||c.status!=="available"||!c.available)return {section,witness};
 const literal=new Set((x?.records??[]).filter(r=>classifyXArchiveRow(r)==="archive_literal"&&postId(r.id)&&r.publicUrl===xUrl(r.id)).map(r=>r.id));
 for(const p of arr(c.records).slice(0,12)){
  const r=obj(p);if(!postId(r.tweetId)||ids.has(r.tweetId)||!handle(r.author)||!time(r.postedAt)||r.earlierContext!==false||!hash(r.textHash)||!publicExcerpt(r.text,mint,literal.has(r.tweetId)))continue;
  ids.add(r.tweetId);authors.add(r.author.toLowerCase());
  if(!hash(r.evidenceHash))continue;
  const windows:PriceWitness["windows"]=[];let thin=0;
  for(const h of [1,24,72]){const v=validPrice(obj(r.outcomes)[String(h)],h,r.postedAt);if(v.thin)thin++;if(v.window)windows.push(v.window);}
  const prior=verifiedPrior(r.prior,r.postedAt);if(!windows.length&&!prior&&!thin)continue;
  witness.push({id:r.tweetId,who:r.author,at:r.postedAt,phase:String(r.phase??""),proof:r.evidenceHash,windows,prior,thin});
 }
 const n=witness.filter(w=>w.windows.length).length,thin=witness.reduce((z,w)=>z+w.thin,0),after=witness.filter(w=>w.phase==="after_prior_jump"&&(w.prior||w.windows.length)),before=witness.filter(w=>w.phase==="before_later_growth"&&w.windows.some(p=>p.returnGross>=.5));
 if(n||after.length){section.lead="В выборке "+n+" постов с допустимыми ценовыми окнами. "+(after.length?"Есть публикации после наблюдавшегося роста.":before.length?"Есть публикации до последующего наблюдавшегося роста.":"Порядок события и изменения цены установлен лишь для приведённых окон.");}
 else if(ids.size)section.lead="Точный адрес подтверждён в "+ids.size+" постах; для вывода о реакции цены пригодных окон нет.";
 const selected=[...witness].sort((a,b)=>Number(!!b.prior)-Number(!!a.prior)||b.windows.length-a.windows.length||a.at-b.at).slice(0,3);
 for(const w of selected){
  const info=["Пост "+stamp(w.at)+"."];
  if(w.prior)info.push("Наблюдаемый отрезок до поста: "+stamp(w.prior.from)+"–"+stamp(w.prior.to)+", цена изменилась на "+percent(w.prior.gain)+". Не весь максимум рынка.");
  if(w.windows.length)info.push("После поста: "+w.windows.map(p=>p.h+"ч "+(p.returnGross>0?"+":"")+percent(p.returnGross)+" (меньший объём свечи "+fmt(p.volume)+" USD)").join("; ")+". Изменение цены, не PnL.");
  if(w.thin)info.push("Тонкие свечи исключены из оценки: "+w.thin+".");
  info.push("Проверенное сервером свидетельство "+w.proof.slice(0,10)+"… (GeckoTerminal, 5 мин, USD).");
  section.rows.push(line("@"+w.who,info.join(" "),xUrl(w.id)));
 }
 const groups=arr(c.groups).map(obj).filter(g=>g.tokenConfirmed===true&&hash(g.id)&&int(g.spanSeconds)&&g.spanSeconds<=900);
 const pairs=arr(c.pairs).map(obj).filter(g=>int(g.distinctCa)&&g.distinctCa>=2);
 const trios=arr(c.trios).map(obj).filter(g=>int(g.distinctCa)&&g.distinctCa>=2);
 const patterns=[...groups.map(g=>({...g,kind:"group"})),...pairs.map(g=>({...g,kind:"pair"})),...trios.map(g=>({...g,kind:"trio"}))] as (RecordData & {kind:string})[];
 const match=patterns.find(g=>{const a=arr(g.authors);return a.length>=2&&a.every(handle)&&a.filter(h=>authors.has(h.toLowerCase())).length>=2;});
 if(match){const labels=arr(match.authors).filter(handle).slice(0,4).map(h=>"@"+h).join(", ");
 section.rows.push(line("Повторяемость авторов",labels+(match.kind==="group"&&int(match.spanSeconds)?" — архивное окно "+match.spanSeconds+" сек.":int(match.distinctCa)?" — совместные упоминания "+match.distinctCa+" разных CA.":".")+" Близость публикаций не подтверждает оплату, договорённость или общего владельца."));}
 if(thin)section.scope+=" Тонких окон исключено: "+thin+".";
 if(after.length&&before.length)section.scope+=" В архиве встречаются и публикации после роста, и более ранние; оценка автора как всегда «раннего» не подтверждена.";
 return {section,witness};
}
function chronology(rows:Trade[],posts:Post[],witness:PriceWitness[]):DossierSection {
 const section:DossierSection={title:"Хронология: пост → сделки → цена",lead:"Проверяемая последовательность всех трёх событий пока не установлена.",rows:[],scope:"Порядок во времени не означает причину. История подписанных сделок и публичных постов частичная."};
 const distinct=new Map<string,Post>();for(const p of posts)if(p.at!==null&&!distinct.has(p.url))distinct.set(p.url,p);
 const sorted=rows.filter((r):r is Trade&{at:number}=>r.at!==null).sort((a,b)=>a.at-b.at);let complete=0;
 const candidates=[...distinct.values()].map(p=>{
   const t=sorted.find(r=>r.at>=p.at!&&r.at<=p.at!+hour),w=witness.find(v=>xUrl(v.id)===p.url);
   return {p,t,priority:!!(t&&w?.windows.some(q=>q.exit>=t.at))};
 }).sort((a,b)=>Number(b.priority)-Number(a.priority)||a.p.at!-b.p.at!);
 for(const {p,t} of candidates){
  if(!t)continue;
  const who=p.who??"Публичный пост";const w=witness.find(v=>xUrl(v.id)===p.url);
  // A TG post cannot inherit a price outcome anchored to a different X post.
  const window=w?.windows.find(q=>q.exit>=t.at);
  if(window)complete++;
  const info=who+" · "+stamp(p.at!)+"; подписанная "+(t.side==="buy"?"покупка":"продажа")+" "+short(t.who)+" через "+duration(t.at-p.at!)+(window?"; подтверждённое USD-окно завершилось "+stamp(window.exit)+" ("+percent(window.returnGross)+" за "+window.h+"ч от ценового якоря поста).":"; подходящее ценовое окно для этого поста не подтверждено.");
  section.rows.push(line(p.url.startsWith("https://t.me/")?"Telegram":"X",info,p.url));
  section.rows.push(line("Транзакция",short(t.id)+" · "+stamp(t.at),txUrl(t.id)));
  if(section.rows.length>=4)break;
 }
 if(complete)section.lead="Есть цепочка с подтверждёнными метками времени и ценовым окном; причинную связь установить нельзя.";
 else if(section.rows.length)section.lead="Публичное сообщение и последующая подписанная сделка попали в одно окно 60 минут; реакция цены не установлена.";
 return section;
}
const allowedTags:Record<string,string>={sniper:"sniper",fresh:"fresh",whale:"whale",smart_money:"Smart Money",kol:"KOL",bot:"bot",bundler:"bundler",insider:"insider"};
const actions:Record<string,string>={open:"открытие",increase:"увеличение",decrease:"уменьшение",close:"закрытие",buy:"покупка",sell:"продажа",add:"увеличение",reduce:"уменьшение"};
function providerProfiles(k:UnifiedKolResponse|null,mint:string,rows:Trade[]):DossierSection {
 const s:DossierSection={title:"Когорты KOL / Smart Money",lead:"Именованные профили и покрытие FOMO не подтверждены.",rows:[],scope:"Метки и действия GMGN — классификация поставщика, не доказательство доходности или связи трейда с FOMO."};
 if(!k?.available||!k.configured)return s;
 const valid=[...smartRows(k,mint,"smart").rows,...smartRows(k,mint,"kol").rows],eventKeys=new Set(valid.map(r=>[r.who,r.id,r.side].join(":"))),printed=new Set<string>();
 const all=[...k.smartMoneyTrades,...k.kolTrades];
 for(const row of all){const key=[row.maker,row.transactionHash,row.side].join(":");if(row.tokenAddress!==mint||!eventKeys.has(key)||printed.has(key))continue;printed.add(key);
  const tags=arr(row.tags).filter((tag):tag is string=>typeof tag==="string"&&Object.hasOwn(allowedTags,tag.toLowerCase())).map(tag=>allowedTags[tag.toLowerCase()]);
  const name=typeof row.twitterUsername==="string"?row.twitterUsername.replace(/^@/,""):"";
  const action=typeof row.positionAction==="string"&&Object.hasOwn(actions,row.positionAction.toLowerCase())?actions[row.positionAction.toLowerCase()]:"";
  const links=rows.filter(r=>r.who===row.maker);
  if(!tags.length&&!action&&!links.length&&!handle(name))continue;
  const notes=["Подписанная "+(row.side==="buy"?"покупка":"продажа")+"."];
  if(action)notes.push("Действие позиции по GMGN: "+action+".");
  if(tags.length)notes.push("Метки поставщика: "+[...new Set(tags)].join(", ")+".");
  if(handle(name))notes.push("Профиль, указанный поставщиком: @"+name+"; принадлежность кошелька не доказана.");
  if(links.length)notes.push(links.some(r=>r.id===row.transactionHash)?"Та же подпись встречается в блокчейне — не отдельный сигнал.":"Адрес совпадает с блокчейном, подпись отличается.");
  s.rows.push(line(short(row.maker),notes.join(" "),walletUrl(row.maker)));if(s.rows.length>=3)break;
 }
 if(s.rows.length)s.lead="Есть сопоставимые адреса / метки источника. "+(k.stale||k.gmgnStatus==="partial"?"Срез устарел или неполон; текущая динамика не установлена.":"Наблюдаемую роль адреса нельзя считать подтверждённой репутацией.");
 return s;
}
export function analysisReport(mint:string,data:AnalysisData|null,snap:SourceSnapshot<UnifiedValues>,synthesis:Synthesis):Dossier{
 const d=data?.mint===mint?data:null,s=snap.mint===mint?snap.slots:null;
 const x=scopeOk(s?.twitter.phase)&&s?.twitter.data?.mint===mint?s.twitter.data:null;
 const fresh=scopeOk(s?.twitterLive?.phase)&&s?.twitterLive?.data?.mint===mint?s.twitterLive.data:null;
 const a=scopeOk(s?.telegramArchive.phase)?s?.telegramArchive.data??null:null;
 const t=scopeOk(s?.telegramLive.phase)&&s?.telegramLive.data?.verified_session&&s.telegramLive.data.mint===mint?s.telegramLive.data:null;
 const k=scopeOk(s?.kol.phase)&&s?.kol.data?.mint===mint?s.kol.data:null;
 const rows=chainRows(mint,d),publics=publicSources(mint,d,x,a,t,fresh),priced=campaignReport(mint,d,x);
 const priceCount=priced.witness.filter(w=>w.windows.length).length;
 const smart=smartRows(k,mint,"smart"),kol=smartRows(k,mint,"kol");
 const coverage=[rows.length?"Блокчейн: "+new Set(rows.map(r=>r.id)).size+" подписей":"Блокчейн: нет проверенных подписей",publics.x.length?"X: "+publics.x.length+" точных постов":"X: нет подтверждённых постов",publics.tg.length?"TG: "+publics.tg.length+" публичных совпадений":"TG: нет подтверждённых совпадений",smart.rows.length||kol.rows.length?"GMGN: частичная выборка":"GMGN: нет подтверждённых записей"].join(" · ");
 const scenarios:ReportLine[]=[];
 if(synthesis.state==="mixed")scenarios.push(line("Условие снятия противоречия","Нужны следующие независимые сделки тех же и других адресов в общем окне: одно направление без встречных действий. Текущие противоположные подписи остаются фактом."));
 else if(synthesis.state==="buy_observed"||synthesis.state==="sell_observed")scenarios.push(line("Что опровергнет одностороннюю картину","Независимая встречная подписанная сделка в сопоставимом окне, продажа DEV или обнаруженное пересечение одних и тех же подписей."));
 else scenarios.push(line("Что изменит оценку","Получить следующую независимую подписанную сделку с датой, стороной и котировкой, а не только повтор записи или публикацию."));
 if(publics.x.length||publics.tg.length)scenarios.push(line("Проверка социального сигнала",priceCount?"Сопоставить новый точный пост, независимую сделку и завершённое USD-окно с достаточным объёмом; при повторе источника не считать его дополнительным подтверждением.":"Проверить дату и автора точной публикации, затем соответствующую сделку и завершённое ценовое окно. Без этого нельзя судить о реакции рынка."));
 if(rows.length)scenarios.push(line("Условия устойчивости","Сравнивать следующую выборку с этой по той же котировке и одинаковому временному окну; проверить исключённые сделки, распределение держателей и отсутствие дублированных подписей."));
 else scenarios.push(line("Ограничение","Отсутствие результата не является отсутствием торгов. Пока неизвестны концентрация, полный PnL и реальная сила спроса."));
 return {coverage,sections:[walletProfiles(d,rows,k,mint),priced.section,chronology(rows,[...publics.x,...publics.tg],priced.witness),providerProfiles(k,mint,rows)],scenarios};
}
