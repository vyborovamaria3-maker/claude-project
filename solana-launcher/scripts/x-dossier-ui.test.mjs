import test from "node:test";
import assert from "node:assert/strict";
import {normalizeXDossier} from "../lib/trade/x-dossier-view.ts";
import {xDossierFixture,emptyXDossier} from "./x-dossier-fixture.mjs";
const mint="Bi6z17iWRMRejRHM56LHEdD5UQVsoexho5aeTR7kpump";
test("X dossier exact evidence and unknown thresholds",()=>{
 const value=normalizeXDossier(xDossierFixture(mint),mint);
 assert.equal(value.posts[0].handle,"fixture_x");assert.equal(value.coverage.stale,true);assert.equal(value.authors[0].history.windows[0].medianNetPct,5);
 assert.equal(value.token.coordinationRisk,null);assert.equal(value.authors[0].history.integrity.editedObserved,null);
 for(const status of ["empty","unavailable"])assert.equal(normalizeXDossier(emptyXDossier(mint,status),mint).status,status);
});
test("X dossier suppresses unqualified means and thin windows",()=>{
 const v=xDossierFixture(mint);v.authors[0].history.windows[0].samples=19;v.authors[0].history.windows[0].thinSamples=1;v.posts[0].windows[0].status="thin";
 const n=normalizeXDossier(v,mint);assert.equal(n.authors[0].history.windows[0].medianNetPct,null);assert.equal(n.posts[0].windows[0].netPct,null);
});
test("X dossier rejects cross mint, unrelated quote URLs, spoofed archive, fictional coordination and future history",()=>{
 for(const mutate of [v=>v.mint="So11111111111111111111111111111111111111112",v=>v.live=true,v=>v.posts[0].url="https://evil.invalid/x",v=>v.token.coordinationRisk=42,v=>v.authors[0].history.calls[0].at=v.asOf,v=>v.authors[0].history.calls[0].mint=mint,v=>v.coverage.posts=4,v=>v.posts[0].windows[0].evidenceHash=null,v=>v.authors[0].evidence[0].sourceHash="b".repeat(64)]){
 const v=xDossierFixture(mint);mutate(v);assert.throws(()=>normalizeXDossier(v,mint),/invalid_response/);
 }
});
