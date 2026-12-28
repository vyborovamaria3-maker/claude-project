import type { AnalysisSnapshot, IntelligenceEvidence, IntelligenceFeature } from "./intelligence-agent-provenance";
import catalog from "./analysis-feature-provenance.json" with { type: "json" };

export type PartialChainAiInput = {
  mint: string;
  fetchedAt: number;
  coverage: {
    provider: "helius-getTransactionsForAddress";
    mode: "single-page-pump-proof-preview";
    status: "partial";
    pageLimit: number;
    recordsRead: number;
    version1Rows: number;
    verifiedSolSwaps: number;
    verifiedOtherQuoteSwaps: number;
    unsupportedRows: number;
    malformedRows: number;
    hasMore: boolean;
    sampleStart: number | null;
    sampleEnd: number | null;
    observedTransactions: { signature: string; timestamp: number; slot: number | null; version: "legacy" | 0 | 1 | null; status: "unclassified" | "verified_sol_swap" | "verified_other_quote_swap" }[];
  };
  summary: { totalVolumeSol: number; totalTrades: number; uniqueWallets: number };
};

const signaturePattern = /^[1-9A-HJ-NP-Za-km-z]{64,100}$/;
const mintPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const nonnegativeInt = (n: unknown, max: number): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= max;
const isoSeconds = (n: unknown): string | null => typeof n === "number" && Number.isFinite(n) && n > 0 && n < 4_102_444_800 ? new Date(n * 1000).toISOString() : null;
function publicEvidence(rows: IntelligenceEvidence[]): IntelligenceEvidence[] {
  return rows.filter(row => {
    if (!row.url || !row.text.trim()) return false;
    try {
      const url = new URL(row.url);
      if (url.protocol !== "https:" || url.username || url.password) return false;
      if (row.platform === "telegram") return url.hostname === "t.me" && /^\/[A-Za-z0-9_]{3,}\/\d+\/?$/.test(url.pathname) && !url.search;
      return row.platform === "x" && ["x.com", "twitter.com", "www.x.com", "www.twitter.com"].includes(url.hostname) && /^\/[A-Za-z0-9_]+\/status\/\d+\/?$/.test(url.pathname) && !url.search;
    } catch { return false; }
  }).slice(0, 20).map(row => ({ ...row, text: row.text.slice(0, 2_000) }));
}

/** Preview data is never cast to ChainAnalysis; retain only bounded observed facts.
 * No global PnL, bundles, owners, prices, or absence-of-social conclusions. */
