import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {normalizeTelegramDossier,observedTelegramPosts,telegramTimeline,observedPriceWindows} from "../lib/trade/telegram-dossier-view.ts";
import {telegramDossierFixture,emptyTelegramDossier} from "./telegram-dossier-fixture.mjs";
const mint="Bi6z17iWRMRejRHM56LHEdD5UQVsoexho5aeTR7kpump",other="So11111111111111111111111111111111111111112";
const fixture=()=>telegramDossierFixture(mint);
const slot=(phase="idle",data=null)=>({phase,data,checkedAt:null,cached:false});
const parse=x=>normalizeTelegramDossier(x,mint);
const observed=()=>observedTelegramPosts(mint,slot("partial",parse(fixture())),slot(),slot());
test("strict saved-public dossier and historical units, no full coverage",()=>{
 const d=parse(fixture()),h=d.channels[0].history;
 assert.equal(d.mint,mint);assert.equal(d.complete,false);assert.equal(d.coverage.posts,3);assert.equal(d.token.coordinationRisk,null);
 assert.equal(d.channels[0].handle,"@fixture_alpha");assert.equal(d.channels[1].history,null);
 assert.equal(h.uniqueMints,12);assert.equal(h.evaluated,8);assert.equal(h.winRate,3/8);assert.equal(h.rugRate,2/8);
 assert.equal(h.winThenRug,1);assert.equal(h.windows.find(w=>w.label==="24h").medianReturnPct,18);
 assert.equal(h.windows.find(w=>w.label==="72h").medianReturnPct,null);
 assert.equal(h.windows.find(w=>w.label==="24h").confidence95[1],.8);
 assert.equal(h.alpha.status,"unavailable");assert.equal(h.alpha.medianExcessPct,null);
 assert.equal(h.entry.liquidityMedianUsd,null);assert.equal(h.calls[0].return24hPct,25);assert.equal(h.callsTruncated,true);
});
test("empty, unavailable, and sparse evidence distinct; unknown is not a fake score",()=>{
 for(const status of ["empty","unavailable"]){const d=parse(emptyTelegramDossier(mint,status));assert.equal(d.status,status);assert.equal(d.token.firstCallAt,null);assert.equal(d.token.coordinationRisk,null);assert.equal(d.posts.length,0);assert.equal(d.channels.length,0);}
 assert.throws(()=>parse({...emptyTelegramDossier(mint,"evidence"),asOf:"2026-12-29T12:00:00Z"}),/invalid_response/);
});
test("foreign mint, invalid coverage, private links, duplicate posts fail closed",()=>{
 for(const mutate of [
  x=>x.mint=other,x=>x.complete=true,x=>x.scope="private",x=>x.coverage.posts=4,x=>x.coverage.explicitCalls=3,
  x=>x.posts[0].url="https://t.me/c/123/1",x=>x.posts[0].url="https://t.me@evil.test/fixture_alpha/1",
  x=>x.posts[0].handle="@unrelated_source",x=>x.posts[0].at="not a date",x=>x.posts[2].url=x.posts[0].url,
  x=>x.channels[0].history.asOf="2026-12-29T11:00:00Z",x=>x.channels[0].history.calls[0].mint=mint,x=>x.channels[0].history.calls[0].at="2026-12-29T10:00:00Z",x=>x.channels[0].history.calls[0].url="https://t.me/fixture_beta/9",x=>x.channels[0].history.callsTruncated=false,x=>x.channels[0].history.windows[0].samples=13,
  x=>x.channels[0].history.winRate=101,x=>x.channels[0].history.windows[0].medianDrawdownPct=20,
  x=>x.channels[0].history.windows[0].confidence95=[.8,.2],x=>x.channels[0].history.cohorts[0].eligible=13,
  x=>x.edges[0].evidence=["javascript:alert(1)"],x=>x.edges[0].from="@unknown_source",x=>x.token.narratives[0].evidence=["https://t.me/other_public/99"]
 ]){const x=fixture();mutate(x);assert.throws(()=>parse(x),/invalid_response/);}
});
test("sub-five sample returns and confidence suppressed, malformed zero sample rejected",()=>{
 const x=fixture(),h=x.channels[0].history;h.windows[5].medianReturnPct=900;h.windows[5].positiveRate=1;h.windows[5].confidence95=[.8,1];
 h.cohorts[0].medianReturnPct=800;h.cohorts[0].positiveRate=1;
 const got=parse(x).channels[0].history;assert.equal(got.windows[5].samples,2);assert.equal(got.windows[5].medianReturnPct,null);assert.equal(got.windows[5].positiveRate,null);assert.equal(got.windows[5].confidence95,null);assert.equal(got.cohorts[0].medianReturnPct,null);
 h.windows[5].samples=0;assert.throws(()=>parse(x),/invalid_response/);
});
test("excerpt and prose sanitized, unknown fields not projected",()=>{
 const x=fixture();x.posts[0].excerpt="api_key: fixture_secret";x.token.summary.push("session_token=fixture_secret");x.raw_private="no leak";
 const d=parse(x);assert.equal(d.posts.find(p=>p.handle==="@fixture_alpha").excerpt,null);assert.doesNotMatch(JSON.stringify(d),/fixture_secret|raw_private/);
});
test("legacy archive and verified live public observations dedup by exact public URL; private/unverified dropped",()=>{
 const d=parse(fixture()),p=d.posts[0],archive={kind:"records",posts:[{key:p.url,url:p.url,channel:"fixture_alpha",at:p.at,publicExcerpt:"legacy raw not projected"},{key:"2",url:"https://t.me/public_gamma/2",channel:"public_gamma",at:p.at},{key:"3",url:"https://t.me/c/999/2",channel:"private",at:p.at}],returned:3,total:3,session:null,running:null,configured:null,truncated:false};
 const live={mint,status:"checked_configured_subset",checked_at:"2026-12-29T12:00:00Z",verified_session:true,from_cache:false,full_telegram_coverage:false,archive_saved:false,sources:[{channel:"@public_gamma",status:"checked_bounded",checked:2,matching:1},{channel:"@unchecked_chan",status:"unavailable",checked:0,matching:0}],rows:[{source_url:"https://t.me/public_gamma/2",occurred_at:p.at},{source_url:"https://t.me/unchecked_chan/1",occurred_at:p.at}]};
 const rows=observedTelegramPosts(mint,slot("partial",d),slot("partial",archive),slot("partial",live));
 assert.equal(rows.length,4);assert.deepEqual(rows.find(r=>r.handle==="@public_gamma").sources,["archive","live"]);
 assert.equal(rows.find(r=>r.handle==="@public_gamma").explicit,null);assert.equal(rows.find(r=>r.handle==="@public_gamma").excerpt,null);
 assert.equal(rows.find(r=>r.handle==="@fixture_alpha").explicit,true);assert.doesNotMatch(JSON.stringify(rows),/unchecked_chan|legacy raw|\/c\//);
 assert.equal(observedTelegramPosts(mint,slot(),slot(),slot("partial",{...live,verified_session:false})).length,0);
 assert.equal(observedTelegramPosts(other,slot("partial",d),slot(),slot()).length,0);
});
const anchor=Date.parse("2026-12-29T10:00:00Z")/1000,USDC="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const swap=(s,delta,price,quote=other,base=mint)=>({signature:s.repeat(88),trader:"2".repeat(32),timestamp:anchor+delta,baseMint:base,quoteMint:quote,side:"buy",source:"pump_amm_exact_event_settlement",status:quote===other?"verified_sol_swap":"verified_other_quote_swap",baseAmount:1,quoteAmount:price,priceInQuote:price});
const chain=rows=>({mint,previewCoverage:{status:"partial",confirmedSwaps:rows}});
test("current price comparisons use only validated same-quote swap samples; no filled missing horizons",()=>{
 const h=observedPriceWindows(mint,"2026-12-29T10:00:00.000Z",observed(),chain([swap("3",-20,1),swap("4",300,9,USDC),swap("5",330,1.2),swap("6",1200,2)]));
 assert.equal(h.length,1);assert.equal(h[0].minutes,5);assert.equal(h[0].quoteMint,other);assert.ok(Math.abs(h[0].returnPct-20)<1e-9);assert.equal(h[0].baselineHref,"https://solscan.io/tx/"+"3".repeat(88));
 for(const rows of [[swap("3",-400,1),swap("5",330,1.2)],[swap("3",-20,1),swap("4",300,9,USDC)],[swap("3",-20,1),swap("5",330,1.2,other,USDC)]])assert.equal(observedPriceWindows(mint,"2026-12-29T10:00:00.000Z",observed(),chain(rows)).length,0);
 assert.equal(observedPriceWindows(mint,"2026-12-29T10:00:00.000Z",[],chain([swap("3",-20,1),swap("5",300,1.2)])).length,0);
});
test("X chronology requires literal exact full-confidence link; verified on-chain provenance only",()=>{
 const x={mint,version:1,provenance:"local_x_collector_archive",complete:false,records:[{id:"1",publicUrl:"https://x.com/i/web/status/1",postedAt:anchor*1000+5,matchMethod:"mint_literal",matchLevel:"exact",confidence:1},{id:"2",publicUrl:"https://x.com/i/web/status/2",postedAt:anchor*1000+10,matchMethod:"task_context",matchLevel:"probable",confidence:.5}]};
 const bad={...swap("7",300,1.2),source:"inferred"};
 const rows=telegramTimeline(mint,observed(),slot("partial",x),chain([swap("3",-20,1),bad]));
 assert.equal(rows.filter(r=>r.source==="x").length,1);assert.equal(rows.filter(r=>r.source==="chain").length,1);assert.equal(rows.filter(r=>r.source==="telegram").length,3);assert.doesNotMatch(JSON.stringify(rows),/status\/2/);
});
test("telegram workspace is first verdict, keyboard disclosures, one GET in primary coordinator, no view-level request",()=>{
 const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
 const view=read("components/trade/TelegramArchivePanel.tsx"),combined=read("app/trade/analysis/UnifiedAnalysisPanels.tsx"),loader=read("lib/trade/unified-source-loaders.ts"),page=read("app/trade/analysis/page.tsx");
 const verdict=view.indexOf('data-tag="trade.analysis.telegram-verdict"'),cards=view.indexOf('<ChannelCards',verdict),detail=view.indexOf('<ChannelDetails',cards);
 assert.ok(verdict>0&&cards>verdict&&detail>cards);assert.match(view,/aria-expanded=\{active===c\.handle\}/);assert.match(view,/<details className=\{styles\.disclosure\}/);
 assert.doesNotMatch(view,/\bfetch\(|useEffect\(|social-ai|dev-twitter/);
 assert.equal((loader.match(/\/api\/trade\/telegram-dossier\?mint=/g)||[]).length,1);
 assert.match(loader,/telegramDossier:ctx=>request\(ctx,[\s\S]*?"GET"/);
 assert.match(combined,/dossier=\{sources\.slots\.telegramDossier\}/);
 assert.match(page,/activeTab !== "telegram" && hasRestoredState/);
 assert.match(page,/isLoading && activeTab !== "telegram"/);
 assert.match(page,/if \(explicit\) sourceCoordinator\.start\(m,requestId,refresh\)/);
});
