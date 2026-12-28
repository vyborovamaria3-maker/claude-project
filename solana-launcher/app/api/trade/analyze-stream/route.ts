// data-tag: api.trade.analyze-stream
// Streaming variant of /api/trade/analyze. Sends NDJSON events:
//   {type:"progress", fetched, page}
//   {type:"final", ...payload}
//   {type:"error", message}
import { NextRequest } from "next/server";
import { localPreviewEnabled, localPreviewLimit, fetchLocalHeliusPreview, fetchBoundedPage } from "@/scripts/local-helius-preview.cjs";
import { singlePageStream, ndjsonStream } from "@/scripts/local-helius-stream.cjs";
import { UUID, depthConfig, depthInput, reserveDepth, readDepth } from "@/scripts/local-helius-depth.cjs";
import { getBackendBaseUrl } from "@/lib/authProxy";
import {readTokenCampaigns} from "@/lib/trade/token-campaigns.mjs";
import {requireProdAuth} from "@/lib/routeAuth";
import { fetchSolBalances, getWalletFirstSeen } from "@/lib/trade/helius";
import { loadTokenTrades } from "@/lib/trade/trade-cache";
import {
  aggregateByWallet,
  calcFifoPnL,
  detectBundles,
  detectWashTrading,
  findRelatedWallets,
  isFreshWallet,
} from "@/lib/trade/classify";
import {
  getCache,
  setCache,
  recordAnalyzedMint,
  persistWalletSnapshots,
} from "@/lib/trade/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_TXS = 1500;
const FRESH_CHECK_LIMIT = 20;
const BALANCE_CHECK_LIMIT = 60;
const RAW_TRADES_IN_RESPONSE = 5000;

const firstSeenMemo = new Map<string, { ts: number | null; cachedAt: number }>();
const FIRST_SEEN_TTL_MS = 6 * 60 * 60 * 1000;

async function cachedFirstSeen(addr: string) {
  const hit = firstSeenMemo.get(addr);
  if (hit && Date.now() - hit.cachedAt < FIRST_SEEN_TTL_MS) return hit.ts;
  const ts = await getWalletFirstSeen(addr);
  firstSeenMemo.set(addr, { ts, cachedAt: Date.now() });
  return ts;
}

