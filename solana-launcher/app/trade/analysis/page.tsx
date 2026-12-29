"use client";
// data-tag: app.trade.analysis

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { Loader2, AlertTriangle, TrendingUp, Download, ArrowUp, ArrowDown, RefreshCw, Activity, BrainCircuit, LayoutDashboard, Send, Twitter, Users } from "lucide-react";
import SearchBar from "@/components/trade/SearchBar";
import type {CampaignAssessment} from "@/lib/trade/token-campaigns.mjs";
import { DEFAULT_FILTERS, type TradeFilters } from "@/components/trade/FiltersPanel";
import type { WalletRowData } from "@/components/trade/WalletRow";
import type { CompactTrade } from "@/components/trade/WalletTradeDetail";
import { loadPageState, savePageState } from "@/lib/pageState";
import { beginAnalysisRequest, formatAnalysisFailure, isUsableAnalysisFinal, sanitizeStoredAnalysisPage, type AnalysisRequest } from "@/lib/trade/analysis-client-state";

import { ANALYSIS_TABS, normalizeAnalysisTab, unifiedAnalysisTarget, isValidAnalysisMint, shouldAutoAnalyze, type AnalysisTab } from "@/lib/trade/unified-analysis-state";
import UnifiedAnalysisPanels from "./UnifiedAnalysisPanels";
import AnalysisCommandCenter from "./AnalysisCommandCenter";
import {UnifiedSourceCoordinator, type SourceSnapshot} from "@/lib/trade/unified-source-coordinator";
import {makeUnifiedLoaders, type UnifiedValues} from "@/lib/trade/unified-source-loaders";
import { describeBoundedHistory } from "@/lib/trade/bounded-history-display";
import {walletEstimatedPnl,walletBalance,coBuyCount,displayAmount,buildWalletEvidence} from "@/lib/trade/blockchain-profile-model";

const FiltersPanel = dynamic(() => import("@/components/trade/FiltersPanel"), {
  loading: () => <div className="glass rounded-xl border border-bg-border p-4 text-xs text-white/40">Загружаю фильтры…</div>,
});
const WalletRow = dynamic(() => import("@/components/trade/WalletRow"), {
  loading: () => <div className="glass rounded-lg border border-bg-border p-4 text-xs text-white/40">Загружаю кошелёк…</div>,
});
export interface LocalPreviewCoverage {
  provider: "helius-getTransactionsForAddress";
  mode: "single-page-pump-proof-preview";
  status: "partial";
  pageLimit: number;
  recordsRead: number;
  version1Rows: number;
  verifiedPumpAmmSwaps: number;
  verifiedSolSwaps: number;
  verifiedSwapsTotal?: number;
  cacheState?: "miss"|"joined"|"hit";
  evidenceScope?: "mint_address_activity_not_all_token_trades";
  confirmedSwaps?: Array<{status:"verified_sol_swap"|"verified_other_quote_swap";signature:string;trader:string;timestamp:number;slot:number|null;side:"buy"|"sell";baseMint:string;baseAmount:number;quoteMint:string;quoteAmount:number;priceInQuote:number;source:"pump_amm_exact_event_settlement"|"pump_bonding_curve_settlement";baseAmountRaw?:string;baseDecimals?:number;quoteAmountRaw?:string;quoteDecimals?:number}>;

  verifiedOtherQuoteSwaps: number;
  unsupportedRows: number;
  malformedRows: number;
  hasMore: boolean;
  sampleStart: number | null;
  sampleEnd: number | null;
  observedTransactions: {signature: string; timestamp: number; slot: number | null; version: "legacy" | 0 | 1 | null; status: "unclassified" | "verified_sol_swap" | "verified_other_quote_swap"}[];
}
export interface AnalysisData {
  mint: string;
  summary: {
    totalVolumeSol: number;
    totalVolumeUsd: number | null;
    totalTrades: number;
    uniqueWallets: number;
    uniqueSolWallets?: number;
    biggestBuy?: { wallet: string; amountSol: number };
    biggestSell?: { wallet: string; amountSol: number };
    periodStart?: number | null;
    periodEnd?: number | null;
    totalRawTrades?: number;
    historyTruncated?: boolean;
    maxTradesRequested?: number;
  };
  wallets: WalletRowData[];
  dev: { address: string; userTag?: string | null } | null;
  bundles: { id: string; size: number; totalVolumeSol: number; wallets: string[]; method?:string; heuristic?:boolean }[];
  timeline: { ts: number; buyVolSol: number; sellVolSol: number; price: number }[];
  trades: CompactTrade[];
  fetchedAt: number;
  truncated?: boolean;
  previewCoverage?: LocalPreviewCoverage;
  campaignAssessment?: CampaignAssessment;
}

const ANALYSIS_PAGE_STATE_KEY = "trade.analysis.page.v1";
const ANALYSIS_RESULTS_STATE_PREFIX = "trade.analysis.results.v1:";

interface TradeAnalysisPageState {
  mint: string;
  data: AnalysisData | null;
  error: string | null;
}

interface AnalysisResultsViewState {
  filters: TradeFilters;
  sortKey: SortKey;
  sortDir: SortDir;
  openPanel: DetailPanel;
}