export function buildPartialChainAiSnapshot(input: PartialChainAiInput, mint: string, evidence: IntelligenceEvidence[] = []): AnalysisSnapshot | null {
  const c = input.coverage, s = input.summary;
  if (input.mint !== mint || !mintPattern.test(mint) || c?.provider !== "helius-getTransactionsForAddress" || c.mode !== "single-page-pump-proof-preview" || c.status !== "partial") return null;
  if (!nonnegativeInt(c.pageLimit,1000) || c.pageLimit < 1 || !nonnegativeInt(c.recordsRead,c.pageLimit) || c.recordsRead < 1 ||
      ![c.version1Rows,c.verifiedSolSwaps,c.verifiedOtherQuoteSwaps,c.unsupportedRows,c.malformedRows].every(n=>nonnegativeInt(n,c.recordsRead)) ||
      typeof c.hasMore !== "boolean" || !Array.isArray(c.observedTransactions) ||
      s.totalTrades !== c.verifiedSolSwaps || !nonnegativeInt(s.uniqueWallets,c.verifiedSolSwaps) || !Number.isFinite(s.totalVolumeSol) || s.totalVolumeSol < 0 ||
      !Number.isFinite(input.fetchedAt) || input.fetchedAt <= 0 || input.fetchedAt > 4_102_444_800_000) return null;
  const observed = c.observedTransactions.filter(row => row && signaturePattern.test(row.signature) && isoSeconds(row.timestamp) !== null &&
    (row.slot === null || nonnegativeInt(row.slot,Number.MAX_SAFE_INTEGER)) && ["legacy",0,1,null].includes(row.version) &&
    ["unclassified","verified_sol_swap","verified_other_quote_swap"].includes(row.status));
  if (!observed.length || observed.length > c.recordsRead) return null;
  const retained = publicEvidence(evidence);
  const xCount = retained.filter(x=>x.platform==="x").length;
  const tgCount = retained.filter(x=>x.platform==="telegram").length;
  const createdAt = new Date(input.fetchedAt).toISOString();
  const features: IntelligenceFeature[] = [];
  function feature(key:string,label:string,value:string|number|null,source:Exclude<IntelligenceFeature["source"],"ai">,note:string) {
    features.push({key,group:"Bounded verified preview",label,value,numericValue:typeof value==="number"?value:null,source,sources:[source],role:"input",core:false,provenanceMapped:false,includedInAgentSnapshot:true,availableAsAgentInput:value!==null,confidence:value===null?0:1,observedAt:createdAt,missing:value===null,note});
  }
  feature("coverage.chain.scope","Chain coverage","PARTIAL: one Helius address-history page only; verified values are sample values, never token totals","chain","Completeness unknown.");
  feature("coverage.chain.limitations","Unavailable full-history metrics","No full PnL, holder concentration, bundles, wallet links, ownership, or full history; sample zeros are not token zero activity","derived","Not calculated from preview.");
  feature("coverage.social.scope","Social evidence coverage","Only retained linked public messages; omitted/zero retained posts do not establish absence of activity; coverage unknown","derived","No private chats or unlinked posts exported.");
  feature("coverage.x.retained","Retained public X evidence",xCount,"x","Count of provided public linked evidence only.");
  feature("coverage.telegram.retained","Retained public Telegram evidence",tgCount,"telegram","Count of provided public linked evidence only.");
  feature("coverage.market.status","Market coverage",null,"market","No verified live market facts in this partial chain snapshot.");
  feature("coverage.market.limitations","Market interpretation","Price, liquidity, OHLCV and valuation unavailable in this AI snapshot; do not infer price/entry","derived","Market unavailable in bounded evidence.");
  feature("chain.preview.records_read","Observed Helius rows",c.recordsRead,"chain","Single bounded page.");
  feature("chain.preview.page_limit","Page limit",c.pageLimit,"chain","Not total transactions.");
  feature("chain.preview.version1_rows","Version 1 rows in page",c.version1Rows,"chain","Observed only.");
  feature("chain.preview.verified_sol_swaps","Verified Pump SOL swaps in page",c.verifiedSolSwaps,"chain","Only parsed verified SOL swaps; not total trades.");
  feature("chain.preview.verified_other_quote_swaps","Verified other quote swaps in page",c.verifiedOtherQuoteSwaps,"chain","Not priced in SOL.");
  feature("chain.preview.unsupported_rows","Unsupported rows in page",c.unsupportedRows,"chain","Do not classify as swaps.");
  feature("chain.preview.malformed_rows","Malformed rows in page",c.malformedRows,"chain","Do not classify as swaps.");
  feature("chain.preview.has_more","Additional provider page",c.hasMore?"yes":"not indicated; completeness remains unknown","chain","No full-history coverage.");
  feature("chain.preview.sample_start","Sample start UTC",isoSeconds(c.sampleStart),"chain","Observed range only.");
  feature("chain.preview.sample_end","Sample end UTC",isoSeconds(c.sampleEnd),"chain","Observed range only.");
  feature("chain.preview.verified_sol_volume","Verified SOL volume in page",c.verifiedSolSwaps?s.totalVolumeSol:null,"chain","Null when no verified SOL swaps; not market volume.");
  feature("chain.preview.verified_wallets","Wallets in verified SOL swaps page",c.verifiedSolSwaps?s.uniqueWallets:null,"chain","Only observed verified sample wallets.");
  for (const [i,row] of observed.slice(0,8).entries()) feature("chain.preview.observed_signature_"+(i+1),"Observed transaction evidence",row.signature+" | "+isoSeconds(row.timestamp)+" | slot "+(row.slot??"unknown")+" | "+row.status,"chain","Signature observation; unclassified is not a swap.");
  const nodeId="token:"+mint;
  return {snapshotId:"partial-chain-ai-"+mint+"-"+input.fetchedAt,version:"partial-chain-ai-v1",graphVersion:"partial-token-only-v1",mint,symbol:null,tokenName:null,createdAt,featureCount:features.length,missingFeatureCount:features.filter(v=>v.missing).length,features,provenance:{version:catalog.version,catalogFeatureCount:Object.values(catalog.groups).reduce((sum,g)=>sum+g.labels.length,0),snapshotFeatureCount:features.length,coreFeatureCount:catalog.coreFeatureCount,coreMappedFeatureCount:0,extendedFeatureCount:features.length,mappedFeatureCount:0,unmappedFeatureCount:features.length,agentInputFeatureCount:features.length,availableAgentInputFeatureCount:features.filter(v=>v.availableAsAgentInput).length,aiOutputPlaceholderCount:0,allCoreMapped:false,allFeaturesMapped:false},
    graph:{version:"partial-token-only-v1",nodes:[{id:nodeId,type:"token",label:mint,attributes:{mint,coverage:"partial"}}],edges:[],stats:{nodes:1,edges:0,xAccounts:0,tgChannels:0,wallets:0,bundles:0,socialWalletLinks:0,sharedLinks:0,copyEdges:0,amplificationEdges:0}},
    evidence:retained,rawSummary:{xPosts:xCount,xRiskUniversePosts:0,telegramMessages:tgCount,telegramMatchedBeforeLimit:tgCount,trades:c.verifiedSolSwaps,wallets:s.uniqueWallets,bundles:0,chainTruncated:true,marketAvailable:false,marketStale:true}};
}