export async function GET(req: NextRequest) {
  const mint = req.nextUrl.searchParams.get("mint")?.trim();
  const skipCache = req.nextUrl.searchParams.get("refresh") === "1";

  if (!mint || !MINT_RE.test(mint)) {
    return new Response(JSON.stringify({ error: "invalid mint" }), { status: 400 });
  }

  const campaignDenied=await requireProdAuth(req);
  const localPreview = localPreviewEnabled();
  if (localPreview) {
    if (campaignDenied) return campaignDenied;
    return singlePageStream(mint, {
      signal: req.signal,
      readCampaigns: readTokenCampaigns,
      load: (address: string, signal: AbortSignal) =>
        fetchLocalHeliusPreview(address, { limit: localPreviewLimit(), signal }),
    });
  }
  const campaignAssessment=campaignDenied?{version:"token-campaign-v1",mint,status:"authentication_required",available:false}:await readTokenCampaigns(mint);
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj: unknown) => {
        const event=obj&&typeof obj==="object"&&"type" in obj&&obj.type==="final"?{...obj,campaignAssessment}:obj;
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };

      try {
        if (!skipCache) {
          const cached = getCache<unknown>("analysis_cache", mint);
          if (cached) {
            send({ type: "final", ...(cached as object), fromCache: true });
            controller.close();
            return;
          }
        }

        send({ type: "progress", phase: "fetching", fetched: 0, page: 0 });
        const trades = await loadTokenTrades(mint, {
          maxTrades: MAX_TXS,
          refresh: skipCache,
          onProgress: ({ fetched, page, fromCache }) => {
            send({
              type: "progress",
              phase: fromCache ? "cached-trades" : "fetching",
              fetched,
              page,
            });
          },
        });

        if (trades.length === 0) {
          const payload = {
            mint,
            summary: {
              totalVolumeSol: 0,
              totalVolumeUsd: 0,
              totalTrades: 0,
              uniqueWallets: 0,
            },
            wallets: [],
            dev: null,
            bundles: [],
            timeline: [],
            trades: [],
            truncated: false,
            fetchedAt: Date.now(),
            note: "No trades detected for this mint",
          };
          setCache("analysis_cache", mint, payload, 24 * 60 * 60_000);
          send({ type: "final", ...payload });
          controller.close();
          return;
        }

        send({ type: "progress", phase: "classifying", fetched: trades.length, page: 0 });

        const historyTruncated = trades.length >= MAX_TXS;
        const walletsMap = aggregateByWallet(trades);
        let currentPriceSol = 0;
        let latestTs = -Infinity;
        for (const trade of trades) {
          if (trade.timestamp > latestTs) {
            latestTs = trade.timestamp;
            currentPriceSol = trade.priceSol;
          }
        }

        // These are synchronous-buy clusters, not proof of an atomic transaction bundle.
        const { bundles, walletBundleId } = detectBundles(trades);
        // This map is based only on buy-time proximity; it is not a funding/ownership link.
        const coBuyMap = findRelatedWallets(trades);
        const allWallets = Array.from(walletsMap.values())
          .sort((a, b) => b.volumeSol - a.volumeSol);
        const topAddrs = allWallets
          .slice(0, BALANCE_CHECK_LIMIT)
          .map((wallet) => wallet.address);
        const freshCheckAddrs = allWallets
          .slice(0, FRESH_CHECK_LIMIT)
          .map((wallet) => wallet.address);

        send({ type: "progress", phase: "enriching", fetched: trades.length, page: 0 });

        const firstSeenMap = new Map<string, number | null>();
        const [solBalances] = await Promise.all([
          fetchSolBalances(topAddrs),
          Promise.all(
            freshCheckAddrs.map(async (address) => {
              firstSeenMap.set(address, await cachedFirstSeen(address));
            }),
          ),
        ]);

        const nowSec = Date.now() / 1000;
        const rows = allWallets.map((wallet, index) => {
          const pnl = calcFifoPnL(wallet.trades, currentPriceSol);
          const wash = detectWashTrading(wallet);
          const globalFirstSeen = firstSeenMap.get(wallet.address);
          const freshnessVerified = index < FRESH_CHECK_LIMIT && globalFirstSeen != null;
          const pnlComplete = !historyTruncated
            && wallet.totalTokensSold <= wallet.totalTokensBought + 1e-9;
          return {
            address: wallet.address,
            buys: wallet.buys,
            sells: wallet.sells,
            volumeSol: wallet.volumeSol,
            pnlSol: pnl.pnlSol,
            pnlPercent: pnl.pnlPercent,
            pnlComplete,
            pnlMethod: "token-local-fifo-mark-to-market",
            solBalance: solBalances.get(wallet.address) ?? null,
            balanceVerified: index < BALANCE_CHECK_LIMIT && solBalances.has(wallet.address),
            tokenBalanceUsd: null,
            isFresh: freshnessVerified ? isFreshWallet(globalFirstSeen, nowSec) : null,
            freshnessVerified,
            firstSeenGlobal: freshnessVerified ? globalFirstSeen : null,
            firstSeenOnToken: wallet.firstSeen,
            isSmart: false,
            smartClassificationAvailable: false,
            isWashTrader: wash.isSuspicious,
            washConfidence: wash.confidence,
            washReasons: wash.reasons,
            bundleId: walletBundleId.get(wallet.address),
            bundleMethod: walletBundleId.has(wallet.address)
              ? "synchronous-buy-5s-amount-within-5pct"
              : null,
            coBuyProximityCount: coBuyMap.get(wallet.address)?.size ?? 0,
            coBuyProximityWindowSec: 30,
            historyTruncated,
          };
        });

        const totalVolumeSol = trades.reduce((sum, trade) => sum + trade.amountSol, 0);
        const sortedTrades = [...trades].sort((a, b) => a.timestamp - b.timestamp);
        let tradesForUi = sortedTrades;
        if (sortedTrades.length > RAW_TRADES_IN_RESPONSE) {
          tradesForUi = [
            ...sortedTrades.slice(0, 1000),
            ...sortedTrades.slice(-(RAW_TRADES_IN_RESPONSE - 1000)),
          ];
        }
        const compactTrades = tradesForUi.map((trade) => ({
          ts: trade.timestamp,
          w: trade.trader,
          t: trade.type === "buy" ? 1 : 0,
          s: Number(trade.amountSol.toFixed(6)),
          n: Number(trade.amountTokens.toFixed(6)),
          p: Number(trade.priceSol.toFixed(12)),
          sig: trade.signature,
          // Legacy display estimate only; downstream intelligence must not treat this as USD truth.
          u: Number((trade.amountSol * 150).toFixed(2)),
        }));

        const earliest = sortedTrades[0]?.timestamp ?? null;
        const latest = sortedTrades[sortedTrades.length - 1]?.timestamp ?? null;
        const summary = {
          totalVolumeSol,
          totalVolumeUsd: null,
          totalTrades: trades.length,
          totalRawTrades: trades.length,
          uniqueWallets: walletsMap.size,
          periodStart: earliest,
          periodEnd: latest,
          historyTruncated,
          maxTradesRequested: MAX_TXS,
        };

        const payload = {
          mint,
          summary,
          wallets: rows,
          dev: null,
          bundles: bundles.map((bundle) => ({
            id: bundle.bundleId,
            size: bundle.wallets.length,
            totalVolumeSol: bundle.totalVolumeSol,
            wallets: bundle.wallets,
            method: "synchronous-buy-5s-amount-within-5pct",
            heuristic: true,
          })),
          timeline: [],
          trades: compactTrades,
          truncated: historyTruncated,
          fetchedAt: Date.now(),
        };

        setCache("analysis_cache", mint, payload, 24 * 60 * 60_000);

        try {
          recordAnalyzedMint({
            mint,
            totalVolumeSol,
            totalTrades: trades.length,
            uniqueWallets: walletsMap.size,
            periodStart: earliest,
            periodEnd: latest,
          });
          persistWalletSnapshots(
            mint,
            rows.map((row) => ({
              address: row.address,
              mint,
              buys: row.buys,
              sells: row.sells,
              volumeSol: row.volumeSol,
              pnlSol: row.pnlSol,
              pnlPercent: row.pnlPercent,
              isFresh: row.isFresh === true,
              isWash: row.isWashTrader,
              bundleId: row.bundleId ?? null,
              firstSeen: row.firstSeenGlobal ?? null,
            })),
          );
        } catch {
          // Persistence is non-blocking for analysis delivery.
        }

        send({ type: "final", ...payload });
        controller.close();
      } catch (err) {
        send({ type: "error", message: (err as Error).message });
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-cache, no-store",
      "X-Accel-Buffering": "no",
    },
  });
}

