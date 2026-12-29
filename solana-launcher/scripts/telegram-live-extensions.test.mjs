import test from "node:test";
import assert from "node:assert/strict";
import {normalizeTelegramLiveExtensions} from "../lib/trade/telegram-live-extensions.ts";
import {observedTelegramPosts} from "../lib/trade/telegram-dossier-view.ts";
const mint="E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump",at="2026-12-29T23:00:00+00:00";
const row=(url,kind)=>({source_url:url,occurred_at:at,evidence_kind:kind});
const fixture=()=>({mint,verified_session:true,full_telegram_coverage:false,archive_saved:false,rows:[],sources:[],
 ticker:{status:"checked_bounded",symbol:"ZC",metadata_source:"dexscreener-exact-solana-base-pair",metadata_at_ms:1798587000000,candidates:[row("https://t.me/publicauth/1","ambiguous_verified_ticker")]},
 global_public:{status:"checked_bounded",quota:{total_daily:3,remaining:2,query_is_free:false,wait_till:null},rows:[row("https://t.me/freepump/2","exact_public_text")],checked:1,checked_at:at}});
const slot=(phase="idle",data=null)=>({phase,data,checkedAt:null,cached:false});
test("global exact enters evidence; ticker remains separate",()=>{
 const raw=fixture(),extra=normalizeTelegramLiveExtensions(raw);
 const out=observedTelegramPosts(mint,slot(),slot(),slot("partial",{...raw,...extra}));
 assert.equal(out.length,1);assert.equal(out[0].url,"https://t.me/freepump/2");assert.deepEqual(out[0].sources,["global_live"]);
 assert.equal(extra.ticker.candidates.length,1);
});
test("global scope excludes malformed and private links",()=>{
 const raw=fixture();raw.global_public.rows[0].source_url="https://t.me/+private";
 assert.throws(()=>normalizeTelegramLiveExtensions(raw));
 const invalid=fixture();invalid.global_public.quota.remaining=4;
 assert.throws(()=>normalizeTelegramLiveExtensions(invalid));
 const noSession=fixture();noSession.verified_session=false;assert.throws(()=>normalizeTelegramLiveExtensions(noSession));
});
test("ambiguous candidates never masquerade as exact; old wire still works",()=>{
 const raw=fixture();raw.ticker.candidates[0].evidence_kind="exact_public_text";
 assert.throws(()=>normalizeTelegramLiveExtensions(raw));
 assert.deepEqual(normalizeTelegramLiveExtensions({}),{});
});

