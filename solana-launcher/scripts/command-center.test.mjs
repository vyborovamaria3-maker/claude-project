import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {BLOCKS,STORAGE_KEY,defaultLayout,changeLayout,parseLayout,readLayout,writeLayout} from "../lib/trade/command-center-layout.ts";
import {overviewModel} from "../lib/trade/command-center-model.ts";
import {marketCells} from "../lib/trade/command-center-market.ts";
const mint = "1".repeat(32), other = "2".repeat(32), t = 1766440800000;
const slot = (phase="idle",data=null,options={})=>({phase,data,cached:false,checkedAt:null,...options});
const snapshot = (slots={},which=mint)=>({mint:which,requestId:null,slots:{telegramArchive:slot(),telegramLive:slot(),twitter:slot(),kol:slot(),...slots}});
const values = (card)=>Object.fromEntries(card.metrics);
const model = (data=null,slots={})=>overviewModel(mint,data,snapshot(slots),false);
const read = p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");

test("v1 defaults; wrong schema/version, duplicate/foreign IDs and oversized storage fail closed",()=>{
 const d=defaultLayout();assert.deepEqual(d.order,BLOCKS);
 for(const p of [{},null,{...d,v:0},{...d,order:[...d.order.slice(1),"chart","chart"]},{...d,hidden:["token"]},{...d,collapsed:["chart","chart"]}])assert.deepEqual(parseLayout(JSON.stringify(p)),d);
 for(const raw of [null,"{","x".repeat(2000)])assert.deepEqual(parseLayout(raw),d);
 assert.deepEqual(parseLayout(JSON.stringify({...d,extra:"not-persisted"})),d);
});
test("each block can move, hide, restore and collapse without mutating its state; reset recovers all",()=>{
 for(const id of BLOCKS){
  const base=defaultLayout(),moved=changeLayout(base,{type:"move",id,by:id==="chart"?1:-1});
  assert.notDeepEqual(base.order,moved.order);assert.deepEqual(base.order,BLOCKS);
  const hidden=changeLayout(moved,{type:"hide",id}),closed=changeLayout(hidden,{type:"collapse",id});
  assert.ok(closed.hidden.includes(id)&&closed.collapsed.includes(id));
  assert.deepEqual(changeLayout(changeLayout(closed,{type:"hide",id}),{type:"collapse",id}),moved);
  assert.deepEqual(changeLayout(closed,{type:"reset"}),base);
 }
 const d=defaultLayout();assert.equal(changeLayout(d,{type:"move",id:"chart",by:-1}),d);assert.equal(changeLayout(d,{type:"move",id:"timeline",by:1}),d);
});
test("persists only visual prefs and survives denied storage",()=>{
 let store=new Map();const io={setItem:(k,v)=>store.set(k,v),getItem:k=>store.get(k)??null};
 const prefs=changeLayout(defaultLayout(),{type:"hide",id:"chart"});writeLayout(io,prefs);assert.deepEqual(readLayout(io),prefs);assert.equal(store.size,1);assert.ok(store.has(STORAGE_KEY));
 const denied={getItem(){throw Error()},setItem(){throw Error()}};assert.deepEqual(readLayout(denied),defaultLayout());assert.doesNotThrow(()=>writeLayout(denied,prefs));
});
test("empty, failed and cross-mint sources remain unknown rather than measured zero",()=>{
 const idle=model();for(const card of Object.values(idle.cards))for(const [,v] of card.metrics)assert.equal(v,"—");assert.equal(idle.events.length,0);
 const src=snapshot({twitter:slot("empty",{mint,sampleCount:0,records:[],uniqueHandlesInSample:0})},other);
 assert.equal(overviewModel(mint,{mint:other},src,false,true).cards.twitter.metrics[0][1],"—");
 assert.equal(overviewModel(mint,null,src,false,true).cards.blockchain.state,"Недоступно");
});
test("X archive: contextual and zero links stay distinct from exact posts; no invented timestamps",()=>{
 const rows=[["1","mint_literal","exact",1,t],["2","task_context","probable",0.5,t+1000],["3","mint_literal","exact",1,null],["4","mint_literal","exact",0.5,t+1000]].map(([id,matchMethod,matchLevel,confidence,postedAt])=>({id,matchMethod,matchLevel,confidence,postedAt,publicUrl:"https://x.com/i/web/status/"+id}));
 const r=model(null,{twitter:slot("partial",{mint,records:rows,sampleCount:4,uniqueHandlesInSample:2,cached:true})});
 assert.equal(values(r.cards.twitter)["Архивные связи"],"4");assert.equal(values(r.cards.twitter)["Точные адреса"],"2");assert.equal(r.cards.twitter.cached,true);
 assert.deepEqual(r.events.map(e=>e.id),["x:1"]);assert.equal(values(model(null,{twitter:slot("empty",{mint,records:[],sampleCount:0,uniqueHandlesInSample:0})}).cards.twitter)["Точные адреса"],"0");
});
test("Telegram counts only checked channels and trustworthy post links; never adds archive to live matches",()=>{
 const row={source_url:"https://t.me/fuunpump/1803",occurred_at:new Date(t).toISOString()};
 const tg={mint,verified_session:true,from_cache:true,sources:[{channel:"@fuunpump",status:"checked_bounded"}],rows:[row,row,{...row,source_url:"https://t.me/someother/10"}]};
 const r=model(null,{telegramArchive:slot("partial",{kind:"records",returned:2}),telegramLive:slot("partial",tg,{checkedAt:t})});
 assert.equal(values(r.cards.telegram)["Публичные посты"],"1");assert.equal(values(r.cards.telegram)["Строки архива"],"2");assert.equal(r.events.length,1);assert.equal(r.cards.telegram.cached,true);
 assert.equal(values(model(null,{telegramLive:slot("unavailable",{...tg,verified_session:false})}).cards.telegram)["Публичные посты"],"—");
 assert.equal(values(model(null,{telegramLive:slot("empty",{...tg,rows:[]})}).cards.telegram)["Публичные посты"],"0");
});
test("chain preview preserves SOL vs other quotes; no market extrapolation or unclassified timeline",()=>{
 const sol="So11111111111111111111111111111111111111112";
 const row={source:"pump_amm_exact_event_settlement",baseMint:mint,side:"buy",quoteMint:other,status:"verified_other_quote_swap",signature:"4".repeat(88),timestamp:t/1000};
 const data={mint,previewCoverage:{recordsRead:100,verifiedSolSwaps:0,verifiedOtherQuoteSwaps:7,cacheState:"hit",confirmedSwaps:[row,{...row,baseMint:other},{...row,quoteMint:sol},{...row,signature:"invalid"}]},fetchedAt:t};
 const r=model(data);assert.equal(values(r.cards.blockchain)["Сделки в SOL"],"0");assert.equal(values(r.cards.blockchain)["Иная котировка"],"7");assert.equal(r.events.length,1);assert.ok(!r.events[0].label.includes("SOL"));assert.equal(r.cards.blockchain.cached,true);
});
test("GMGN unavailable / stale or partial empty list is unknown, not zero; separate local evidence",()=>{
 const k={mint,configured:false,available:false,gmgnStatus:"not_configured",kolTrades:[],smartMoneyTrades:[],localKol:{status:"empty",historicalEventCount:0}};
 const r=model(null,{kol:slot("partial",k)});assert.equal(values(r.cards.kols)["Сделки KOL"],"—");assert.equal(values(r.cards.kols)["События архива"],"0");
 for(const extra of [{stale:true},{errors:["unavailable"]},{gmgnStatus:"partial"}])assert.equal(values(model(null,{kol:slot("partial",{...k,configured:true,available:true,gmgnStatus:"sample",...extra})}).cards.kols)["Сделки KOL"],"—");
 assert.equal(values(model(null,{kol:slot("ready",{...k,configured:true,available:true,gmgnStatus:"sample"})}).cards.kols)["Сделки KOL"],"0");
});
test("market data omits nulls, invalid and future dates; preserves true zero and tiny USD prices",()=>{
 assert.deepEqual(marketCells({marketCapUsd:"",liquidityUsd:false,createdAt:t+100,volume24hUsd:NaN},t),[]);
 const v=marketCells({priceUsd:"0.00001463",liquidityUsd:0,marketCapUsd:123,createdAt:t-86400000},t);
 assert.equal(v[0].value,"$0.00001463");assert.ok(v.some(x=>x.label==="Ликвидность"&&x.value==="$0.00"));assert.ok(v.some(x=>x.label==="Возраст"&&x.value==="1 дн."));assert.ok(v.some(x=>x.label.includes("FDV")));
});
test("real overview route uses unified snapshots and tab callbacks, gates chart before mount, responsive single column",()=>{
 const parts=read("app/trade/analysis/UnifiedAnalysisPanels.tsx"),page=read("app/trade/analysis/page.tsx"),cc=read("app/trade/analysis/AnalysisCommandCenter.tsx"),css=read("app/trade/analysis/command-center.module.css");
 assert.match(page,/onTab=\{changeTab\}/);assert.match(parts,/<AnalysisCommandCenter mint=\{mint\}/);assert.match(parts,/data=\{data\} sources=\{sources\}/);
 assert.doesNotMatch(cc,/\bfetch\(|runAnalysis\(/);assert.match(cc,/!collapsed && \(!overview \|\| \(!!layout \|\| !isChart\)\)/);
 assert.match(css,/grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);assert.match(css,/@container\(max-width:680px\)\{\.grid\{grid-template-columns:minmax\(0,1fr\)/);
});

import {insights} from "../lib/trade/command-center-insights.ts";
import {normalizeTelegramArchive} from "../lib/trade/telegram-archive-read.ts";
import {publicExcerpt,observedTopic} from "../lib/trade/command-center-public-text.ts";
const input=(d=null,s={},which=mint)=>insights(mint,d,snapshot(s,which));
const maker="5".repeat(32),seller="6".repeat(32),sig1="7".repeat(88),sig2="8".repeat(88),solMint="So11111111111111111111111111111111111111112";
const swap={baseMint:mint,baseAmount:4.2,quoteAmount:2,quoteMint:solMint,trader:maker,signature:sig1,timestamp:t/1000,status:"verified_sol_swap",source:"pump_amm_exact_event_settlement",side:"buy"};
test("findings prefer proven developer exit; forged quote and cross-mint transactions cannot label a wallet",()=>{
 const d={mint,dev:{address:seller},previewCoverage:{recordsRead:100,hasMore:true,confirmedSwaps:[swap,{...swap,trader:seller,signature:sig2,side:"sell"},{...swap,baseMint:other,trader:seller,side:"sell"}]}};
 const good=input(d).blockchain;assert.match(good.headline,/разработчика продал/);assert.equal(good.evidence.length,2);assert.equal(good.evidence[0].href,"https://solscan.io/tx/"+sig2);
 const wrong=input({...d,previewCoverage:{confirmedSwaps:[{...swap,quoteMint:other},{...swap,baseMint:other},{...swap,trader:"unknown"}]}}).blockchain;assert.equal(wrong.evidence.length,0);assert.doesNotMatch(wrong.headline,/продал/);
});
test("full scoped-wallet risk labels are heuristic; never inferred from volume, PnL or an empty array",()=>{
 const d={mint,summary:{},wallets:[{address:maker,buys:1,sells:0,pnlSol:1000,isWashTrader:false,isSmart:false}]};assert.doesNotMatch(input(d).blockchain.headline,/круговой|Smart/);
 d.wallets[0].isWashTrader=true;const r=input(d).blockchain;assert.match(r.headline,/признак/);assert.match(r.limit,/не доказанная/);assert.equal(r.evidence[0].href,"https://solscan.io/account/"+maker);
});
test("actual archived words and post link explain what X author wrote; post-jump is retrospective",()=>{
 const record={tweetId:"12345",author:"alpha",text:"Liquidity is not locked. CA: "+mint,postedAt:t,textHash:"a".repeat(64),evidenceHash:"b".repeat(64),earlierContext:false,phase:"after_prior_jump"};
 const d={mint,campaignAssessment:{version:"token-campaign-v1",mint,status:"available",available:true,records:[record]}};
 const r=input(d).twitter;assert.match(r.headline,/@alpha.*ликвидность/);assert.match(r.evidence[0].text,/not locked/);assert.equal(r.evidence[0].href,"https://x.com/i/web/status/12345");assert.match(r.limit,/предшествовал/);
 const foreign=input({...d,campaignAssessment:{...d.campaignAssessment,mint:other}}).twitter;assert.equal(foreign.evidence.length,0);
 const extra=input({...d,campaignAssessment:{...d.campaignAssessment,records:[{...record,earlierContext:true},{...record,textHash:"wrong"},{...record,text:"Buy now "+other}]}}).twitter;assert.equal(extra.evidence.length,0);
});
test("X context does not imply a token call, author's view, or post topic",()=>{
 const row={id:"5",handle:"@example",publicUrl:"https://x.com/i/web/status/5",postedAt:t,matchMethod:"task_context",matchLevel:"probable",confidence:.5};
 const r=input(null,{twitter:slot("partial",{mint,records:[row]})}).twitter;assert.match(r.headline,/контексту/);assert.match(r.limit,/Нельзя приписать/);
});
test("public Telegram excerpt requires same public post, verified checked channel, literal address and matching archive handle",()=>{
 const u="https://t.me/fuunpump/1803",raw={mint_address:mint,mentions:1,timeline:[{platform:"telegram",source_handle:"@fuunpump",event_type:"token_mention",text:"Обсуждаем листинг: "+mint,source_url:u,occurred_at:new Date(t).toISOString()}]};
 const a=normalizeTelegramArchive(raw,mint),tgr={mint,verified_session:true,sources:[{channel:"@fuunpump",status:"checked_bounded"}],rows:[{source_url:u,occurred_at:new Date(t).toISOString()}]};
 assert.ok(a.posts[0].publicExcerpt);const ok=input(null,{telegramArchive:slot("partial",a),telegramLive:slot("partial",tgr)}).telegram;
 assert.match(ok.headline,/@fuunpump.*листинг/);assert.match(ok.evidence[0].text,/Обсуждаем/);assert.equal(ok.evidence[0].href,u);
 for(const bad of [{...tgr,verified_session:false},{...tgr,mint:other},{...tgr,rows:[{source_url:"https://t.me/fuunpump/123"}]}])assert.doesNotMatch(JSON.stringify(input(null,{telegramArchive:slot("partial",a),telegramLive:slot("partial",bad)}).telegram),/листинг/);
 for(const badRow of [{source_handle:"someother"},{text:"Про другой "+other},{source_url:"https://t.me/+Private"}])assert.equal(normalizeTelegramArchive({...raw,timeline:[{...raw.timeline[0],...badRow}]},mint).posts[0]?.publicExcerpt,undefined);
});
test("literal-address matching is whole, no sensitive strings or private invites, topic is not sentiment",()=>{
 assert.equal(publicExcerpt("Про листинг "+mint+"2",mint),null);assert.equal(publicExcerpt("Пароль: something "+mint,mint),null);
 assert.equal(publicExcerpt("скрытые данные https://t.me/+abc "+mint,mint),null);assert.equal(publicExcerpt("CA: "+mint,mint),null);assert.equal(observedTopic("Liquidity was not locked"),"ликвидность");assert.equal(observedTopic("we win"),null);
});
const gmRow={source:"smartmoney",maker,side:"buy",tokenAddress:mint,amountUsd:100,transactionHash:sig1,tags:["sniper"]};
const gm=(rows,more={})=>({mint,configured:true,available:true,gmgnStatus:"sample",kolTrades:[],smartMoneyTrades:rows,...more});
test("FOMO/Smart: net uses evidenced amounts in ONE feed; duplicate rows or missing data cannot manufacture inflow",()=>{
 const sellRow={...gmRow,side:"sell",amountUsd:40,transactionHash:sig2},r=input(null,{kol:slot("ready",gm([gmRow,gmRow,sellRow],{kolTrades:[gmRow]}))}).kols;
 assert.match(r.headline,/покупки в USD превышают/);assert.match(r.evidence[0].text,/нетто \+60/);assert.match(r.limit,/GMGN.*ранний вход/);
 for(const bad of [{...gmRow,amountUsd:null},{...gmRow,transactionHash:null},{...gmRow,maker:"unknown"},{...gmRow,side:"unknown"},{...gmRow,amountUsd:-1}]){
  const v=input(null,{kol:slot("partial",gm([bad]))}).kols;assert.doesNotMatch(JSON.stringify(v),/нетто|в USD превышают/);
 }
 const conflict=input(null,{kol:slot("partial",gm([gmRow,{...gmRow,amountUsd:200}]))}).kols;assert.doesNotMatch(conflict.headline,/USD/);
});
test("KOL history cannot be called a current buy or attributed to FOMO; cross-mint data never leaks into findings",()=>{
 const data=gm([],{configured:false,available:false,localKol:{status:"historical",actors:[{handle:"example",verified:true,trades:2}],windows:{}}});
 const r=input(null,{kol:slot("partial",data)}).kols;assert.match(r.headline,/новый вход не подтверждён/);assert.match(r.evidence[0].text,/@example/);assert.match(r.limit,/не доказывает/);
 assert.equal(input(null,{kol:slot("partial",data)},other).kols.evidence.length,0);
});
test("actual card renderer prioritizes evidence and risks, no metric wall or provider calls, and leaves original layout in place",()=>{
 const ui=read("app/trade/analysis/AnalysisCommandCenter.tsx"),src=read("lib/trade/command-center-insights.ts"),txt=read("lib/trade/command-center-public-text.ts");
 assert.match(ui,/finding.headline/);assert.match(ui,/finding.evidence/);assert.match(ui,/finding.limit/);assert.doesNotMatch(ui,/card.metrics.map/);assert.doesNotMatch(src+txt,/\bfetch\(|new WebSocket\(|XMLHttpRequest|runAnalysis\(/);
});

test("Telegram reader stays loadable as a standalone ESM data module required by the existing isolated source-spectrum suite",async()=>{
 const {stripTypeScriptTypes}=await import("node:module");const code=stripTypeScriptTypes(read("lib/trade/telegram-archive-read.ts"));
 const mod=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
 const d=mod.normalizeTelegramArchive({mint_address:mint,mentions:0,timeline:[]},mint);assert.equal(d.kind,"empty");
 assert.equal(mod.publicExcerpt("Обсуждаем листинг "+mint,mint),"Обсуждаем листинг");
});

import {deeper} from "../lib/trade/command-center-synthesis.ts";
const review=(chain=[],k=null,extra={},more={},market=null)=>deeper(mint,{mint,...more,previewCoverage:{confirmedSwaps:chain}},snapshot({...extra,...(k?{kol:slot("partial",k)}:{})}),market);
const sample=(side="sell",mins=0,more={})=>({...gmRow,side,maker:seller,transactionHash:sig2,timestamp:t/1000+mins*60,...more});
const lineText=(notes,label)=>notes.find(n=>n.label===label)?.text??"";
test("separates opposite trade evidence within an inclusive 60-minute window from unrelated trades and stale or partial feeds",()=>{
 for(const delta of [0,59,60]){const r=review([swap],gm([sample("sell",delta)]));assert.equal(r.summary.state,"mixed");assert.match(r.summary.support,/другого адреса/);assert.match(r.summary.support,new RegExp(delta+" мин"));assert.doesNotMatch(r.summary.title,/купить|продавать/);}
 assert.equal(review([swap],gm([sample("sell",61)])).summary.state,"activity");
 for(const bad of [{stale:true},{errors:["rate limit"]},{gmgnStatus:"partial"}]){const r=review([swap],gm([sample()],bad));assert.equal(r.summary.state,"limited");assert.match(r.summary.counter,/неполон/);}
});
test("independent directions require distinct makers and distinct signatures; corroboration is conditional, not a price call",()=>{
 const r=review([swap],gm([sample("buy",2)]));assert.equal(r.summary.state,"buy_observed");assert.match(r.summary.counter,/не общий контроль/);
 assert.equal(review([{...swap,side:"sell"}],gm([sample("sell",2)])).summary.state,"sell_observed");
 for(const row of [sample("buy",2,{maker}),sample("buy",2,{transactionHash:sig1})]){
 const same=review([swap],gm([row]));assert.equal(same.summary.state,"activity");assert.match(same.summary.counter,/не независимое/);}
});
test("distinguishes repeat buying, round trips, observed flow and holder ownership; never adds two quote currencies",()=>{
 const s3="9".repeat(88),r=review([swap,{...swap,signature:sig2,quoteAmount:3},{...swap,signature:s3,side:"sell",quoteAmount:2},{...swap,signature:"A".repeat(88),status:"verified_other_quote_swap",quoteMint:other,trader:seller,quoteAmount:9}]);
 const notes=r.notes.blockchain;assert.match(lineText(notes,"Поведение"),/В обе стороны торговали 1/);assert.match(lineText(notes,"Денежный поток"),/\+3 SOL/);assert.match(lineText(notes,"Денежный поток"),/\+9 22222/);assert.match(lineText(notes,"Денежный поток"),/не суммируются/);assert.match(lineText(notes,"Концентрация входов"),/100%.*не доля токенов/);
 const rep=review([swap,{...swap,signature:sig2}]);assert.match(lineText(rep.notes.blockchain,"Поведение"),/покупал повторно/);
});
test("only actual public posts with the same topic and their own dates can substantiate a chronological X/TG match",()=>{
 const post=(id,text,when)=>({tweetId:id,author:"author",text:text+" "+mint,postedAt:when,textHash:"c".repeat(64),evidenceHash:"d".repeat(64),earlierContext:false,phase:"after_prior_jump"});
 const a2=post("2002","Листинг подтверждён?",t+3*3600000),a1=post("2001","Ликвидность ещё проверяем.",t+60000);
 const url="https://t.me/fuunpump/1500",archive=normalizeTelegramArchive({mint_address:mint,mentions:1,timeline:[{platform:"telegram",source_handle:"fuunpump",event_type:"token_mention",text:"Обсуждаем листинг "+mint,source_url:url,occurred_at:new Date(t).toISOString()}]},mint);
 const slots={telegramLive:slot("partial",{mint,verified_session:true,sources:[{channel:"@fuunpump",status:"checked_bounded"}],rows:[{source_url:url,occurred_at:new Date(t).toISOString()}]}),telegramArchive:slot("partial",archive)};
 const dd=records=>({campaignAssessment:{version:"token-campaign-v1",mint,status:"available",available:true,records}});
 const nearOther=review([],null,slots,dd([a1,a2]));assert.equal(nearOther.summary.state,"attention");assert.doesNotMatch(nearOther.socialComparison,/обсуждают/);assert.match(lineText(nearOther.notes.twitter,"Повторяемость"),/не независимое/);assert.match(lineText(nearOther.notes.twitter,"До или после цены"),/2/);
 const nearSame=review([],null,slots,dd([a1,{...a2,postedAt:t+10*60000}]));assert.match(nearSame.socialComparison,/листинг.*10 мин.*не сам факт/);
});
test("GMGN cohort net values and concentration are bounded per feed, overlap not two independent entries",()=>{
 const a=sample("sell",0,{amountUsd:100}),b=sample("buy",1,{amountUsd:40,maker:"A".repeat(32),transactionHash:"9".repeat(88)}),c={...a};
 const n=review([],gm([a,b],{kolTrades:[c]})).notes.kols;assert.match(lineText(n,"Сравнение групп"),/−?\-?60 USD.*−?\-?100 USD/);assert.match(lineText(n,"Сравнение групп"),/не суммируются/);assert.match(lineText(n,"Концентрация оборота"),/71%/);assert.match(lineText(n,"Пересечение"),/не два/);
 assert.equal(lineText(review([],gm([{...a,amountUsd:null},b],{kolTrades:[c]})).notes.kols,"Сравнение групп"),"");
});
test("empty, cross-mint and context-only evidence never becomes a directional opinion or FOMO attribution",()=>{
 const empty=deeper(mint,{mint:other,previewCoverage:{confirmedSwaps:[swap]}},snapshot({kol:slot("ready",gm([sample()]))},other));assert.equal(empty.summary.state,"empty");assert.match(empty.summary.next,/Нужна подписанная/);
 const xt={mint,records:[{id:"15",matchMethod:"task_context",matchLevel:"probable",confidence:.5,publicUrl:"https://x.com/i/web/status/15",postedAt:t,handle:"known"}]};
 const n=review([],null,{twitter:slot("partial",xt)});assert.equal(n.summary.state,"empty");assert.match(lineText(n.notes.twitter,"Надёжность связи"),/не подтверждают/);
});
test("existing market and DEV evidence must be explicitly present and scoped; source labels never prove common ownership",()=>{
 const s={...swap,side:"sell"},w={address:maker,buys:1,isSmart:true};const r=review([s],null,{}, {dev:{address:maker},wallets:[w]}, {liquidityUsd:1600,coverage:{market:true}});
 assert.match(lineText(r.notes.blockchain,"DEV"),/не доказательство/);assert.match(lineText(r.notes.blockchain,"Метки покупателей"),/не подтверждение/);assert.match(lineText(r.notes.blockchain,"Рыночный контекст"),/1.?600 USD/);assert.match(r.summary.counter,/адрес DEV/);
 assert.equal(lineText(review([s],null,{}, {},{liquidityUsd:1600,coverage:{market:false}}).notes.blockchain,"Рыночный контекст"),"");
});
test("aggregate assessment appears ahead of source grid; the additional analysis is pure and makes no provider request",()=>{
 const ui=read("app/trade/analysis/AnalysisCommandCenter.tsx"),src=read("lib/trade/command-center-synthesis.ts");
 assert.ok(ui.indexOf("<SynthesisPanel result=")>0&&ui.indexOf("<SynthesisPanel result=")<ui.indexOf('data-tag={overview?"trade.analysis.command-grid"'));assert.match(ui,/deep.notes/);assert.doesNotMatch(src+ui,/\bfetch\(|new WebSocket\(|XMLHttpRequest|runAnalysis\(/);
});

import {analysisReport} from "../lib/trade/command-center-report.ts";
const dossier=(d,s={})=>analysisReport(mint,d,snapshot(s),deeper(mint,d,snapshot(s)).summary);
const W="A".repeat(32),S3="B".repeat(88);
const full=(trades,rows=[])=>({mint,trades,wallets:rows,summary:{historyTruncated:false},dev:null});
const trade=(sig,ts,side,who=maker,s=1)=>({sig,ts:t/1000+ts,w:who,t:side,s,n:10,p:s/10});
const prior={fromAt:t-2*3600000,toAt:t-30*60000,fromUsd:1,toUsd:2,gain:1,fromVolumeUsd:200,toVolumeUsd:300,quality:"observed_price"};
const outcome=(h,more={})=>({entryAt:t+60000,exitAt:t+60000+h*3600000,entryUsd:2,exitUsd:3,grossReturn:.5,netReturn:.47,entryVolumeUsd:1200,exitVolumeUsd:500,quality:"observed_price",...more});
const campaign=(more={})=>({version:"token-campaign-v1",mint,status:"available",available:true,records:[{tweetId:"111",author:"alpha",postedAt:t,text:"Цена и ликвидность "+mint,textHash:"c".repeat(64),evidenceHash:"d".repeat(64),earlierContext:false,phase:"after_prior_jump",prior,outcomes:{"1":outcome(1),"24":outcome(24),"72":outcome(72)},...more}]});
test("dossier for one repeated wallet uses distinct signatures, true dates, exact balance/freshness guards and explicit incomplete PnL",()=>{
 const tr=[trade(sig1,0,1),trade(sig1,0,1),trade(sig2,600,0),trade(S3,900,1)];
 const w={address:maker,isFresh:true,firstSeenGlobal:t/1000-86400,freshnessVerified:true,balanceVerified:true,solBalance:12,pnlComplete:false,pnlMethod:"token-local-fifo-mark-to-market",pnlSol:40,isWashTrader:true,washReasons:["3 quick buy/sell cycles (<5s)"],bundleId:"a",bundleMethod:"synchronous-buy-5s-amount-within-5pct"};
 let a=dossier(full(tr,[w])).sections[0],txt=a.rows[0].text;
 assert.equal(a.rows.length,1);assert.match(txt,/2 подписей покупок, 1 подписей продаж/);assert.match(txt,/10 мин/);assert.match(txt,/12 SOL/);assert.match(txt,/FIFO PnL неполон/);assert.doesNotMatch(txt,/40 SOL/);assert.match(txt,/3 быстрых циклов/);assert.match(txt,/не доказательство одного владельца/);
 a=dossier(full(tr,[{...w,freshnessVerified:false,balanceVerified:false}])).sections[0];assert.doesNotMatch(a.rows[0].text,/Первая активность|12 SOL/);
});
test("fast preview does not upgrade wallet evidence from stale labels; different quotes stay separate",()=>{
 const d={mint,previewCoverage:{recordsRead:100,confirmedSwaps:[swap,{...swap,signature:sig2,quoteMint:other,status:"verified_other_quote_swap",quoteAmount:3}]},wallets:[{address:maker,freshnessVerified:true,firstSeenGlobal:t/1000-1,balanceVerified:true,solBalance:10}]};const a=dossier(d).sections[0];
 assert.match(a.scope,/не возвращены/);assert.match(a.rows[0].text,/2 SOL.*3 22222/);assert.doesNotMatch(a.rows[0].text,/5 SOL|Первая активность|10 SOL/);
});
test("campaign dossier shows verified 1/24/72h anchors, prior rise, dedup and source hash, not author profit",()=>{
 const c=campaign();c.records.push({...c.records[0]});
 const a=dossier({mint,campaignAssessment:c}).sections[1];assert.equal(a.rows.length,1);assert.match(a.rows[0].text,/1ч \+50%.*24ч \+50%.*72ч \+50%/);assert.match(a.rows[0].text,/отрезок до поста.*100%/);assert.match(a.rows[0].text,/GeckoTerminal, 5 мин, USD/);assert.match(a.scope,/не личная прибыль/);
});
test("thin, malformed, missing or foreign price proof cannot be shown as tradable price outcome",()=>{
 const opts=[{evidenceHash:null},{outcomes:{1:outcome(1,{entryVolumeUsd:5,quality:"thin_candle"})},prior:null},{outcomes:{1:outcome(1,{grossReturn:100})},prior:null},{outcomes:{1:outcome(1,{entryAt:t-1})},prior:null},{text:"другой адрес "+other,prior:null}];
 for(const p of opts){const a=dossier({mint,campaignAssessment:campaign(p)}).sections[1];assert.doesNotMatch(JSON.stringify(a),/\+50%|100%/);if(p.outcomes?.[1]?.quality==="thin_candle")assert.match(a.scope,/Тонких окон исключено: 1/);}
});
test("only exact matched author groups are displayed, recurrence is not coordination or ownership",()=>{
 const c=campaign();c.records.push({...c.records[0],tweetId:"112",author:"beta"});c.groups=[{id:"f".repeat(64),authors:["alpha","beta"],tokenConfirmed:true,spanSeconds:20}];
 const a=dossier({mint,campaignAssessment:c}).sections[1];assert.match(a.rows.at(-1).text,/@alpha, @beta.*20 сек.*не подтверждает оплату/);
 c.groups[0].tokenConfirmed=false;assert.doesNotMatch(JSON.stringify(dossier({mint,campaignAssessment:c}).sections[1]),/Повторяемость авторов/);
});
test("chronology requires an actual matching post and later trade inside 60 minutes; no price attribution to unrelated TG",()=>{
 const d=full([trade(sig1,600,1)],[]);d.campaignAssessment=campaign();const a=dossier(d).sections[2];
 assert.match(a.lead,/причинную связь установить нельзя/);assert.match(a.rows[0].text,/через 10 мин.*USD-окно/);assert.equal(a.rows[1].href,"https://solscan.io/tx/"+sig1);
 const distant={...d,trades:[trade(sig1,3661,1)]};assert.equal(dossier(distant).sections[2].rows.length,0);
 const tg={mint,verified_session:true,sources:[{channel:"@demochannel",status:"checked_bounded"}],rows:[{source_url:"https://t.me/demochannel/8",occurred_at:new Date(t).toISOString()}]};
 const only=dossier({...d,campaignAssessment:undefined},{telegramLive:slot("partial",tg)}).sections[2];assert.match(only.rows[0].text,/ценовое окно.*не подтверждено/);
});
test("provider positions and tags must be known, same signature is one event, identity and FOMO not proven",()=>{
 const row={...gmRow,transactionHash:sig1,timestamp:t/1000,positionAction:"increase",tags:["sniper","private:token"],twitterUsername:"alpha"};
 const d={mint,previewCoverage:{recordsRead:1,confirmedSwaps:[swap]}};const a=dossier(d,{kol:slot("ready",gm([row,row],{kolTrades:[row]}))}).sections[3];assert.equal(a.rows.length,1);assert.match(a.rows[0].text,/увеличение.*sniper.*@alpha.*принадлежность кошелька не доказана.*Та же подпись/);
 assert.doesNotMatch(a.rows[0].text,/private/);assert.match(a.scope,/не доказательство доходности.*FOMO/);
});
test("empty or incompatible sources report unknown coverage rather than false risk certainty",()=>{
 const r=dossier({mint:other,campaignAssessment:campaign()},{kol:slot("ready",gm([{...gmRow,tokenAddress:other}]))});assert.match(r.coverage,/Блокчейн: нет проверенных подписей/);assert.ok(r.sections.every(s=>s.rows.length===0));assert.match(r.scenarios[0].text,/независимую подписанную/);
 const ui=read("app/trade/analysis/AnalysisCommandCenter.tsx"),src=read("lib/trade/command-center-report.ts");assert.match(ui,/Аналитическое досье по токену/);assert.match(ui,/условия изменения вывода/);assert.doesNotMatch(src,/\bfetch\(|XMLHttpRequest|new WebSocket|runAnalysis\(/);
});


test("single-click fresh public exact evidence stays separate from contextual ticker and archive",()=>{
 const now=new Date(t).toISOString();
 const fresh={version:1,mint,checkedAt:now,scope:"bounded_public_web_search",complete:false,archiveSaved:false,verifiedSession:true,ticker:"ZC",tickerVerified:true,fromCache:false,status:"evidence",rows:[
 {id:"123",url:"https://x.com/fixture/status/123",handle:"fixture",postedAt:now,kind:"exact_mint",visibility:"public_guest_verified"},
 {id:"124",url:"https://x.com/context/status/124",handle:"context",postedAt:now,kind:"ticker_context",visibility:"public_guest_verified"}]};
 const tg={mint,status:"checked_configured_subset",checked_at:now,verified_session:true,from_cache:false,full_telegram_coverage:false,archive_saved:false,sources:[],rows:[],global_public:{status:"checked_bounded",quota:null,checked:1,checked_at:now,rows:[{source_url:"https://t.me/fixturepublic/12",occurred_at:now}]}};
 const m=model(null,{twitterLive:slot("partial",fresh),telegramLive:slot("partial",tg)});
 assert.equal(values(m.cards.twitter)["Свежие точные адреса"],"1");
 assert.equal(values(m.cards.twitter)["Контекст по тикеру"],"1");
 assert.deepEqual(m.events.map(e=>e.id).sort(),["tg:https://t.me/fixturepublic/12","x:123"]);
 assert.match(m.findings.twitter.headline,/Свежий публичный поиск/);
 assert.match(m.findings.telegram.headline,/fixturepublic/);
});