const depthHeaders = { "Cache-Control": "private, no-store" };
function depthDenied(error:string,status:number){
  return Response.json({error},{status,headers:depthHeaders});
}
async function smallDepthJson(request:Request):Promise<unknown>{
  const r=request.body?.getReader();if(!r)throw Error();
  const parts:Uint8Array[]=[];let total=0;
  try {
    for(;;){const {done,value}=await r.read();if(done)break;total+=value.byteLength;
      if(total>1024){await r.cancel();throw Error();}parts.push(value);}
  } finally {r.releaseLock();}
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}
/**
 * An explicitly selected LOCAL depth profile only. No UI auto-mount or automatic retries.
 * Same origin + subscriber + stable backend user UUID + persistent reservation precede ANY network read of Helius.
 * Not enabled by adding this handler. No dynamic billing/quota changes.
 */
export async function POST(req:NextRequest){
  const cfg=depthConfig();
  if(process.env.NODE_ENV!=="production"||!localPreviewEnabled()||!cfg)return depthDenied("bounded_history_not_enabled",404);
  const ownOrigin=process.env.LOCAL_ANALYSIS_PUBLIC_ORIGIN||"https://localhost:28443";
  if(req.headers.get("origin")!==ownOrigin||req.headers.get("sec-fetch-site")!=="same-origin")
    return depthDenied("same_origin_post_required",403);
  const receipt=req.headers.get("x-analysis-request-id")||"";
  if(!UUID.test(receipt)||(req.headers.get("content-type")||"").split(";")[0].trim()!=="application/json")
    return depthDenied("manual_history_receipt_and_json_required",400);
  const denied=await requireProdAuth(req);if(denied)return denied;
  let input;
  try{input=depthInput(await smallDepthJson(req),cfg);}catch{return depthDenied("invalid_pages_or_credit_ceiling",400);}
  const auth=req.headers.get("authorization")?.startsWith("Bearer ")?req.headers.get("authorization"):
    req.cookies.get("potapoff_access_token")?.value?"Bearer "+req.cookies.get("potapoff_access_token")?.value:null;
  if(!auth)return depthDenied("authentication_required",401);
  let principal="";
  try{
    const me=await fetch(getBackendBaseUrl()+"/api/v1/users/me",{headers:{Authorization:auth},redirect:"error",cache:"no-store",
      signal:AbortSignal.any([req.signal,AbortSignal.timeout(3500)])});
    if(!me.ok)return depthDenied("authenticated_user_unavailable",me.status===401?401:503);
    principal=(await me.json()).id;
    if(typeof principal!=="string"||!UUID.test(principal))return depthDenied("authenticated_user_unavailable",503);
    req.signal.throwIfAborted();
    reserveDepth({dbPath:cfg.ledger,principal,receipt,mint:input.mint,pages:input.pages,userDaily:cfg.userDaily});
  }catch(e){const x=e as {status?:number;code?:string};return depthDenied(x.code&&[409,429].includes(x.status||0)?x.code:"history_budget_or_identity_unavailable",[409,429].includes(x.status||0)?x.status!:503);}
  const {mint,pages}=input;
  return ndjsonStream(req.signal,async(send:(x:unknown)=>void,signal:AbortSignal)=>{
    send({type:"progress",phase:"bounded_history",pagesRead:0,recordsRead:0,estimatedCreditCeiling:pages*10});
    const result=await readDepth({mint,pages,signal:AbortSignal.any([signal,AbortSignal.timeout(90000)]),
      readPage:fetchBoundedPage,onPage:(p:unknown)=>send({type:"depth_progress",page:p})});
    send({type:"depth_result",...result});
  });
}
