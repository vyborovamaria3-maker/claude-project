import type { AnalysisData, LocalPreviewCoverage } from "@/app/trade/analysis/page";
import type { WalletRowData } from "@/components/trade/WalletRow";
import type { UnifiedKolResponse } from "./unified-source-loaders";
import type { DevDossier } from "./dev-dossier";

export const SOL_QUOTE = "So11111111111111111111111111111111111111112";
const USDC_QUOTE = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const validAddress = (v: unknown): v is string => typeof v === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);
export const validSignature = (v: unknown): v is string => typeof v === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(v);
export const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const positive = (v: unknown): v is number => finite(v) && v > 0;
const time = (v: unknown): v is number => finite(v) && v >= 0 && v <= 8_640_000_000_000;
const count = (v: unknown): v is number => finite(v) && Number.isSafeInteger(v) && v >= 0;
export const shortAddress = (address: string) => address.length > 16 ? address.slice(0, 7) + "…" + address.slice(-5) : address;
export function quoteLabel(address: string): string {
  return address === SOL_QUOTE ? "SOL" : address === USDC_QUOTE ? "USDC" : shortAddress(address);
}
export function displayAmount(value: number | null | undefined, digits = 6) {
  if (!finite(value)) return "—";
  if (value !== 0 && Math.abs(value) < 10 ** -digits) return value.toPrecision(4);
  return value.toLocaleString("ru-RU", { maximumFractionDigits: digits });
}
export function displaySigned(value: number | null | undefined, digits = 6) {
  return finite(value) && value > 0 ? "+" + displayAmount(value, digits) : displayAmount(value, digits);
}
export function displayTimeMs(ms: unknown) {
  return time(ms) ? new Date(ms).toLocaleString("ru-RU", {timeZone:"UTC", month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}) + " UTC" : "—";
}
export function walletEstimatedPnl(wallet?: WalletRowData | null): { sol: number; percent: number } | null {
  return wallet?.pnlComplete === true && wallet.pnlMethod === "token-local-fifo-mark-to-market" && wallet.historyTruncated === false &&
    finite(wallet.pnlSol) && finite(wallet.pnlPercent) ? { sol: wallet.pnlSol, percent: wallet.pnlPercent } : null;
}
export function walletBalance(wallet?: WalletRowData | null) {
  return wallet?.balanceVerified === true && finite(wallet.solBalance) && wallet.solBalance >= 0 ? wallet.solBalance : null;
}
export function coBuyCount(wallet?: WalletRowData | null) {
  return wallet?.coBuyProximityWindowSec === 30 && count(wallet.coBuyProximityCount) ? wallet.coBuyProximityCount : null;
}

