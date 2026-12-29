import type {AnalysisData} from "../../app/trade/analysis/page";
import type {SourceSnapshot} from "./unified-source-coordinator";
import type {UnifiedValues,UnifiedKolResponse,XArchive,TgLiveReport} from "./unified-source-loaders";
import {classifyXArchiveRow} from "./x-archive-capsule.mjs";
import {publicPostUrl, type TelegramArchive} from "./telegram-archive-read.ts";
import {publicExcerpt,observedTopic} from "./command-center-public-text.ts";
export type Finding={headline:string; evidence:{text:string;href?:string}[];limit:string;scope:string};
const addr=(v:unknown):v is string=>typeof v==="string"&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);
const sign=(v:unknown):v is string=>typeof v==="string"&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(v);
const twId=(v:unknown):v is string=>typeof v==="string"&&/^[1-9][0-9]{0,23}$/.test(v);
const handle=(v:unknown)=>typeof v==="string"&&/^@?[A-Za-z0-9_]{1,15}$/.test(v)?"@"+v.replace(/^@/,""):null;
const shrink=(s:string)=>s.slice(0,5)+"…"+s.slice(-4);
const txUrl=(s:string)=>"https://solscan.io/tx/"+s;
const accountUrl=(s:string)=>"https://solscan.io/account/"+s;
const postUrl=(id:string)=>"https://x.com/i/web/status/"+id;
const no=(headline:string,limit:string,scope:string):Finding=>({headline,evidence:[],limit,scope});
const n=(x:unknown):x is number=>typeof x==="number"&&Number.isFinite(x)&&x>=0;
const usd=(x:number)=>new Intl.NumberFormat("ru-RU",{style:"currency",currency:"USD",maximumFractionDigits:x<.01&&x>0?6:2}).format(x);
const sol="So11111111111111111111111111111111111111112";
const fit=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
function chain(mint:string,d:AnalysisData|null):Finding{
  if(!d)return no("Пока нельзя определить, какие кошельки вошли в токен.","Нет подтверждённых сделок, на которых можно основать вывод о входе.","Блокчейн · нет результата по адресу");
  const p=d.previewCoverage,dev=addr(d.dev?.address)?d.dev!.address:null;
  if(p){
    const unique=new Map<string,NonNullable<typeof p.confirmedSwaps>[number]>();
    for(const r of Array.isArray(p.confirmedSwaps)?p.confirmedSwaps:[]){
      if(!r||r.baseMint!==mint||!addr(r.trader)||!addr(r.quoteMint)||!sign(r.signature)||!["buy","sell"].includes(r.side)||
        !(n(r.baseAmount)&&r.baseAmount>0&&n(r.quoteAmount)&&r.quoteAmount>0)||!["pump_amm_exact_event_settlement","pump_bonding_curve_settlement"].includes(r.source)||
        (r.quoteMint===sol?r.status!=="verified_sol_swap":r.status!=="verified_other_quote_swap"))continue;
      // One signature may settle more than one event; suppress only the same trade.
      const id=[r.signature,r.trader,r.side,r.quoteMint,r.baseAmountRaw??r.baseAmount,r.quoteAmountRaw??r.quoteAmount].join(":");if(!unique.has(id))unique.set(id,r);
    }
    const rows=[...unique.values()].sort((a,b)=>b.timestamp-a.timestamp);
    const buy=rows.filter(v=>v.side==="buy"),sell=rows.filter(v=>v.side==="sell"),devSell=sell.find(v=>v.trader===dev);
    const describe=(r:typeof rows[number],developer=false)=>({text:(developer?"DEV ":r.side==="buy"?"Покупатель ":"Продавец ")+shrink(r.trader)+" · "+(r.quoteMint===sol?"котировка SOL":"другая котировка "+shrink(r.quoteMint)),href:txUrl(r.signature)});
    const first=devSell??buy[0]??sell[0],second=first&&(rows.find(r=>r.trader!==first.trader&&r.side!==first.side)??rows.find(r=>r.trader!==first.trader));
    const result:Finding={headline:devSell?"Кошелёк разработчика продал токен в наблюдаемой сделке.":buy.length&&sell.length?"Есть и входы, и выходы: сделки идут в обе стороны.":buy.length?"В проверенных сделках видны покупки; продаж в этой выборке не видно.":sell.length?"В проверенных сделках видны продажи; покупок в этой выборке не видно.":"В доступной выборке нельзя подтвердить, кто покупал или продавал.",
       evidence:[...(first?[describe(first,first===devSell)]:[]),...(second?[describe(second)]:[])],limit:devSell?"Продажа DEV заслуживает проверки, но не доказывает скам.": "Репутация и доля владения этих кошельков не подтверждены. По одной выборке решение о покупке не обосновано.",
       scope:"Helius · "+(n(p.recordsRead)?p.recordsRead+" транз. по адресу":"ограниченная выборка")+(p.hasMore?" · история неполная":" · не весь рынок")};
    return result;
  }
  const wallets=(Array.isArray(d.wallets)?d.wallets:[]).filter(w=>w&&addr(w.address)), buyers=wallets.filter(w=>n(w.buys)&&w.buys>0),sellers=wallets.filter(w=>n(w.sells)&&w.sells>0);
  const devExit=sellers.find(w=>w.address===dev), suspicious=buyers.find(w=>w.isWashTrader===true),cluster=buyers.find(w=>typeof w.bundleId==="string"&&w.bundleId.length>0), smart=buyers.find(w=>w.isSmart===true);
  const key=devExit??suspicious??cluster??smart??buyers[0]??sellers[0];
  const counterpart=wallets.find(w=>key&&w.address!==key.address&&((w.buys||0)>0||(w.sells||0)>0));
  return {headline:devExit?"В истории есть продажа кошелька разработчика.":suspicious?"Среди покупателей есть адрес с признаком круговой торговли.":cluster?"Среди покупателей есть адрес из связанной группы сделок.":smart?"Среди покупателей есть адрес с расчётной меткой Smart.":buyers.length?"История показывает покупателей, но не подтверждает их репутацию.":sellers.length?"В истории видны продажи, вход покупателя не подтверждён.":"Недостаточно данных, чтобы определить входящие кошельки.",
    evidence:[key,counterpart].filter((w):w is NonNullable<typeof key>=>!!w).map(w=>({text:(w.address===dev?"DEV ":"Кошелёк ")+shrink(w.address)+" · "+w.buys+" покупок / "+w.sells+" продаж",href:accountUrl(w.address)})),
    limit:devExit?"Сверьте объём выхода в деталях; одна продажа не объясняет намерения.":suspicious||cluster?"Это признак по данным классификатора, а не доказанная координация.":smart?"Smart — метка классификатора, не гарантия прибыли.":"История сделок не доказывает распределение владения или безопасность покупки.",scope:d.truncated||d.summary?.historyTruncated?"История сделок · выборка ограничена":"История сделок по этому адресу"};
}
type PublicRef={who:string;href:string;text:string|null;topic:string|null;postJump?:boolean;at:number};
function xFinding(mint:string,d:AnalysisData|null,x:XArchive|null,live:import("./x-live-view").XLiveReport|null=null):Finding{
  const fresh=live?.rows.filter(r=>r.kind==="exact_mint"&&r.visibility==="public_guest_verified")??[];
  if(fresh.length)return {headline:"Свежий публичный поиск X подтверждает точный адрес токена.",evidence:fresh.slice(0,2).map(r=>({text:"@"+r.handle+" · точный контракт",href:r.url})),limit:"Ограниченная публично подтверждённая выборка. Тикер и архивные связи отдельно; не подтверждает позицию автора или доходность.",scope:"X · свежий публичный поиск, не весь X"};
  const c=d?.campaignAssessment, records=c?.version==="token-campaign-v1"&&c.mint===mint&&c.available===true&&c.status==="available"&&Array.isArray(c.records)?c.records.slice(0,12):[];
  const xrows=(x?.records??[]).filter(r=>twId(r.id)&&r.publicUrl===postUrl(r.id)),exact=xrows.filter(r=>classifyXArchiveRow(r)==="archive_literal");
  const exactIDs=new Set(exact.map(r=>r.id));const found=new Map<string,PublicRef>();
  for(const r of records){
    const who=handle(r?.author);
    if(!r||!who||!twId(r.tweetId)||!fit(r.textHash)||r.earlierContext!==false||!Number.isSafeInteger(r.postedAt)||r.postedAt<946684800000)continue;
    const excerpt=publicExcerpt(r.text,mint,exactIDs.has(r.tweetId));if(!excerpt)continue;
    found.set(r.tweetId,{who,href:postUrl(r.tweetId),text:excerpt,topic:observedTopic(excerpt),postJump:r.phase==="after_prior_jump"&&fit(r.evidenceHash),at:r.postedAt});
  }
  for(const r of exact){if(!found.has(r.id))found.set(r.id,{who:handle(r.handle)??"Автор не указан",href:r.publicUrl,text:null,topic:null,at:r.postedAt??0});}
  const top=[...found.values()].sort((a,b)=>Number(!!b.text)-Number(!!a.text)||b.at-a.at).slice(0,2);
  if(!top.length){
    if(xrows.length){const r=xrows[0];return {headline:"Архив связал посты с токеном по контексту, но точный адрес не подтверждён.",evidence:[{text:(handle(r.handle)??"Публикация")+" · контекстная связь",href:r.publicUrl}],limit:"Нельзя приписать этим авторам рекомендацию или позицию по токену.",scope:"X · локальный архив, не весь X"};}
    return no(x?"В проверенном архиве нет поста с подтверждённым адресом.":"Нет данных, кто писал об этом токене в X.","Это не означает, что обсуждения нет; тональность не измерена.","X · архив публикаций");
  }
  const t=top[0],who=t.who==="Автор не указан"?"В публичном посте":t.who;
  return {headline:t.topic?(who+" обсуждает тему «"+t.topic+"».").replace("В публичном посте обсуждает","В публичном посте обсуждают"):t.text?who+" упоминает токен в публикации.":who==="В публичном посте"?"В публичном посте найден точный адрес.":who+" публикует точный адрес токена.",
    evidence:top.map(r=>({text:r.who+(r.text?": «"+r.text+"»":" · точный адрес, без текста"),href:r.href})),
    limit:top.some(r=>r.postJump)?"Для одного поста подтверждено: рост цены предшествовал публикации. Это не прогноз.":t.text?"Слова автора не доказывают заявленное; тональность аудитории не измерена.":"Текста в этой выборке нет: тема и позиция автора неизвестны.",scope:"X · подтверждённая связь с адресом, не весь X"};
}
function tgFinding(a:TelegramArchive|null,t:TgLiveReport|null):Finding{
  const channels=new Set(t?.sources.filter(s=>s.status==="checked_bounded").map(s=>s.channel.toLowerCase())??[]);
  const getChannel=(u:string)=>"@"+new URL(u).pathname.split("/")[1];
  const checked=new Set<string>();for(const row of t?.rows??[]){const u=publicPostUrl(row.source_url);if(u&&channels.has(getChannel(u).toLowerCase()))checked.add(u.toLowerCase());}
  if(t?.global_public?.status==="checked_bounded")for(const row of t.global_public.rows){const u=publicPostUrl(row.source_url);if(u)checked.add(u.toLowerCase());}
  // Only surface archived words if an independent checked public result confirms the exact same public post.
  const posts=new Map<string,PublicRef>();
  if(a?.kind==="records")for(const e of a.posts??[]){const u=publicPostUrl(e.url);if(!u)continue;const text=checked.has(u.toLowerCase())&&typeof e.publicExcerpt==="string"?e.publicExcerpt:null;posts.set(u.toLowerCase(),{who:getChannel(u),href:u,text,topic:text?observedTopic(text):null,at:e.at?Date.parse(e.at)||0:0});}
  for(const u of checked)if(!posts.has(u))posts.set(u,{who:getChannel(u),href:u,text:null,topic:null,at:0});
  const top=[...posts.values()].sort((a,b)=>Number(!!b.text)-Number(!!a.text)||Number(checked.has(b.href.toLowerCase()))-Number(checked.has(a.href.toLowerCase()))||b.at-a.at).slice(0,2);
  const scope=channels.size?"Telegram · проверено публичных каналов: "+channels.size+(t?.global_public?.status==="checked_bounded"?" + глобальная ограниченная страница":""):t?.global_public?.status==="checked_bounded"?"Telegram · глобальная ограниченная страница":"Telegram · только доступный архив";
  if(!top.length)return no(channels.size?"В проверенных публичных каналах упоминаний адреса не найдено.":"Не подтверждено, какие Telegram-каналы обсуждают этот токен.",channels.size?"За пределами этих каналов активность неизвестна.":"Пустой или недоступный архив не означает тишину в Telegram.",scope);
  const v=top[0],live=checked.has(v.href.toLowerCase());
  return {headline:v.topic?v.who+" пишет на тему «"+v.topic+"».":live?v.who+" опубликовал адрес токена.":"В архиве сохранена публикация канала "+v.who+".",
    evidence:top.map(r=>({text:r.who+(r.text?": «"+r.text+"»":checked.has(r.href.toLowerCase())?" · подтверждённый публичный пост":" · архивная ссылка"),href:r.href})),
    limit:v.text?"Это позиция канала, не независимое подтверждение. Общая тональность Telegram не измерена.":"Текст не подтверждён: нельзя определить тему, рекламу или торговый призыв.",scope};
}
const tags:Record<string,string>={wash_trader:"возможная круговая торговля",insider:"возможная связь с инсайдером",bundler:"возможный bundle",sniper:"возможный ранний вход"};
function flowFinding(mint:string,k:UnifiedKolResponse|null):Finding{
  const loc=k?.localKol,gm=!!(k?.available&&k.configured&&!["not_configured","unavailable","cache_miss"].includes(k.gmgnStatus??""));
  // Report only a single feed at a time: an order may be present in both KOL and Smart Money.
  const smart=gm?k!.smartMoneyTrades.filter(r=>r.tokenAddress===mint):[],kol=gm?k!.kolTrades.filter(r=>r.tokenAddress===mint):[];
  const source=smart.length?"Smart Money":"KOL",input=smart.length?smart:kol;
  if(input.length){
    const dedupe=new Map<string,typeof input[number]>();let proof=true;
    for(const [i,r] of input.entries()){
      if(!sign(r.transactionHash)||!addr(r.maker)||!["buy","sell"].includes(r.side)||!n(r.amountUsd)||r.amountUsd===0)proof=false;
      const key=sign(r.transactionHash)?r.transactionHash+":"+r.maker+":"+r.side:String(i);
      if(dedupe.has(key)&&dedupe.get(key)?.amountUsd!==r.amountUsd)proof=false;
      if(!dedupe.has(key))dedupe.set(key,r);
    }
    const rows=[...dedupe.values()],b=rows.filter(r=>r.side==="buy"),s=rows.filter(r=>r.side==="sell");
    const bought=b.reduce((z,r)=>z+(n(r.amountUsd)?r.amountUsd:0),0),sold=s.reduce((z,r)=>z+(n(r.amountUsd)?r.amountUsd:0),0), net=bought-sold;
    proof=proof&&Number.isFinite(net)&&n(bought)&&n(sold);
    const first=rows.find(r=>sign(r.transactionHash)&&addr(r.maker))??rows[0],risk=rows.flatMap(r=>r.tags??[]).filter(tag=>Object.hasOwn(tags,tag))[0];
    const label=proof?net>0?"В выборке "+source+" покупки в USD превышают продажи.":net<0?"В выборке "+source+" продажи в USD превышают покупки.":"В выборке "+source+" суммы покупок и продаж совпали.":b.length&&s.length?source+" отмечает и покупки, и продажи; чистый поток не подтверждён.":b.length?source+" отмечает покупки; надёжного чистого потока нет.":s.length?source+" отмечает продажи; надёжного чистого потока нет.":"Направление движения средств не подтверждено.";
    return {headline:label,evidence:[...(proof?[{text:"Покупки "+usd(bought)+" · продажи "+usd(sold)+" · нетто "+(net>0?"+":net<0?"−":"")+usd(Math.abs(net))}]:[]),...(addr(first.maker)?[{text:"GMGN · "+source+" "+shrink(first.maker)+(first.side==="buy"?" · покупка":first.side==="sell"?" · продажа":""),href:sign(first.transactionHash)?txUrl(first.transactionHash):accountUrl(first.maker)}]:[])],
      limit:risk?"Метка GMGN: "+tags[risk]+". Это признак, не установленный факт. Связь с FOMO не подтверждена.":"Это классификация GMGN, не полный поток и не прибыль кошелька. События FOMO отдельно не подтверждены.",scope:"GMGN · выборка "+source+(k?.stale?" · устарела":"")};
  }
  if(loc&&loc.status!=="unavailable"&&loc.status!=="empty"){
    const actor=loc.actors.find(a=>a.verified===true&&handle(a.handle)),w=loc.windows?.["24h"];
    const history=loc.status==="historical";
    return {headline:history?"Есть историческая активность KOL, но новый вход не подтверждён.":"Локальный архив фиксирует активность KOL; долларовый поток не подтверждён.",
      evidence:[...(actor?[{text:"Архивный профиль "+handle(actor.handle)+" · событий: "+actor.trades}]:[]),...(!history&&w&&n(w.buy_event_count)&&n(w.sell_event_count)?[{text:"24 ч · событий покупки: "+w.buy_event_count+" / продажи: "+w.sell_event_count}]:[])],
      limit:"Архив не доказывает текущую позицию, PnL или связь с FOMO.",scope:"Локальный архив KOL · не полный рынок"};
  }
  return no("Не подтверждён ни вход Smart Money, ни сигнал FOMO по этому токену.","Нет оснований считать, что крупные кошельки вошли или вышли.",gm?"GMGN · доступная выборка без подтверждённых сделок":"GMGN / FOMO · нет подтверждённых данных по адресу");
}
export function insights(mint:string,data:AnalysisData|null,snap:SourceSnapshot<UnifiedValues>){
  const d=data?.mint===mint?data:null,s=snap.mint===mint?snap.slots:null;
  const usable=(ph?:string)=>ph==="ready"||ph==="partial"||ph==="empty";
  const x=usable(s?.twitter.phase)&&s?.twitter.data?.mint===mint?s.twitter.data:null;
  const fresh=usable(s?.twitterLive?.phase)&&s?.twitterLive?.data?.mint===mint?s.twitterLive.data:null;
  const a=usable(s?.telegramArchive.phase)?s?.telegramArchive.data??null:null;
  const t=usable(s?.telegramLive.phase)&&s?.telegramLive.data?.verified_session&&s.telegramLive.data.mint===mint?s.telegramLive.data:null;
  const k=usable(s?.kol.phase)&&s?.kol.data?.mint===mint?s.kol.data:null;
  return {blockchain:chain(mint,d),twitter:xFinding(mint,d,x,fresh),telegram:tgFinding(a,t),kols:flowFinding(mint,k)};
}
