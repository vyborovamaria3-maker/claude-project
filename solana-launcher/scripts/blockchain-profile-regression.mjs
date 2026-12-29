import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {readFileSync} from "node:fs";
import {buildWalletEvidence, walletEstimatedPnl,walletBalance,coBuyCount,SOL_QUOTE,quoteLabel,displayAmount} from "../lib/trade/blockchain-profile-model.ts";
const hook=registerHooks({resolve(specifier,context,nextResolve){return nextResolve(specifier==="./blockchain-profile-model"&&context.parentURL?.endsWith("/dev-dossier-ui.ts")?"./blockchain-profile-model.ts":specifier,context);}});
const {parseDevDossier,readDevDossier,activeCoverageLabel}=await import("../lib/trade/dev-dossier-ui.ts");
hook.deregister();
const mint="2".repeat(44),A="3".repeat(44),B="4".repeat(44),C="5".repeat(44),USDC="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const stamp=1798549000;
const row=(wallet,sig,quote,side,base,amount)=>({trader:wallet,signature:sig.repeat(88),timestamp:stamp,slot:42,side,baseMint:mint,baseAmount:base,quoteMint:quote,quoteAmount:amount,priceInQuote:amount/base,status:quote===SOL_QUOTE?"verified_sol_swap":"verified_other_quote_swap",source:"pump_amm_exact_event_settlement"});
const example=[row(A,"6",SOL_QUOTE,"buy",100,2),row(A,"7",USDC,"sell",50,6),row(B,"8",USDC,"buy",200,10),row(C,"9",SOL_QUOTE,"sell",90,1)];
const data=(claims=example)=>({mint,summary:{uniqueWallets:0},wallets:[],trades:[],dev:null,previewCoverage:{confirmedSwaps:claims}});
const metadata=(maker,handle,other=mint)=>({maker,tokenAddress:other,twitterUsername:handle,source:"kol"});
const kol=(rows=[],smart=[],opts={})=>({mint,configured:true,available:true,kolTrades:rows,smartMoneyTrades:smart,liveSignals:[],...opts});
test("all confirmed quotes count distinct wallets; mixed quote units are never added together",()=>{
 const e=buildWalletEvidence(data(),null);assert.equal(e.swapCount,4);assert.equal(e.profiles.length,3);assert.equal(e.proofMode,"settlement");
 assert.deepEqual(e.quotes.map(q=>[quoteLabel(q.quoteMint),q.purchases,q.sales]),[["SOL",2,1],["USDC",10,6]]);
 assert.equal(e.profiles.find(r=>r.address===A).tokenDelta,50);assert.equal(e.profiles.find(r=>r.address===B).quotes.length,1);
});
test("other quote-only wallets never disappear when verified SOL count is zero",()=>{
 const e=buildWalletEvidence(data([example[2]]),null);assert.equal(e.profiles.length,1);assert.equal(e.quotes[0].quoteMint,USDC);assert.equal(e.profiles[0].address,B);
});
test("duplicate proofs dedupe, conflicts remove corresponding signatures, malformed and cross-mint data do not create wallets",()=>{
 const extra={...example[0],quoteAmount:3,priceInQuote:.03};
 const e=buildWalletEvidence(data([example[0],example[0],extra,{...example[1],baseMint:C},{...example[2],quoteAmount:NaN},example[3]]),null);
 assert.equal(e.profiles.length,1);assert.equal(e.profiles[0].address,C);assert.equal(e.swapCount,1);assert.ok(e.dropped>=4);
});
test("empty proof arrays do not fall back to unrelated legacy trades; legacy explicitly not settlement",()=>{
 const d=data([]);d.trades=[{w:A,s:1,n:5,p:.2,ts:stamp,t:1,sig:"7".repeat(88)}];assert.equal(buildWalletEvidence(d,null).swapCount,0);
 delete d.previewCoverage;const e=buildWalletEvidence(d,null);assert.equal(e.proofMode,"legacy");assert.equal(e.profiles[0].trades[0].evidence,"legacy_sample");
});
test("GMGN labels need exact mint/wallet and usable source; unverified social name conflict does not produce fake identity",()=>{
 const e=buildWalletEvidence(data(),kol([metadata(A,"@EXAMPLE"),metadata(A,"example"),metadata(B,"b"),metadata(B,"different"),metadata(C,"wrong",A)],[metadata(A,"example")],{stale:true}));
 const a=e.profiles.find(p=>p.address===A),b=e.profiles.find(p=>p.address===B),c=e.profiles.find(p=>p.address===C);
 assert.equal(a.providerUsername,"example");assert.ok(a.kol&&a.smart&&a.providerStale);assert.equal(b.providerUsername,null);assert.ok(b.conflictingNames);assert.equal(c.kol,false);
 const off=buildWalletEvidence(data(),kol([metadata(A,"example")],[],{available:false}));assert.equal(off.profiles.find(p=>p.address===A).kol,false);
});
test("creator candidate never promoted; verified label must be tied to exact archive creator",()=>{
 const d={...data(),dev:{address:A}};assert.equal(buildWalletEvidence(d,null).profiles.find(p=>p.address===A).creator,"heuristic");
 const e=buildWalletEvidence(d,null,{address:A,evidence:"verified",reference:"6".repeat(88)});assert.equal(e.profiles.find(p=>p.address===A).creator,"verified");
});
test("legacy PnL/balance and co-buy metadata fail closed; no old relatedCount fallback",()=>{
 assert.equal(walletEstimatedPnl({pnlSol:2,pnlPercent:10}),null);
 assert.equal(walletEstimatedPnl({pnlSol:2,pnlPercent:10,pnlComplete:false,pnlMethod:"token-local-fifo-mark-to-market"}),null);
 assert.deepEqual(walletEstimatedPnl({pnlSol:2,pnlPercent:10,pnlComplete:true,pnlMethod:"token-local-fifo-mark-to-market",historyTruncated:false}),{sol:2,percent:10});
 assert.equal(walletEstimatedPnl({pnlSol:2,pnlPercent:10,pnlComplete:true,pnlMethod:"token-local-fifo-mark-to-market",historyTruncated:true}),null);
 assert.equal(walletBalance({solBalance:5}),null);assert.equal(walletBalance({balanceVerified:true,solBalance:5}),5);
 assert.equal(coBuyCount({relatedCount:99}),null);assert.equal(coBuyCount({coBuyProximityCount:4,coBuyProximityWindowSec:30}),4);
 assert.equal(displayAmount(null),"—");assert.notEqual(displayAmount(.000000002),"0");
});
const st={n:0,median:null,p25:null,p75:null};
const group={key:"all",total:0,mature24h:0,known24h:0,up:0,down:0,returns24h:st,riseInterval95Pct:null,baselineMedian24h:null,strength:"insufficient"};
const unavailable={version:1,status:"unavailable",mint,asOfMs:stamp*1000,creator:{address:null,evidence:"unknown",reference:null},
coverage:{candidates:0,verified:0,unverified:0,timed:0,mature1h:0,known1h:0,mature24h:0,known24h:0,labeled:0,capped:false,latestObservationMs:null,market:"unavailable",narratives:"unavailable"},
launches:[],narratives:[],timeBins:[],baseline:group,behavior:[],cadenceHours:st,recurringBuyers:[],recurringCoveredLaunches:0,funding:[],cases:[],limits:["local archive only"]};
test("archive response keeps unavailable unknown; malformed/cross-mint DTO rejected",()=>{
 assert.deepEqual(parseDevDossier(unavailable,mint),unavailable);
 for(const bad of [{...unavailable,mint:A},{...unavailable,behavior:null},{...unavailable,coverage:{...unavailable.coverage,verified:-1}},{...unavailable,timeBins:[{...group,weekdayUtc:8,hourFromUtc:6}]}])assert.equal(parseDevDossier(bad,mint),null);
});
test("explicit archive request only, same-origin GET, no refresh, abort/error fail closed",async()=>{
 let calls=0;const signal=new AbortController().signal;
 const got=await readDevDossier(mint,signal,async(url,init)=>{calls++;assert.ok(url.startsWith("/api/trade/dev-history?"));assert.deepEqual(Object.fromEntries(new URL(url,"http://fixture").searchParams),{mint,view:"dossier"});assert.equal(init.method,"GET");assert.equal(init.credentials,"same-origin");assert.equal(init.signal,signal);return new Response(JSON.stringify(unavailable));});
 assert.equal(calls,1);assert.equal(got.status,"unavailable");
 await assert.rejects(readDevDossier(mint,signal,async()=>new Response("",{status:401})),/auth_required/);
 await assert.rejects(readDevDossier(mint,signal,async()=>new Response("x",{headers:{"content-length":"3000000"}})),/invalid_response/);
});
test("legacy renderers no fake SOL/USD market-cap multiplication; workspace fetch explicitly scoped",()=>{
 const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
 for(const p of ["components/trade/WalletTradeDetail.tsx","app/trade/analysis/page.tsx","app/api/trade/analyze-stream/route.ts"]){const s=read(p);assert.doesNotMatch(s,/SOL_USD|PUMP_SUPPLY|\*\s*150(?:\D|$)|priceToMC/);}
 assert.match(read("app/trade/analysis/BlockchainWorkspace.tsx"),/if\(tab==="dev"&&dossier\.phase==="idle"\)void read\(\)/);
 assert.match(read("app/trade/analysis/BlockchainWorkspace.tsx"),/<details className=\{styles\.details\} data-tag="trade\.analysis\.wallet-table">/);
 assert.match(read("app/trade/analysis/UnifiedAnalysisPanels.tsx"),/const chainView = activeTab === "overview";/);
});

test("active-after-24h KPI preserves all eligible cohort denominator and marks incomplete coverage",()=>{
 const value=activeCoverageLabel([{total:5,active24h:{known:5,yes:5}},{total:5,active24h:{known:0,yes:0}}]);
 assert.equal(value.value,"5 / 10");
 assert.match(value.note,/Известны 5 из 10; неизвестны 5/);
 assert.equal(activeCoverageLabel([{total:3,active24h:{known:0,yes:0}}]).value,"—");
 assert.equal(activeCoverageLabel([]).value,"—");
 assert.match(readFileSync(new URL("../app/trade/analysis/DevDossierPanel.tsx",import.meta.url),"utf8"),/label="Активны после 24 ч" value=\{activeCoverage\.value\} note=\{activeCoverage\.note\}/);
});