type PreviewSwap = NonNullable<LocalPreviewCoverage["confirmedSwaps"]>[number];
export type ObservedSwap = {
  signature: string; wallet: string; timestamp: number; slot: number | null;
  side: "buy" | "sell"; baseAmount: number; quoteMint: string; quoteAmount: number;
  priceInQuote: number; evidence: "pump_settlement" | "legacy_sample";
  method: string | null; baseRaw: string | null; quoteRaw: string | null;
};
export type QuoteFlow = { quoteMint: string; purchases: number; sales: number; buys: number; sells: number };
export type WalletProfile = {
  address: string; buys: number; sells: number; tokenDelta: number;
  firstAt: number; lastAt: number; trades: ObservedSwap[]; quotes: QuoteFlow[];
  wallet: WalletRowData | null;
  creator: "verified" | "observed" | "heuristic" | "unknown" | null;
  creatorReference: string | null;
  kol: boolean; smart: boolean; providerUsername: string | null; conflictingNames: boolean; providerStale: boolean;
};
export type WalletEvidence = {
  profiles: WalletProfile[]; quotes: QuoteFlow[];
  proofMode: "settlement" | "legacy" | "none";
  swapCount: number; dropped: number;
};
function previewSwap(row: PreviewSwap, mint: string): ObservedSwap | null {
  if (!row || row.baseMint !== mint || !validAddress(row.trader) || !validAddress(row.quoteMint) || row.quoteMint === mint ||
      !validSignature(row.signature) || !time(row.timestamp) || !["buy","sell"].includes(row.side) ||
      !positive(row.baseAmount) || !positive(row.quoteAmount) || !positive(row.priceInQuote) ||
      (row.quoteMint === SOL_QUOTE ? row.status !== "verified_sol_swap" : row.status !== "verified_other_quote_swap") ||
      !["pump_amm_exact_event_settlement","pump_bonding_curve_settlement"].includes(row.source)) return null;
  return { signature: row.signature, wallet: row.trader, timestamp: row.timestamp, slot: count(row.slot) ? row.slot : null, side: row.side,
    baseAmount: row.baseAmount, quoteMint: row.quoteMint, quoteAmount: row.quoteAmount, priceInQuote: row.priceInQuote,
    evidence: "pump_settlement",method:row.source,
    baseRaw: typeof row.baseAmountRaw==="string" && /^\d{1,20}$/.test(row.baseAmountRaw) && count(row.baseDecimals) ? row.baseAmountRaw+" / 10^"+row.baseDecimals : null,
    quoteRaw: typeof row.quoteAmountRaw==="string" && /^\d{1,20}$/.test(row.quoteAmountRaw) && count(row.quoteDecimals) ? row.quoteAmountRaw+" / 10^"+row.quoteDecimals : null};
}
function flow(map: Map<string,QuoteFlow>, row: ObservedSwap) {
  const x = map.get(row.quoteMint) ?? {quoteMint:row.quoteMint,purchases:0,sales:0,buys:0,sells:0};
  if (row.side === "buy") {x.purchases += row.quoteAmount;x.buys++;}
  else {x.sales += row.quoteAmount;x.sells++;}
  map.set(row.quoteMint,x);
}
function sortedQuotes(map: Map<string,QuoteFlow>) {
  return [...map.values()].sort((a,b)=>a.quoteMint === SOL_QUOTE ? -1 : b.quoteMint === SOL_QUOTE ? 1 : a.quoteMint.localeCompare(b.quoteMint));
}
function normalizeUsername(value: unknown): string | null {
  if(typeof value !== "string")return null;
  const name=value.replace(/^@/,"");
  return /^[A-Za-z0-9_]{1,15}$/.test(name)?name:null;
}
export function buildWalletEvidence(data: AnalysisData | null, kol: UnifiedKolResponse | null, creator?: DevDossier["creator"]): WalletEvidence {
  const without: WalletEvidence = {profiles:[],quotes:[],proofMode:"none",swapCount:0,dropped:0};
  if (!data || !validAddress(data.mint)) return without;
  const claims = data.previewCoverage?.confirmedSwaps;
  const proofMode = Array.isArray(claims) ? "settlement" as const : "legacy" as const;
  const rawRows: (ObservedSwap | null)[] = proofMode === "settlement" && claims ?
    claims.map(r => previewSwap(r,data.mint)) : (Array.isArray(data.trades) ? data.trades : []).map(t => {
      if (!t || !validAddress(t.w) || !validSignature(t.sig) || !time(t.ts) || (t.t!==0&&t.t!==1) || !positive(t.s) || !positive(t.n) || !positive(t.p)) return null;
      return {signature:t.sig,wallet:t.w,timestamp:t.ts,slot:null,side:t.t===1?"buy":"sell",baseAmount:t.n,quoteMint:SOL_QUOTE,quoteAmount:t.s,priceInQuote:t.p,evidence:"legacy_sample",method:null,baseRaw:null,quoteRaw:null};
    });
  const distinct = new Map<string,ObservedSwap>();
  const conflict = new Set<string>();
  let dropped=0;
  for (const row of rawRows) {
    if (!row) {dropped++; continue;}
    const previous=distinct.get(row.signature);
    if (previous) {
      dropped++;
      if (JSON.stringify(previous)!==JSON.stringify(row)) conflict.add(row.signature);
      continue;
    }
    distinct.set(row.signature,row);
  }
  for(const key of conflict){distinct.delete(key);dropped++;}
  const rows=[...distinct.values()].sort((a,b)=>a.timestamp-b.timestamp||a.signature.localeCompare(b.signature));
  const walletMap=new Map((Array.isArray(data.wallets)?data.wallets:[]).filter(w=>w&&validAddress(w.address)).map(w=>[w.address,w]));
  const grouped=new Map<string,ObservedSwap[]>();
  const quotes=new Map<string,QuoteFlow>();
  for (const row of rows) {
    if (!grouped.has(row.wallet)) grouped.set(row.wallet,[]);
    grouped.get(row.wallet)!.push(row);
    flow(quotes,row);
  }
  // Match a provider label only by exact wallet and mint. A Telegram/X handle alone
  // is never a wallet identity, and a provider username never proves account control.
  const sourceRows=kol?.configured===true && kol.available===true && kol.mint===data.mint ?
    [...(kol.kolTrades||[]).map(r=>({row:r,kind:"kol"} as const)),...(kol.smartMoneyTrades||[]).map(r=>({row:r,kind:"smart"} as const))] : [];
  const profiles:WalletProfile[] = [];
  for(const [address,walletTrades] of grouped){
    const labels=sourceRows.filter(x=>x.row.maker===address&&x.row.tokenAddress===data.mint);
    const names=[...new Set(labels.map(x=>normalizeUsername(x.row.twitterUsername)).filter((v):v is string=>v!==null).map(v=>v.toLowerCase()))];
    const byQuote=new Map<string,QuoteFlow>();
    for(const row of walletTrades)flow(byQuote,row);
    const buys=walletTrades.filter(t=>t.side==="buy");
    const sells=walletTrades.filter(t=>t.side==="sell");
    const candidateCreator=creator?.address===address?creator.evidence:data.dev?.address===address?"heuristic":null;
    profiles.push({address,buys:buys.length,sells:sells.length,
      tokenDelta:buys.reduce((sum,t)=>sum+t.baseAmount,0)-sells.reduce((sum,t)=>sum+t.baseAmount,0),
      firstAt:walletTrades[0].timestamp,lastAt:walletTrades[walletTrades.length-1].timestamp,trades:walletTrades,quotes:sortedQuotes(byQuote),
      wallet:proofMode==="settlement"?null:walletMap.get(address)??null,
      creator:candidateCreator,creatorReference:creator?.address===address?creator.reference:null,
      kol:labels.some(x=>x.kind==="kol"),smart:labels.some(x=>x.kind==="smart"),
      providerUsername:names.length===1 ? names[0] : null,conflictingNames:names.length>1,providerStale:kol?.stale===true||!!kol?.errors?.length});
  }
  const score=(r:WalletProfile)=>(r.creator==="verified"?4:r.creator?1:0)+(r.kol?2:0)+(r.smart?2:0);
  profiles.sort((a,b)=>score(b)-score(a)||Math.abs(b.tokenDelta)-Math.abs(a.tokenDelta)||a.address.localeCompare(b.address));
  return {profiles,quotes:sortedQuotes(quotes),proofMode,swapCount:rows.length,dropped};
}