export default function TradeAnalysisPage() {
  const params = useSearchParams();
  // Only restore the initial URL on mount. Shallow URL updates must not
  // rehydrate a previous response over an in-flight analysis.
  const initialMint = useRef(params.get("mint")?.trim() || "").current;
  const initialTab = useRef(normalizeAnalysisTab(params.get("tab"))).current;
  const mintRef = useRef(initialMint);
  const tabRef = useRef<AnalysisTab>(initialTab);
  const [activeTab, setActiveTab] = useState(initialTab);
  const [analysisRevision, setAnalysisRevision] = useState(0);
  const activeRequest = useRef<AnalysisRequest | null>(null);

  const [mint, setMint] = useState(initialMint);
  const [data, setData] = useState<AnalysisData | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ phase: string; fetched: number; page: number } | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [nowTick, setNowTick] = useState(0);
  const [hasRestoredState, setHasRestoredState] = useState(false);
  const [sourceSnapshot,setSourceSnapshot] = useState<SourceSnapshot<UnifiedValues>|null>(null);
  const sourceCoordinatorRef = useRef<UnifiedSourceCoordinator<UnifiedValues>|null>(null);
  if (!sourceCoordinatorRef.current) sourceCoordinatorRef.current = new UnifiedSourceCoordinator(makeUnifiedLoaders(),setSourceSnapshot,{
    ttlMs:90000,maxMints:4,timeoutMs:{telegramArchive:12000,telegramDossier:15000,telegramLive:45000,twitter:15000,twitterDossier:15000,twitterLive:45000,kol:20000}
  });
  const sourceCoordinator = sourceCoordinatorRef.current;
  const sharedSources = sourceSnapshot?.mint===mint ? sourceSnapshot : sourceCoordinator.cached(mint);
  const sourcesBusy = Object.values(sharedSources.slots).some(slot=>slot.phase==="loading");
  const mainBusy = isLoading || sourcesBusy;

  const cancelMain = useCallback(()=>{
    if(activeRequest.current){
      activeRequest.current.controller.abort();
      activeRequest.current=null;
      setIsLoading(false);setProgress(null);setStartedAt(null);
      setError("Запрос блокчейна отменён. Уже полученные данные других источников сохранены.");
    }
    sourceCoordinator.cancel();
  },[sourceCoordinator]);


  useEffect(() => {
    const restored = sanitizeStoredAnalysisPage(loadPageState<unknown>(ANALYSIS_PAGE_STATE_KEY, null));
    if (restored && (!initialMint || restored.mint === initialMint)) {
      if (restored.mint && isValidAnalysisMint(restored.mint)) {
        mintRef.current = restored.mint;
        setMint(restored.mint);
        if (!initialMint && !new URLSearchParams(window.location.search).has("mint")) {
          window.history.replaceState(null, "", unifiedAnalysisTarget(restored.mint, tabRef.current, window.location.search));
        }
      }
      if (restored.data && isUsableAnalysisFinal(restored.data, restored.mint)) setData(restored.data as AnalysisData);
      if (restored.error) setError(restored.error);
    }
    setHasRestoredState(true);
  }, [initialMint]);

  useEffect(() => {
    if (!hasRestoredState) return;
    savePageState<TradeAnalysisPageState>(ANALYSIS_PAGE_STATE_KEY, {
      mint,
      data,
      error,
    });
  }, [hasRestoredState, mint, data, error]);

  // 1s tick while loading so ETA updates live
  useEffect(() => {
    if (!isLoading) return;
    const id = setInterval(() => setNowTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [isLoading]);

  useEffect(() => () => {
    activeRequest.current?.controller.abort();
    activeRequest.current = null;
    sourceCoordinator.cancel(false);
  }, [sourceCoordinator]);

  const runAnalysis = useCallback(async (m: string, refresh = false, explicit = false) => {
    m = m.trim();
    if (!isValidAnalysisMint(m)) return;
    if (explicit && sourceCoordinator.isPending(m)) return;
    const current = beginAnalysisRequest(activeRequest.current, m);
    if (!current) return;
    activeRequest.current = current;
    const requestId = crypto.randomUUID();
    // Only the explicit primary Analyze/Refresh action starts bounded social
    // sources. URL hydration/tab navigation never starts them or paid AI.
    if (explicit) sourceCoordinator.start(m,requestId,refresh);
    else { if (mintRef.current!==m) sourceCoordinator.cancel(false); setSourceSnapshot(sourceCoordinator.cached(m)); }
    const isCurrent = () => activeRequest.current === current && !current.controller.signal.aborted;
    mintRef.current = m;
    setMint(m);
    setAnalysisRevision((value) => value + 1);
    setIsLoading(true);
    setError(null);
    setProgress(null);
    setData(null);
    setStartedAt(Date.now());
    // Mint is client state; a server flight/navigation is unnecessary.
    const target = unifiedAnalysisTarget(m, tabRef.current, window.location.search);
    if (window.location.pathname + window.location.search !== target) {
      window.history.replaceState(null, "", target);
    }
    let finalData: AnalysisData | null = null;
    const consumeLine = (line: string) => {
      if (!line.trim() || !isCurrent()) return;
      let evt: { type: string; [k: string]: unknown };
      try { evt = JSON.parse(line); } catch { throw new Error("Некорректный ответ анализа"); }
      if (!evt || typeof evt !== "object") throw new Error("Некорректный ответ анализа");
      if (evt.type === "progress") {
        setProgress({ phase: String(evt.phase), fetched: Number(evt.fetched), page: Number(evt.page) });
      } else if (evt.type === "final") {
        const { type: _t, ...rest } = evt;
        void _t;
        if (!isUsableAnalysisFinal(rest, m)) throw new Error("Некорректная структура результатов анализа");
        finalData = rest as unknown as AnalysisData;
      } else if (evt.type === "error") {
        throw new Error(String(evt.message || "Источник истории трейдов недоступен"));
      }
    };
    try {
      const r = await fetch(
        `/api/trade/analyze-stream?mint=${encodeURIComponent(m)}${refresh ? "&refresh=1" : ""}`,
        { cache: "no-store", signal: current.controller.signal, headers:{"x-analysis-request-id":requestId} }
      );
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done || !isCurrent()) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) consumeLine(line);
        }
        consumeLine(buf + decoder.decode());
      } finally {
        reader.releaseLock();
      }
      if (!isCurrent()) return;
      if (!finalData) throw new Error("Сервис анализа не вернул результат");
      setData(finalData);
    } catch (e: unknown) {
      if (!isCurrent()) return;
      setError(formatAnalysisFailure(e));
      setData(null);
    } finally {
      if (activeRequest.current === current) {
        activeRequest.current = null;
        setIsLoading(false);
        setProgress(null);
        setStartedAt(null);
      }
      current.controller.abort();
    }
  }, [sourceCoordinator]);

  useEffect(() => {
    if (!isValidAnalysisMint(initialMint) || !shouldAutoAnalyze(initialTab)) return;
    const restored = sanitizeStoredAnalysisPage(loadPageState<unknown>(ANALYSIS_PAGE_STATE_KEY, null));
    // Keep an explicit previous failure visible after reload; retry only when
    // the user clicks Analyze or Refresh, not on every equivalent URL hydration.
    const canReuseRestored = restored?.mint === initialMint &&
      ((restored.data && isUsableAnalysisFinal(restored.data, initialMint)) || !!restored.error);
    if (!canReuseRestored) void runAnalysis(initialMint);
  }, [initialMint, initialTab, runAnalysis]);

  const changeTab = useCallback((tab: AnalysisTab) => {
    tabRef.current = tab;
    setActiveTab(tab);
    const target = unifiedAnalysisTarget(mintRef.current, tab, window.location.search);
    if (window.location.pathname + window.location.search !== target) {
      window.history.replaceState(null, "", target);
    }
  }, []);

  // Handle explicit links/browser navigation into this page, but ignore query
  // hydration from our own native history writes. A tab-only change never starts
  // an analysis, or rehydrates old session results over an active stream.
  const observedMint = params.get("mint")?.trim() || "";
  const observedTab = normalizeAnalysisTab(params.get("tab"));
  useEffect(() => {
    const actual = new URLSearchParams(window.location.search);
    if ((actual.get("mint")?.trim() || "") !== observedMint ||
        normalizeAnalysisTab(actual.get("tab")) !== observedTab) return;
    if (observedTab !== tabRef.current) {
      tabRef.current = observedTab;
      setActiveTab(observedTab);
    }
    if (observedMint === mintRef.current) return;
    activeRequest.current?.controller.abort();
    activeRequest.current = null;
    mintRef.current = observedMint;
    setMint(observedMint);
    setData(null);
    setError(null);
    setIsLoading(false);
    setProgress(null);
    setStartedAt(null);
    setAnalysisRevision((value) => value + 1);
    if (isValidAnalysisMint(observedMint) && shouldAutoAnalyze(observedTab)) void runAnalysis(observedMint);
  }, [observedMint, observedTab, runAnalysis]);

  const lastBoundedHistory = data?.mint === mint && data.previewCoverage
    ? describeBoundedHistory({mint: data.mint, coverage: data.previewCoverage, fetchedAt: data.fetchedAt}, mint) : null;

  return (
    <div className="space-y-5" data-tag="trade.analysis_page">
      <header className="overflow-hidden rounded-2xl border border-bg-border bg-gradient-to-r from-bg-card via-bg-card to-primary/5">
        <div className="flex flex-col gap-3 p-4 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-primary/25 bg-primary/10">
              <TrendingUp className="h-5 w-5 text-primary" />
            </div>
            <div>
              <h1 className="text-base font-semibold text-content sm:text-lg">Trade · Analysis</h1>
              <p className="mt-1 text-[11px] leading-5 text-content-faint">Глубокий анализ трейдов, кошельков и DEV-активности по Pump.fun токенам</p>
            </div>
          </div>
          {isValidAnalysisMint(mint) && <div className="rounded-lg border border-bg-border bg-bg-card/70 px-3 py-2 font-mono text-[10px] text-content-faint">{mint.slice(0, 8)}…{mint.slice(-7)}</div>}
        </div>
      </header>

      {/* Search */}
      <div className="flex gap-2 items-stretch">
        <div className="min-w-0 flex-1">
          <SearchBar onSearch={(value)=>void runAnalysis(value,false,true)} isLoading={mainBusy} initialValue={mint} />
        </div>
        {isValidAnalysisMint(mint) && (
          <button
            type="button"
            onClick={() => runAnalysis(mint, true, true)}
            disabled={mainBusy}
            title="Сбросить кеш и переанализировать"
            className="px-3 py-3 rounded-lg bg-white/5 border border-bg-border text-white/70 hover:text-white disabled:opacity-40 flex items-center"
            data-tag="trade.refresh"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? "animate-spin" : ""}`} />
          </button>
        )}
      </div>

      {mainBusy && <button type="button" onClick={cancelMain} className="rounded-lg border border-bg-border px-3 py-2 text-xs text-content-muted" data-tag="trade.analysis.cancel">Отменить общий анализ</button>}

      <AnalysisTabs activeTab={activeTab} onChange={changeTab} disabled={!isValidAnalysisMint(mint)} />

      {activeTab !== "overview" && activeTab !== "twitter" && activeTab !== "telegram" && hasRestoredState && isValidAnalysisMint(mint) && !isLoading && (!data || lastBoundedHistory) && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-bg-border bg-bg-card/60 p-3" data-tag="trade.analysis.shared-chain-status">
          <div className="min-w-0 text-xs text-content-muted" role="status">
            {lastBoundedHistory ? <>
              <p>{lastBoundedHistory.text}</p>
              <p className="mt-1">Получено: <time dateTime={new Date(lastBoundedHistory.fetchedAt).toISOString()}>{new Date(lastBoundedHistory.fetchedAt).toLocaleString("ru-RU")}</time>. {lastBoundedHistory.hasMore ? "Есть следующая страница. " : ""}Полный список подписей и подтверждённых сделок выборки доступен во вкладке «Блокчейн».</p>
            </> : <p>Выборка блокчейна для текущего токена ещё не получена. Данные не считаются нулевыми.</p>}
          </div>
          <button type="button" className="rounded-lg border border-bg-border px-3 py-2 text-xs font-medium text-content hover:bg-white/5" disabled={mainBusy} onClick={() => runAnalysis(mint, true, true)} data-tag="trade.analysis.refresh-preview">
            Обновить выборку
          </button>
        </section>
      )}


      {/* Error */}
      {error && ((activeTab !== "telegram" && activeTab !== "twitter") || !isValidAnalysisMint(mint)) && (
        <div className="flex items-start gap-2 p-3 rounded-lg bg-neon-red/10 border border-neon-red/30 text-sm">
          <AlertTriangle className="w-4 h-4 text-neon-red mt-0.5" />
          <div>
            <div className="text-neon-red font-semibold">Ошибка анализа</div>
            <div className="text-white/60 text-xs mt-0.5">{error}</div>
          </div>
        </div>
      )}

      {hasRestoredState && !isValidAnalysisMint(mint) && !isLoading && !error && (
        <AnalysisCommandCenter mint="" overview data={null} sources={sharedSources} loading={false} failed={false} onTab={changeTab}
          market={<p className="rounded-xl border border-bg-border p-4 text-sm text-content-muted">Введите адрес токена и нажмите «Анализировать». Здесь появятся рыночные показатели и результаты по четырём источникам.</p>}
          chart={<p className="px-4 pb-4 text-sm text-content-muted">Для графика нужен адрес токена.</p>}/>
      )}

      {/* Loading */}
      {isLoading && activeTab !== "telegram" && activeTab !== "twitter" && (
        <div className={activeTab === "overview" ? "flex items-center justify-center gap-3 rounded-xl border border-bg-border py-3" : "flex flex-col items-center justify-center py-24 glass rounded-xl border border-bg-border gap-3"}>
          <Loader2 className="w-7 h-7 animate-spin text-neon-purple" />
          <div className="text-center">
            <div className="text-sm text-white/80 font-medium">
              {progress?.phase === "fetching" && `Загружаю историю токена… ${progress.fetched.toLocaleString()} трейдов`}
              {progress?.phase === "classifying" && `Классифицирую кошельки… (${progress.fetched.toLocaleString()} трейдов)`}
              {progress?.phase === "enriching" && "Получаю балансы и статус кошельков…"}
              {!progress && "Подключаюсь к Pump.fun…"}
            </div>
            {/* Elapsed time + ETA */}
            {startedAt && (() => {
              void nowTick; // re-render every second
              const elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
              const fetched = progress?.fetched ?? 0;
              const target = 3000;
              let etaText = "";
              if (progress?.phase === "fetching" && fetched > 50 && fetched < target) {
                const rate = fetched / Math.max(1, elapsedSec); // trades/sec
                const etaSec = Math.ceil((target - fetched) / rate);
                etaText = ` · осталось ~${etaSec}с`;
              }
              const mins = Math.floor(elapsedSec / 60);
              const secs = elapsedSec % 60;
              const elapsedText = mins > 0 ? `${mins}м ${secs}с` : `${secs}с`;
              return (
                <div className="mt-1 text-[11px] text-white/40">
                  Прошло {elapsedText}{etaText}
                </div>
              );
            })()}
            {progress?.phase === "fetching" && (
              <div className="mt-2 w-64 h-1.5 bg-white/5 rounded-full overflow-hidden">
                <div
                  className="h-full bg-neon-purple transition-all"
                  style={{ width: `${Math.min(100, (progress.fetched / 3000) * 100)}%` }}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* Results */}
      {hasRestoredState && isValidAnalysisMint(mint) && (
        <UnifiedAnalysisPanels
          key={mint}
          mint={mint}
          activeTab={activeTab}
          chainFailed={Boolean(error)}
          onTab={changeTab}
          analysisRevision={analysisRevision}
          analysisLoading={isLoading}
          sources={sharedSources}
          data={data?.mint === mint ? data : null}
          results={data?.mint === mint && !isLoading ? (data.previewCoverage ? <BoundedAnalysisPreview key={mint} data={data} /> : <AnalysisResults key={mint} data={data} />) : null}
        />
      )}
    </div>
  );
}

function formatConfirmedPrice(value:number){return value>0&&value<0.000001?value.toPrecision(6):value.toLocaleString("ru-RU",{maximumFractionDigits:12});}

function BoundedAnalysisPreview({data}: {data: AnalysisData}) {
  const coverage = data.previewCoverage!;
  const evidence = buildWalletEvidence(data,null);
  const verified = evidence.profiles.flatMap(p=>p.trades).filter(r=>r.evidence==="pump_settlement").sort((a,b)=>b.timestamp-a.timestamp||a.signature.localeCompare(b.signature));
  const fmt = (n: number) => n.toLocaleString("ru-RU", { maximumFractionDigits: 6 });
  const time = (n: number | null) => n == null ? "—" : new Date(n * 1000).toLocaleString("ru-RU");
  const cards = [
    ["Транзакции в выборке", fmt(coverage.recordsRead)],
    ["Подтверждённые SOL-сделки", fmt(coverage.verifiedSolSwaps)],
    ["Объём подтверждённых сделок", coverage.verifiedSolSwaps ? `${fmt(data.summary.totalVolumeSol)} SOL` : "—"],
    ["Кошельки по всем показанным котировкам", fmt(evidence.profiles.length)],
  ];
  return <section className="space-y-4 rounded-2xl border border-bg-border bg-bg-card/60 p-4" data-tag="trade.analysis.helius-preview">
    <div role="note" className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs leading-5 text-content-muted" data-tag="trade.analysis.helius-preview-coverage">
      <h2 className="mb-1 text-sm font-semibold text-amber-200">Ограниченный анализ · Helius</h2>
      Одна страница недавних успешных транзакций (до {coverage.pageLimit}), не полная история токена. Показаны подтверждённые SOL и другие котировки Pump / PumpSwap с доказанным событием и движением средств. Другие площадки не исключены. PnL, свежесть кошельков, бандлы и риск по этой выборке не рассчитаны.
      <div className="mt-1">Прочитано: {coverage.recordsRead} (v1: {coverage.version1Rows}). PumpSwap с доказанным settlement: {coverage.verifiedPumpAmmSwaps}. Другие подтверждённые котировки: {coverage.verifiedOtherQuoteSwaps}. Не подтверждено этим декодером: {coverage.unsupportedRows}. Некорректных записей: {coverage.malformedRows}. {coverage.hasMore ? "У источника есть следующая страница." : "Другие площадки и неполное покрытие декодера не исключены."}</div>
      <div>Период выборки: {time(coverage.sampleStart)} — {time(coverage.sampleEnd)}</div>
    </div>
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {cards.map(([label,value]) => <div key={label} className="rounded-xl border border-bg-border bg-bg-elevated/35 p-3"><div className="text-[10px] text-content-faint">{label}</div><div className="mt-1 text-sm font-semibold text-content">{value}</div></div>)}
    </div>
    {coverage.confirmedSwaps && <section className="overflow-x-auto rounded-xl border border-bg-border p-3" data-tag="trade.analysis.confirmed-swaps">
      <h3 className="mb-2 text-sm font-semibold">Подтверждённые сделки — {verified.length}</h3>
      {coverage.cacheState==="hit"&&<p className="text-xs text-content-muted">Свежая сохранённая выборка: повторный запрос RPC не потребовался.</p>}
      {coverage.cacheState==="joined"&&<p className="text-xs text-content-muted">Выборка получена совместно с уже выполнявшимся запросом.</p>}
      <p className="mb-2 text-xs text-content-muted">Количество относится только к проверенной странице. Цена и объём указаны в фактической quote-валюте, не в USD или условном SOL. PnL по этой выборке не рассчитан.</p>
      {verified.length>0?<table className="w-full text-left text-xs"><thead className="text-content-faint"><tr><th className="p-2">Время</th><th className="p-2">Кошелёк / сделка</th><th className="p-2">Направление</th><th className="p-2">Токенов</th><th className="p-2">Quote</th><th className="p-2">Цена (quote)</th></tr></thead><tbody>
      {verified.map(r=><tr key={r.signature} className="border-t border-bg-border">
        <td className="p-2">{time(r.timestamp)}</td><td className="p-2 font-mono" title={r.wallet}><a className="text-primary underline" href={"https://solscan.io/tx/"+r.signature} target="_blank" rel="noopener noreferrer">{r.wallet.slice(0,8)}…</a></td><td className="p-2">{r.side==="buy"?"Buy":"Sell"}</td><td className="p-2" title={r.baseRaw??undefined}>{fmt(r.baseAmount)}</td><td className="p-2" title={r.quoteMint+" / "+(r.quoteRaw??"")}>{fmt(r.quoteAmount)} {r.quoteMint==="So11111111111111111111111111111111111111112"?"SOL":r.quoteMint.slice(0,6)+"…"+r.quoteMint.slice(-4)}</td><td className="p-2">{formatConfirmedPrice(r.priceInQuote)}</td>
      </tr>)}
      </tbody></table>:<p className="text-xs text-content-muted">В этой ограниченной выборке нет подтверждённых сделок.</p>}
    </section>}
    {coverage.observedTransactions.length > 0 && <div className="overflow-x-auto rounded-xl border border-bg-border p-3" data-tag="trade.analysis.helius-preview-observed">
      <h3 className="mb-2 text-sm font-semibold text-content">Наблюдаемые транзакции</h3>
      <table className="w-full text-left text-xs"><thead className="text-content-faint"><tr><th className="p-2">Время</th><th className="p-2">Подпись</th><th className="p-2">Версия</th><th className="p-2">Доказательство</th></tr></thead><tbody>
      {coverage.observedTransactions.map(r=><tr key={r.signature} className="border-t border-bg-border"><td className="p-2">{time(r.timestamp)}</td><td className="p-2 font-mono" title={r.signature}>{r.signature.slice(0,12)}…{r.signature.slice(-6)}</td><td className="p-2">{r.version===null?"—":String(r.version)}</td><td className="p-2">{r.status==="verified_sol_swap"?"SOL-сделка подтверждена":r.status==="verified_other_quote_swap"?"Другая котировка подтверждена":"Не классифицировано"}</td></tr>)}
      </tbody></table>
    </div>}
    {data.trades.length ? <div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead className="text-content-faint"><tr><th className="p-2">Время</th><th className="p-2">Кошелёк</th><th className="p-2">Тип</th><th className="p-2">SOL</th><th className="p-2">Токены</th></tr></thead><tbody>{data.trades.map((t,i) => <tr key={t.sig || i} className="border-t border-bg-border"><td className="p-2">{time(t.ts)}</td><td className="p-2 font-mono" title={t.w}>{t.w.slice(0,8)}…{t.w.slice(-5)}</td><td className="p-2">{t.t===1?"BUY":"SELL"}</td><td className="p-2">{fmt(t.s)}</td><td className="p-2">{fmt(t.n)}</td></tr>)}</tbody></table></div> : <p className="rounded-xl border border-bg-border p-3 text-sm text-content-muted">В полученном фрагменте этот декодер не подтвердил SOL-сделки. Это не означает, что токен не торговался.</p>}
  </section>;
}
const TAB_ICONS = {
  overview: LayoutDashboard, blockchain: Activity, telegram: Send,
  twitter: Twitter, kols: Users, ai: BrainCircuit,
};
function AnalysisTabs({ activeTab, onChange, disabled }: { activeTab: AnalysisTab; onChange: (tab: AnalysisTab) => void; disabled: boolean }) {
  return (
    <nav className="grid grid-cols-2 gap-2 rounded-2xl border border-bg-border bg-bg-card/70 p-2 md:grid-cols-3 xl:grid-cols-6" aria-label="Разделы анализа" data-tag="trade.analysis.tabs.v2">
      {ANALYSIS_TABS.map((tab) => {
        const Icon = TAB_ICONS[tab.id];
        const active = activeTab === tab.id;
        return (
          <button key={tab.id} type="button" disabled={disabled} onClick={() => onChange(tab.id)} aria-current={active ? "page" : undefined}
            aria-label={tab.label}
            className={`group relative min-w-0 overflow-hidden rounded-xl border px-3 py-2.5 text-left transition ${active ? "border-primary/35 bg-gradient-to-br from-primary/15 to-primary/5 text-content shadow-sm" : "border-transparent bg-bg-elevated/30 text-content-muted hover:border-bg-border hover:bg-bg-elevated/70 hover:text-content"} disabled:cursor-not-allowed disabled:opacity-40`}>
            {active && <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-primary" />}
            <div className="flex items-center gap-2">
              <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${active ? "bg-primary/15 text-primary" : "bg-white/5 text-content-faint group-hover:text-content-muted"}`}><Icon className="h-3.5 w-3.5" /></div>
              <div className="min-w-0">
                <div className="truncate text-[11px] font-semibold sm:text-xs"><span className="hidden sm:inline">{tab.label}</span><span className="sm:hidden">{tab.shortLabel}</span></div>
                <div className="hidden truncate text-[9px] text-content-faint lg:block">{tab.subtitle}</div>
              </div>
            </div>
          </button>
        );
      })}
    </nav>
  );
}

