import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildPartialChainAiSnapshot} from '../lib/trade/partial-chain-ai-snapshot.ts';
const mint='GZLedPsSecb4Jgxy1V7qPP6FQLioRr7VXS3Fd2bbpump';
const signature='2'.repeat(88);
const preview={mint,fetchedAt:1766800000000,coverage:{provider:'helius-getTransactionsForAddress',mode:'single-page-pump-proof-preview',status:'partial',pageLimit:100,recordsRead:3,version1Rows:1,verifiedSolSwaps:1,verifiedOtherQuoteSwaps:1,unsupportedRows:1,malformedRows:0,hasMore:true,sampleStart:1766799990,sampleEnd:1766800000,observedTransactions:[{signature,timestamp:1766800000,slot:44,version:1,status:'verified_sol_swap'}]},summary:{totalVolumeSol:0.43,totalTrades:1,uniqueWallets:1}};
function find(s,key){return s.features.find(f=>f.key===key);}
test('verified partial sample uses only sample metrics, no full-history graph/market',()=>{
 const s=buildPartialChainAiSnapshot(preview,mint);
 assert.equal(s.rawSummary.chainTruncated,true);
 assert.equal(s.rawSummary.marketAvailable,false);
 assert.equal(s.graph.nodes.length,1);assert.equal(s.graph.edges.length,0);
 assert.equal(find(s,'chain.preview.records_read').value,3);
 assert.equal(find(s,'chain.preview.verified_sol_volume').value,.43);
 assert.ok(find(s,'coverage.chain.scope').value.includes('PARTIAL'));
 assert.ok(find(s,'coverage.chain.limitations').value.includes('No full PnL'));
 assert.ok(find(s,'chain.preview.observed_signature_1').value.includes(signature));
 assert.equal(s.evidence.length,0);
});
test('unknown zero social is explicitly sample coverage, no invented social claims',()=>{
 const s=buildPartialChainAiSnapshot(preview,mint);
 assert.equal(s.rawSummary.xPosts,0);assert.equal(s.rawSummary.telegramMessages,0);
 assert.ok(find(s,'coverage.social.scope').value.includes('do not establish absence'));
 assert.equal(find(s,'coverage.market.status').missing,true);
 assert.equal(s.features.some(f=>f.key.startsWith('scores.')),false);
});
test('wrong mint, non-preview, over-limit, inconsistent counts and malformed observed rows fail closed',()=>{
 assert.equal(buildPartialChainAiSnapshot(preview,'1'.repeat(32)),null);
 for(const mutated of [
  {...preview,coverage:{...preview.coverage,status:'complete'}},
  {...preview,coverage:{...preview.coverage,recordsRead:101}},
  {...preview,summary:{...preview.summary,totalTrades:2}},
  {...preview,coverage:{...preview.coverage,observedTransactions:[{signature:'invalid',timestamp:0,slot:1,version:0,status:'verified_sol_swap'}]}},
  {...preview,coverage:{...preview.coverage,recordsRead:0}}
 ]) assert.equal(buildPartialChainAiSnapshot(mutated,mint),null);
});
test('no verified SOL swaps keeps volume/wallet unknown, not zero totals',()=>{
 const v={...preview,coverage:{...preview.coverage,verifiedSolSwaps:0,observedTransactions:[{...preview.coverage.observedTransactions[0],status:'unclassified'}]},summary:{totalVolumeSol:0,totalTrades:0,uniqueWallets:0}};
 const s=buildPartialChainAiSnapshot(v,mint);
 assert.equal(find(s,'chain.preview.verified_sol_volume').value,null);
 assert.equal(find(s,'chain.preview.verified_wallets').value,null);
 assert.ok(find(s,'chain.preview.observed_signature_1').value.includes('unclassified'));
});
test('only explicit linked public social messages exported; private/unknown links omitted',()=>{
 const make=(id,platform,url)=>({id,platform,url,source:'public',text:'fixture',timestamp:null});
 const s=buildPartialChainAiSnapshot(preview,mint,[make('x1','x','https://x.com/public/status/123'),make('tg1','telegram','https://t.me/public_channel/42'),make('p1','telegram','https://t.me/c/123/42'),make('none','x',null),make('invite','telegram','https://t.me/+secret')]);
 assert.deepEqual(s.evidence.map(e=>e.id),['x1','tg1']);assert.equal(s.rawSummary.xPosts,1);assert.equal(s.rawSummary.telegramMessages,1);
});

test('partial snapshot provenance is explicit, never complete core coverage, and preserves each observed source',()=>{
 const s=buildPartialChainAiSnapshot(preview,mint);
 assert.equal(s.provenance.coreFeatureCount,129);assert.equal(s.provenance.catalogFeatureCount,144);
 assert.equal(s.provenance.coreMappedFeatureCount,0); assert.equal(s.provenance.mappedFeatureCount,0);
 assert.equal(s.provenance.unmappedFeatureCount,s.features.length);assert.equal(s.provenance.extendedFeatureCount,s.features.length);
 assert.equal(s.provenance.allCoreMapped,false);assert.equal(s.provenance.allFeaturesMapped,false);
 assert.equal(s.provenance.availableAgentInputFeatureCount,s.features.filter(f=>!f.missing).length);
 for(const f of s.features){assert.deepEqual(f.sources,[f.source]);assert.equal(f.role,'input');assert.equal(f.core,false);assert.equal(f.provenanceMapped,false);assert.equal(f.availableAsAgentInput,!f.missing)}
 assert.equal(find(s,'chain.preview.records_read').source,'chain');assert.equal(find(s,'coverage.market.status').source,'market');
});
test('AI result renders outside unavailable social-only metrics gate',()=>{
 const panel=readFileSync(new URL('../components/trade/SocialIntelligencePanel.tsx',import.meta.url),'utf8');
 const social=panel.indexOf('{!requestOnly && (x || tg) && <>');
 const timeline=panel.indexOf('<TimelinePanel',social),ai=panel.indexOf('{!requestOnly && crossSource && (snapshot || ai) && <>');
 assert.ok(social>=0&&timeline>social&&ai>timeline);
 assert.equal((panel.match(/<AiPanel ai=\{ai\} snapshot=\{snapshot\}/g)||[]).length,1);
 assert.match(panel.slice(ai),/!x && !tg && snapshot\?\.version === "partial-chain-ai-v1"/);
});
test('history polling backs off after unavailable source and never synthesizes local spot as a trade',()=>{
 const s=readFileSync(new URL('../hooks/useOHLCV.ts',import.meta.url),'utf8');
 assert.match(s,/if \(gate\.inFlight \|\| Date\.now\(\) < gate\.until \|\| abortSignal\?\.aborted\) return false/);
 assert.match(s,/gate\.until = success \? 0 : Date\.now\(\) \+ 30_000/);
 assert.match(s,/historyGate\.current\.until = 0/);
 assert.match(s,/fetchHistory\(timeframe, abortControllerRef\.current\?\.signal, true\)/);
 assert.match(s,/if \(data\.meta\?\.source === "dexscreener-most-liquid-solana-base-pair"\) \{[\s\S]*?setStats\([\s\S]*?\} else if \(p\.priceUsd/);
});