type SortKey = "pnl" | "volume";
type SortDir = "asc" | "desc";

type DetailPanel = null | "trades" | "wallets" | "bundles";

function AnalysisResults({ data }: { data: AnalysisData }) {
  const [filters, setFilters] = useState<TradeFilters>(DEFAULT_FILTERS);
  const [sortKey, setSortKey] = useState<SortKey>("pnl");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [openPanel, setOpenPanel] = useState<DetailPanel>(null);
  const stateKey = `${ANALYSIS_RESULTS_STATE_PREFIX}${data.mint}`;
  const [hasRestoredState, setHasRestoredState] = useState(false);

  useEffect(() => {
    const restored = loadPageState<AnalysisResultsViewState | null>(stateKey, null);
    if (!restored) {
      setFilters(DEFAULT_FILTERS);
      setSortKey("pnl");
      setSortDir("desc");
      setOpenPanel(null);
      return;
    }
    setFilters(restored.filters ?? DEFAULT_FILTERS);
    setSortKey(restored.sortKey ?? "pnl");
    setSortDir(restored.sortDir ?? "desc");
    setOpenPanel(restored.openPanel ?? null);
    setHasRestoredState(true);
  }, [stateKey]);

  useEffect(() => {
    if (!hasRestoredState) return;
    savePageState<AnalysisResultsViewState>(stateKey, {
      filters,
      sortKey,
      sortDir,
      openPanel,
    });
  }, [stateKey, hasRestoredState, filters, sortKey, sortDir, openPanel]);

  useEffect(() => {
    if (loadPageState<AnalysisResultsViewState | null>(stateKey, null)) return;
    setHasRestoredState(true);
  }, [stateKey]);

  const wallets = data.wallets as unknown as WalletRowData[];

  const filtered = useMemo(() => {
    const list = wallets.filter((w) => {
      if (filters.showFresh && !(w.freshnessVerified === true && w.isFresh === true)) return false;
      if (filters.showSmart && !(w.smartClassificationAvailable === true && w.isSmart === true)) return false;
      if (filters.showBundled && !w.bundleId) return false;
      if (filters.showWash && !w.isWashTrader) return false;
      // USD valuation is unavailable in this source; do not filter by fictitious conversion.
      if (filters.search && !w.address.includes(filters.search.trim()))
        return false;
      return true;
    });
    // Sort
    list.sort((a, b) => {
      const av = sortKey === "pnl" ? walletEstimatedPnl(a)?.sol ?? null : a.volumeSol;
      const bv = sortKey === "pnl" ? walletEstimatedPnl(b)?.sol ?? null : b.volumeSol;
      if (av===null||bv===null) return av===bv?0:av===null?1:-1;
      return sortDir === "asc" ? av - bv : bv - av;
    });
    return list;
  }, [wallets, filters, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  const exportCsv = useCallback(() => {
    const headers = [
      "address",
      "buys",
      "sells",
      "volumeSol",
      "estimatedTokenLocalFifoPnlSol",
      "estimatedTokenLocalFifoPnlPercent",
      "solBalance",
      "isFresh",
      "isSmart",
      "isWashTrader",
      "bundleId",
      "coBuyProximityCount30s",
    ];
    const rows = filtered.map((w) =>
      [
        w.address,
        w.buys,
        w.sells,
        w.volumeSol.toFixed(6),
        walletEstimatedPnl(w)?.sol.toFixed(6) ?? "",
        walletEstimatedPnl(w)?.percent.toFixed(2) ?? "",
        walletBalance(w)?.toFixed(6) ?? "",
        w.freshnessVerified === true ? w.isFresh : "",
        w.smartClassificationAvailable === true ? w.isSmart : "",
        w.isWashTrader,
        w.bundleId ?? "",
        coBuyCount(w) ?? "",
      ].join(",")
    );
    const blob = new Blob([headers.join(",") + "\n" + rows.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `analysis-${data.mint.slice(0, 8)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [filtered, data.mint]);

  return (
    <div className="space-y-4">
      <div role="note" className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-3 text-xs text-white/70">
        <strong className="text-amber-200">Оценочная статистика:</strong> Без проверенных исторических курсов фильтры по USD не применяются. PnL и число уникальных трейдеров ниже
        могут быть неполными; это не подтверждённый расчёт по всей истории Solana.
        {" "}<a className="underline text-white" href={"/trade/analysis/evidence?mint="+encodeURIComponent(data.mint)}>Смотреть сохранённые on-chain доказательства</a>.
      </div>
      {/* Summary — clickable cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label="Volume" value={`${data.summary.totalVolumeSol.toFixed(2)} SOL`} />
        <Stat
          label="Trades"
          value={data.summary.totalTrades.toLocaleString()}
          active={openPanel === "trades"}
          onClick={() => setOpenPanel((p) => (p === "trades" ? null : "trades"))}
          hint="Самые активные кошельки"
        />
        <Stat
          label="Unique Wallets"
          value={data.summary.uniqueWallets.toLocaleString()}
          active={openPanel === "wallets"}
          onClick={() => setOpenPanel((p) => (p === "wallets" ? null : "wallets"))}
          hint="Топ прибыльных"
        />
        <Stat
          label="Синхронные группы (эвристика)"
          value={data.bundles.length.toString()}
          active={openPanel === "bundles"}
          onClick={() => data.bundles.length > 0 && setOpenPanel((p) => (p === "bundles" ? null : "bundles"))}
          hint="Группы кошельков"
          disabled={data.bundles.length === 0}
        />
      </div>

      {/* Detail panel */}
      {openPanel && (
        <DetailPanelView
          panel={openPanel}
          wallets={wallets}
          bundles={data.bundles}
          trades={data.trades}
          onClose={() => setOpenPanel(null)}
        />
      )}

      {/* Period info */}
      {data.summary.periodStart && data.summary.periodEnd && (
        <div className="text-xs text-white/40 flex flex-wrap gap-x-3 gap-y-1">
          <span>
            <span className="text-white/30">Период:</span>{" "}
            <span className="text-white/70">
              {new Date(data.summary.periodStart * 1000).toLocaleString()}
            </span>{" → "}
            <span className="text-white/70">
              {new Date(data.summary.periodEnd * 1000).toLocaleString()}
            </span>
          </span>
          <span>
            <span className="text-white/30">Продолжительность:</span>{" "}
            <span className="text-white/70">
              {formatDuration(data.summary.periodEnd - data.summary.periodStart)}
            </span>
          </span>
          {data.summary.totalRawTrades && data.summary.totalRawTrades !== data.summary.totalTrades && (
            <span className="text-warning">
              Сырых трейдов: {data.summary.totalRawTrades.toLocaleString()}
            </span>
          )}
        </div>
      )}

      <details className="overflow-hidden rounded-xl border border-bg-border">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3">
          <span className="text-sm font-semibold text-white">
            Таблицы кошельков ({filtered.length.toLocaleString()})
          </span>
          <span className="text-[10px] text-white/40">
            открыть / закрыть
          </span>
        </summary>

        <div className="space-y-4 border-t border-bg-border p-4">
      {/* Filters */}
      <FiltersPanel
        filters={filters}
        onChange={setFilters}
        walletsCount={wallets.length}
        filteredCount={filtered.length}
        usdAvailable={false}
      />

      {/* Wallets list */}
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-white">
          Wallets ({filtered.length.toLocaleString()})
        </h3>

        <div className="flex items-center gap-1 ml-2">
          <span className="text-[10px] uppercase tracking-wider text-white/40">Сортировка:</span>
          <SortButton
            label="PnL"
            active={sortKey === "pnl"}
            dir={sortKey === "pnl" ? sortDir : null}
            onClick={() => toggleSort("pnl")}
          />
          <SortButton
            label="Volume"
            active={sortKey === "volume"}
            dir={sortKey === "volume" ? sortDir : null}
            onClick={() => toggleSort("volume")}
          />
        </div>

        <button
          type="button"
          onClick={exportCsv}
          disabled={filtered.length === 0}
          className="ml-auto px-3 py-1.5 rounded-md bg-white/5 border border-bg-border text-xs text-white/70 hover:text-white flex items-center gap-1.5 disabled:opacity-40"
        >
          <Download className="w-3.5 h-3.5" />
          Export CSV
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="glass rounded-xl border border-bg-border p-6 text-center text-sm text-white/40">
          Нет кошельков, соответствующих фильтрам
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.slice(0, 200).map((w) => (
            <WalletRow key={w.address} w={w} allTrades={data.trades} />
          ))}
          {filtered.length > 200 && (
            <div className="text-center text-xs text-white/40 py-2">
              Показано 200 из {filtered.length}. Используй CSV экспорт для полного списка.
            </div>
          )}
        </div>
      )}
        </div>
      </details>
    </div>
  );
}

function SortButton({
  label,
  active,
  dir,
  onClick,
}: {
  label: string;
  active: boolean;
  dir: SortDir | null;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-tag={`trade.sort_${label.toLowerCase()}`}
      className={
        "px-2.5 py-1 rounded-md text-xs font-medium border flex items-center gap-1 transition " +
        (active
          ? "bg-neon-purple/15 border-neon-purple/40 text-neon-purple"
          : "bg-white/5 border-bg-border text-white/55 hover:text-white")
      }
      title={`Сортировка по ${label} (${dir === "asc" ? "возрастание" : dir === "desc" ? "убывание" : "клик для активации"})`}
    >
      {label}
      {active && (dir === "asc" ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />)}
    </button>
  );
}

function formatDuration(sec: number): string {
  if (sec < 60) return `${sec}с`;
  if (sec < 3600) return `${Math.floor(sec / 60)} мин`;
  if (sec < 86400) return `${(sec / 3600).toFixed(1)} ч`;
  return `${(sec / 86400).toFixed(1)} дн`;
}

function Stat({
  label,
  value,
  hint,
  active,
  disabled,
  onClick,
}: {
  label: string;
  value: string;
  hint?: string;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}) {
  const clickable = !!onClick && !disabled;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`glass rounded-lg border px-4 py-3 text-left w-full transition-all ${
        active
          ? "border-neon-purple/50 bg-neon-purple/5"
          : clickable
          ? "border-bg-border hover:border-neon-purple/30 hover:bg-white/5 cursor-pointer"
          : "border-bg-border cursor-default"
      } disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:border-bg-border`}
    >
      <div className="text-[10px] uppercase tracking-wider text-white/40">{label}</div>
      <div className="text-base font-semibold text-white mt-0.5">{value}</div>
      {hint && clickable && (
        <div className="text-[10px] text-neon-purple/70 mt-1">→ {hint}</div>
      )}
    </button>
  );
}

// ── Detail panels for clickable summary cards ────────────────
function DetailPanelView({
  panel,
  wallets,
  bundles,
  trades,
  onClose,
}: {
  panel: "trades" | "wallets" | "bundles";
  wallets: WalletRowData[];
  bundles: { id: string; size: number; totalVolumeSol: number; wallets: string[]; method?:string; heuristic?:boolean }[];
  trades: CompactTrade[];
  onClose: () => void;
}) {
  const title =
    panel === "trades" ? "Самые активные кошельки" :
    panel === "wallets" ? "Топ прибыльных кошельков" :
    "Синхронные покупки (эвристика)";

  return (
    <div className="glass rounded-xl border border-neon-purple/30 p-4 animate-in fade-in duration-200">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold text-white">{title}</h3>
        <button
          onClick={onClose}
          className="text-white/40 hover:text-white text-xs px-2 py-1 rounded hover:bg-white/5"
        >
          ✕ Закрыть
        </button>
      </div>

      {panel === "trades" && <TopActiveWallets wallets={wallets} />}
      {panel === "wallets" && <TopProfitableWallets wallets={wallets} />}
      {panel === "bundles" && <TopBundles bundles={bundles} wallets={wallets} trades={trades} />}
    </div>
  );
}

function TopActiveWallets({ wallets }: { wallets: WalletRowData[] }) {
  const top = useMemo(() => {
    return [...wallets]
      .map((w) => ({ ...w, totalTrades: w.buys + w.sells }))
      .sort((a, b) => b.totalTrades - a.totalTrades)
      .slice(0, 20);
  }, [wallets]);

  return (
    <div className="space-y-1">
      {top.map((w, i) => (
        <div key={w.address} className="flex items-center gap-3 px-3 py-2 rounded-md hover:bg-white/5 text-xs">
          <span className="text-white/30 w-6">#{i + 1}</span>
          <span className="font-mono text-white/80 flex-1 truncate">{w.address.slice(0, 8)}…{w.address.slice(-6)}</span>
          <span className="text-white">{w.totalTrades} трейдов</span>
          <span className="text-white/50">({w.buys}B / {w.sells}S)</span>
          <span className="text-content-muted">{walletEstimatedPnl(w) ? displayAmount(walletEstimatedPnl(w)?.sol,2)+" SOL (оценка)" : "PnL неизвестен"}</span>
        </div>
      ))}
    </div>
  );
}

function TopProfitableWallets({ wallets }: { wallets: WalletRowData[] }) {
  const top = useMemo(() => {
    return [...wallets]
      .filter((w) => (walletEstimatedPnl(w)?.sol ?? 0) > 0)
      .sort((a, b) => b.pnlSol - a.pnlSol)
      .slice(0, 20);
  }, [wallets]);

  if (top.length === 0) {
    return <div className="text-xs text-white/40 py-4 text-center">Нет положительных подтверждённых по полноте оценок FIFO в выборке</div>;
  }
  return (
    <div className="space-y-1">
      {top.map((w, i) => (
        <div key={w.address} className="flex items-center gap-3 px-3 py-2 rounded-md hover:bg-white/5 text-xs">
          <span className="text-white/30 w-6">#{i + 1}</span>
          <span className="font-mono text-white/80 flex-1 truncate">{w.address.slice(0, 8)}…{w.address.slice(-6)}</span>
          <span className="text-success font-semibold">+{w.pnlSol.toFixed(3)} SOL · оценка</span>
          <span className="text-white/50">({w.pnlPercent >= 0 ? "+" : ""}{w.pnlPercent.toFixed(1)}%)</span>
          <span className="text-white/60">{w.volumeSol.toFixed(1)} vol</span>
          {w.bundleId && <span className="text-neon-purple text-[10px]">📦 {w.bundleId.slice(0, 6)}</span>}
        </div>
      ))}
    </div>
  );
}

function TopBundles({
  bundles,
  wallets,
  trades,
}: {
  bundles: { id: string; size: number; totalVolumeSol: number; wallets: string[]; method?:string; heuristic?:boolean }[];
  wallets: WalletRowData[];
  trades: CompactTrade[];
}) {
  const [expanded, setExpanded] = useState<string | null>(null);

  const enriched = useMemo(() => {
    const walletMap = new Map(wallets.map((w) => [w.address, w]));
    return bundles
      .map((b) => {
        const estimates=b.wallets.map(addr=>walletEstimatedPnl(walletMap.get(addr)));
        const totalPnl=estimates.every(v=>v!==null)?estimates.reduce((sum,v)=>sum+(v?.sol??0),0):null;
        return { ...b, totalPnl };
      })
      .sort((a, b) => b.totalVolumeSol - a.totalVolumeSol)
      .slice(0, 20);
  }, [bundles, wallets]);

  return (
    <div className="space-y-2">
      {enriched.map((b, i) => {
        const isOpen = expanded === b.id;
        return (
          <div key={b.id} className="rounded-md bg-white/5 border border-bg-border overflow-hidden">
            <button
              type="button"
              onClick={() => setExpanded(isOpen ? null : b.id)}
              className={`w-full text-left px-3 py-2 text-xs transition ${
                isOpen ? "bg-neon-purple/10 border-b border-neon-purple/30" : "hover:bg-white/5"
              }`}
            >
              <div className="flex items-center gap-3">
                <span className="text-white/30 w-6">#{i + 1}</span>
                <span className="font-mono text-neon-purple">📦 {b.id}</span>
                <span className="text-white/60">{b.size} кошельков</span>
                <span className="text-white">{b.totalVolumeSol.toFixed(2)} SOL объём</span>
                <span className="ml-auto text-content-muted">{b.totalPnl===null?"Σ оценок FIFO —":displayAmount(b.totalPnl,2)+" SOL · Σ оценок FIFO"}</span>
                <span className="text-white/30 text-[10px]">{isOpen ? "▲ скрыть" : "▼ график"}</span>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {b.wallets.slice(0, 8).map((addr) => (
                  <span key={addr} className="px-1.5 py-0.5 rounded bg-white/5 text-[10px] font-mono text-white/60">
                    {addr.slice(0, 6)}…{addr.slice(-4)}
                  </span>
                ))}
                {b.wallets.length > 8 && (
                  <span className="px-1.5 py-0.5 text-[10px] text-white/40">+{b.wallets.length - 8}</span>
                )}
              </div>
            </button>

            {isOpen && (
              <div className="p-3 bg-bg/40">
                <BundleChart trades={trades} bundleWallets={new Set(b.wallets)} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── Bundle chart: shows all token trades + highlights bundle members' trades ──
function BundleChart({
  trades,
  bundleWallets,
}: {
  trades: CompactTrade[];
  bundleWallets: Set<string>;
}) {
  const W = 800;
  const H = 220;
  const PAD = { top: 10, right: 8, bottom: 18, left: 56 };
  const fmtPrice = (value: number) => displayAmount(value,12);
  const fmtTime = (s: number) =>
    new Date(s * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

  const [hover, setHover] = useState<{ trade: CompactTrade; x: number; y: number } | null>(null);

  const sorted = useMemo(() => [...trades].sort((a, b) => a.ts - b.ts), [trades]);
  if (sorted.length < 2) {
    return <div className="text-xs text-white/40 text-center py-6">Недостаточно данных для графика</div>;
  }

  const minTs = sorted[0].ts;
  const maxTs = sorted[sorted.length - 1].ts;
  const tsRange = Math.max(1, maxTs - minTs);
  const prices = sorted.map((t) => t.p);
  const minP = Math.min(...prices);
  const maxP = Math.max(...prices);
  const pRange = Math.max(maxP - minP, maxP * 0.001 || 1e-12);

  const xOf = (ts: number) => PAD.left + ((ts - minTs) / tsRange) * (W - PAD.left - PAD.right);
  const yOf = (p: number) => PAD.top + (1 - (p - minP) / pRange) * (H - PAD.top - PAD.bottom);

  const pathD = sorted.map((t, i) => `${i === 0 ? "M" : "L"}${xOf(t.ts).toFixed(1)},${yOf(t.p).toFixed(1)}`).join(" ");
  const bundleTrades = sorted.filter((t) => bundleWallets.has(t.w));
  const bundleBuys = bundleTrades.filter((t) => t.t === 1).length;
  const bundleSells = bundleTrades.filter((t) => t.t === 0).length;
  const bundleSolVolume = bundleTrades.reduce((s, t) => s + t.s, 0);

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const p = minP + f * pRange;
    return { y: yOf(p), label: fmtPrice(p) };
  });

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3 text-[10px] text-white/60">
        <span className="flex items-center gap-1">
          <span className="w-2 h-2 rounded-full bg-success" /> BUY
        </span>
        <span className="flex items-center gap-1">
          <span className="w-2 h-2 rounded-full bg-neon-red" /> SELL
        </span>
        <span className="ml-2 text-white/80">
          SOL/ток. · {bundleTrades.length} трейдов · {bundleBuys}B / {bundleSells}S · {bundleSolVolume.toFixed(2)} SOL
        </span>
      </div>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-52" onMouseLeave={() => setHover(null)}>
          {ticks.map((t, i) => (
            <g key={i}>
              <line x1={PAD.left} x2={W - PAD.right} y1={t.y} y2={t.y} stroke="rgba(255,255,255,0.06)" strokeWidth={1} />
              <text x={PAD.left - 4} y={t.y + 3} textAnchor="end" fontSize={9} fill="rgba(255,255,255,0.4)">
                {t.label}
              </text>
            </g>
          ))}
          <path d={pathD} fill="none" stroke="rgba(168,85,247,0.4)" strokeWidth={1} />

          {bundleTrades.map((t) => {
            const cx = xOf(t.ts);
            const cy = yOf(t.p);
            const isBuy = t.t === 1;
            const r = Math.max(4, Math.min(11, Math.sqrt(t.s) * 5));
            const isHover = hover?.trade.sig === t.sig;
            return (
              <g
                key={t.sig}
                onMouseEnter={() => setHover({ trade: t, x: cx, y: cy })}
                style={{ cursor: "pointer" }}
              >
                <circle cx={cx} cy={cy} r={Math.max(r + 4, 12)} fill="transparent" />
                <circle
                  cx={cx} cy={cy}
                  r={isHover ? r + 2 : r}
                  fill={isBuy ? "rgba(34,197,94,0.4)" : "rgba(239,68,68,0.4)"}
                  stroke={isHover ? "#fff" : isBuy ? "#22c55e" : "#ef4444"}
                  strokeWidth={isHover ? 2 : 1.5}
                  style={{ transition: "all 120ms" }}
                />
              </g>
            );
          })}

          {hover && (
            <line
              x1={hover.x} x2={hover.x}
              y1={PAD.top} y2={H - PAD.bottom}
              stroke="rgba(255,255,255,0.15)"
              strokeDasharray="3 3"
              strokeWidth={1}
              pointerEvents="none"
            />
          )}

          <text x={PAD.left} y={H - 4} fontSize={9} fill="rgba(255,255,255,0.4)">{fmtTime(minTs)}</text>
          <text x={W - PAD.right} y={H - 4} fontSize={9} fill="rgba(255,255,255,0.4)" textAnchor="end">
            {fmtTime(maxTs)}
          </text>
        </svg>

        {hover && (
          <div
            className="absolute pointer-events-none z-10"
            style={{
              left: `calc(${(hover.x / W) * 100}% + 8px)`,
              top: `calc(${(hover.y / H) * 100}% - 4px)`,
              transform: hover.x > W * 0.7 ? "translate(calc(-100% - 16px), -100%)" : "translateY(-100%)",
            }}
          >
            <div
              className={`min-w-[180px] rounded-lg border backdrop-blur-md shadow-2xl px-3 py-2 text-xs ${
                hover.trade.t === 1 ? "border-success/40" : "border-neon-red/40"
              }`}
              style={{ background: hover.trade.t === 1 ? "rgba(8,28,18,0.92)" : "rgba(36,12,15,0.92)" }}
            >
              <div className="flex items-center justify-between gap-2 pb-1 border-b border-white/10">
                <span className={`font-bold uppercase text-[10px] ${hover.trade.t === 1 ? "text-success" : "text-neon-red"}`}>
                  {hover.trade.t === 1 ? "● BUY" : "● SELL"}
                </span>
                <span className="text-white/40 text-[9px]">{fmtTime(hover.trade.ts)}</span>
              </div>
              <div className="pt-1.5 space-y-1">
                <div>
                  <div className="text-[9px] text-white/40 uppercase">Цена SOL/ток.</div>
                  <div className="text-sm font-bold text-white">{fmtPrice(hover.trade.p)}</div>
                </div>
                <div className="grid grid-cols-2 gap-2 pt-1 border-t border-white/10">
                  <div>
                    <div className="text-[9px] text-white/40">SOL</div>
                    <div className="text-[11px] font-mono text-white">{hover.trade.s.toFixed(4)}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-[9px] text-white/40">Wallet</div>
                    <div className="text-[10px] font-mono text-neon-purple">{hover.trade.w.slice(0, 4)}…{hover.trade.w.slice(-4)}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
