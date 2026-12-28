"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { Activity, BrainCircuit, Database, RefreshCw, Users } from "lucide-react";
import TokenInfo from "@/components/trade/TokenInfo";
import type { KolResponse } from "@/components/trade/KolIntelligencePanel";
import type { SocialAnalysisView } from "@/components/trade/SocialIntelligencePanel";
import { summarizeKolRows, type AnalysisTab } from "@/lib/trade/unified-analysis-state";
import type { AnalysisData } from "./page";
import { useAnalysisRequestOnly } from "./AnalysisRuntime";

function Loading() {
  return <div className="glass rounded-2xl border border-bg-border p-6 text-sm text-content-muted">Загружаю раздел…</div>;
}
const PumpFunChart = dynamic(() => import("@/components/PumpFunChart"), { ssr: false, loading: Loading });
const DevAnalysis = dynamic(() => import("@/components/trade/DevAnalysis"), { loading: Loading });
const TokenCampaignPanel = dynamic(() => import("@/components/trade/TokenCampaignPanel"), { loading: Loading });
const BlockchainAnalyticsDashboard = dynamic(() => import("@/components/trade/BlockchainAnalyticsDashboard"), { loading: Loading });
const DevForensicsTab = dynamic(() => import("@/components/chart/tabs/DevForensicsTab"), { loading: Loading });
const DevHistoryV2 = dynamic(() => import("@/components/trade/DevHistoryV2"), { loading: Loading });
const BlockchainAiReportPanel = dynamic(() => import("@/components/trade/BlockchainAiReportPanel"), { loading: Loading });
const ForensicEvidencePanel = dynamic(() => import("@/components/trade/ForensicEvidencePanel"), { loading: Loading });
const SocialIntelligencePanel = dynamic(() => import("@/components/trade/SocialIntelligencePanel"), { loading: Loading });
const TelegramArchivePanel = dynamic(() => import("@/components/trade/TelegramArchivePanel"), { loading: Loading });
const XArchiveEvidencePanel = dynamic(() => import("@/components/trade/XArchiveEvidencePanel"), { loading: Loading });
const KolIntelligencePanel = dynamic(() => import("@/components/trade/KolIntelligencePanel"), { loading: Loading });
const KolAiAnalysis = dynamic(() => import("@/components/trade/KolAiAnalysis"), { loading: Loading });

type Props = {
  mint: string;
  activeTab: AnalysisTab;
  analysisRevision: number;
  analysisLoading: boolean;
  data: AnalysisData | null;
  results: ReactNode;
};
type KolState = { data: KolResponse | null; loading: boolean; error: string | null };
const EMPTY_KOL: KolState = { data: null, loading: false, error: null };

function RequestPanel({ title, children }: { title: string; children: ReactNode }) {
  const [requested, setRequested] = useState(false);
  return requested ? <>{children}</> : (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-bg-border bg-bg-card/60 p-4">
      <h3 className="text-sm font-semibold text-content">{title}</h3>
      <button type="button" className="rounded-lg border border-primary/25 bg-primary/10 px-3 py-2 text-xs text-primary" onClick={() => setRequested(true)}>Загрузить по запросу</button>
    </section>
  );
}

function display(value: number | null, usd = false) {
  return value == null ? "—" : (usd ? "\u0024" : "") + value.toLocaleString("ru-RU", { maximumFractionDigits: 2 });
}
function KolOverviewCard({ state, onLoad, allowLoad }: { state: KolState; onLoad: () => void; allowLoad: boolean }) {
  const data = state.data;
  const isComplete = !!data?.configured && !!data.available && !data.stale && !data.errors?.length;
  const k = summarizeKolRows(data?.kolTrades ?? [], isComplete);
  const smart = summarizeKolRows(data?.smartMoneyTrades ?? [], isComplete);
  return (
    <section className="min-w-0 overflow-hidden rounded-2xl border border-bg-border bg-bg-card/60" data-tag="trade.analysis.overview.kols">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-bg-border px-4 py-3">
        <div className="flex items-center gap-2"><Users className="h-4 w-4 text-primary" /><h2 className="text-sm font-semibold text-content">KOLs / Smart Money</h2></div>
        {allowLoad && <button type="button" onClick={onLoad} disabled={state.loading}
          className="inline-flex items-center gap-2 rounded-lg border border-bg-border px-3 py-2 text-xs text-content-muted disabled:opacity-40">
          <RefreshCw className="h-3.5 w-3.5" />{state.loading ? "Загрузка…" : data ? "Обновить" : "Загрузить GMGN"}
        </button>}
      </div>
      <div className="grid grid-cols-2 gap-2 p-4 md:grid-cols-4">
        {[["KOL trades", k.count], ["KOL wallets", k.wallets], ["Smart trades", smart.count], ["Smart wallets", smart.wallets], ["KOL net", k.net], ["Smart Money net", smart.net]].map(([label, value], index) =>
          <div key={String(label)} className={"rounded-xl border border-bg-border bg-bg-elevated/35 px-3 py-2.5 " + (index >= 4 ? "col-span-2" : "")}>
            <div className="text-[9px] uppercase tracking-wide text-content-faint">{label}</div>
            <div className="mt-1 font-mono text-sm font-semibold text-content">{state.loading ? "…" : display(value as number | null, index >= 4)}</div>
          </div>
        )}
      </div>
      <p className="px-4 pb-4 text-[11px] text-content-faint" role="status">
        {state.error ?? (state.loading ? "Проверяю источник…" :
          !data ? "Нажмите «Загрузить GMGN», чтобы получить данные по этому токену." :
          !data.configured || !data.available ? "Источник GMGN недоступен. Это не отсутствие активности." :
          !isComplete ? "Данные частичные или устарели; показаны только полученные записи." :
          "Последняя выборка GMGN, не вся история рынка.")}
        {data?.fetchedAt && Number.isFinite(data.fetchedAt) ? " Снимок: " + new Date(data.fetchedAt).toLocaleString("ru-RU") : ""}
      </p>
    </section>
  );
}

// This component is keyed by the committed mint, never by the selected tab.
// The chain stream itself belongs to TradeAnalysisPage. Each requested source
// retains its response across mode switches; new mint cancels old work.
export default function UnifiedAnalysisPanels({ mint, activeTab, analysisRevision, analysisLoading, data, results }: Props) {
  const requestOnly = useAnalysisRequestOnly();
  const chainView = activeTab === "overview" || activeTab === "blockchain";
  const [seenChain, setSeenChain] = useState(chainView);
  const [seenBlockchain, setSeenBlockchain] = useState(activeTab === "blockchain");
  const [kol, setKol] = useState<KolState>(EMPTY_KOL);
  const [kolAiRequestId, setKolAiRequestId] = useState<string|null>(null);
  const kolRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    if (chainView) setSeenChain(true);
    if (activeTab === "blockchain") setSeenBlockchain(true);
  }, [chainView, activeTab]);
  useEffect(() => () => kolRequest.current?.abort(), []);

  const loadKol = useCallback(async () => {
    if (kolRequest.current && !kolRequest.current.signal.aborted) return;
    const controller = new AbortController();
    kolRequest.current = controller;
    setKolAiRequestId(null);
    setKol({ data: null, loading: true, error: null });
    try {
      const response = await fetch("/api/trade/kols?mint=" + encodeURIComponent(mint), {
        cache: "no-store", credentials: "include", signal: controller.signal,
      });
      const value = await response.json() as KolResponse;
      if (!response.ok || value.mint !== mint ||
          !Array.isArray(value.kolTrades) || !Array.isArray(value.smartMoneyTrades) ||
          !Array.isArray(value.liveSignals)) throw new Error("invalid KOL response");
      if (!controller.signal.aborted) setKol({ data: value, loading: false, error: null });
    } catch {
      if (!controller.signal.aborted) setKol({ data: null, loading: false, error: "Не удалось получить выборку GMGN. Повторите вручную." });
    } finally {
      if (kolRequest.current === controller) kolRequest.current = null;
    }
  }, [mint]);

  const socialView: SocialAnalysisView = activeTab === "telegram" || activeTab === "twitter" || activeTab === "blockchain" || activeTab === "ai" ? activeTab : "all";
  const kolAiReady = Boolean(kol.data?.available && kol.data.configured && !kol.data.stale && !kol.data.errors?.length && Number.isSafeInteger(kol.data.fetchedAt) && (kol.data.kolTrades.length || kol.data.smartMoneyTrades.length));
  return (
    <div className="space-y-4" data-tag="trade.analysis.unified">
      {chainView && <div className="space-y-4" data-tag="trade.analysis.market">
        <PumpFunChart mint={mint} showBottomTabs={false} />
        <TokenInfo mint={mint} />
      </div>}

      {(seenChain || chainView) && <section hidden={!chainView} className={chainView ? "space-y-4" : undefined} data-tag="trade.analysis.tab.overview">
        <div className="grid gap-4 xl:grid-cols-[0.85fr_1.15fr]">
          <div className="min-w-0"><DevAnalysis mint={mint} /></div>
          <KolOverviewCard state={kol} onLoad={() => void loadKol()} allowLoad />
        </div>
        {!analysisLoading && <TokenCampaignPanel mint={mint} initialData={data?.campaignAssessment} preferInitialData />}
        {results}
      </section>}

      {(seenBlockchain || activeTab === "blockchain") && <section hidden={activeTab !== "blockchain"} className={activeTab === "blockchain" ? "space-y-4" : undefined} data-tag="trade.analysis.tab.blockchain">
        <div className="flex items-center gap-2 rounded-xl border border-bg-border p-3 text-content">
          <Activity className="h-4 w-4 text-primary" /> <h2 className="text-sm font-semibold">Блокчейн · V3.4 / V3.5 / DEV / AI</h2>
        </div>
        <RequestPanel title="Blockchain Analytics · V3.4 / V3.5"><BlockchainAnalyticsDashboard mint={mint} /></RequestPanel>
        <RequestPanel title="История запусков DEV"><DevHistoryV2 mint={mint} /></RequestPanel>
        <RequestPanel title="Dev Forensics"><DevForensicsTab mint={mint} /></RequestPanel>
        <div id="verified-evidence" className="space-y-4">
          <div className="flex items-center gap-2 text-content"><Database className="h-4 w-4 text-primary" /><h2 className="text-sm font-semibold">Проверенные данные</h2></div>
          <ForensicEvidencePanel mintOverride={mint} />
        </div>
        {data?.previewCoverage ? <p className="p-3 text-xs text-content-muted">Для ограниченной выборки откройте AI / EE: там используется уже полученный снимок. Повторный глубокий сбор недоступен.</p> : <RequestPanel title="AI-анализ блокчейна"><BlockchainAiReportPanel mint={mint} /></RequestPanel>}
      </section>}

      <section hidden={activeTab !== "kols"} className={activeTab === "kols" ? "space-y-4" : undefined} data-tag="trade.analysis.tab.kols">
        <KolOverviewCard state={kol} onLoad={() => void loadKol()} allowLoad />
        {(kol.loading || kol.data || kol.error) && <KolIntelligencePanel mint={mint} shared={kol} />}
        {kolAiReady && !kolAiRequestId && (
          <button type="button" className="flex items-center gap-2 rounded-xl border border-primary/25 bg-primary/10 px-4 py-3 text-xs text-primary" onClick={() => setKolAiRequestId(crypto.randomUUID())}>
            <BrainCircuit className="h-4 w-4" /> Запустить AI-анализ KOLs
          </button>
        )}
        {kolAiRequestId && kolAiReady && kol.data && <KolAiAnalysis mint={mint} sourceOverride={kol.data} requestId={kolAiRequestId} />}
      </section>

      {activeTab === "twitter" && <XArchiveEvidencePanel key={mint} mint={mint} />}

      {activeTab === "telegram" && <TelegramArchivePanel key={mint} mint={mint} />}
      <section hidden={activeTab === "kols" || activeTab === "telegram"} data-tag="trade.analysis.shared-social">
        <SocialIntelligencePanel key={analysisRevision} requestOnly={requestOnly} embedded={{ mint, view: socialView, chain: data?.previewCoverage ? null : data, chainPreview: data?.previewCoverage ? { mint: data.mint, coverage: data.previewCoverage, summary: data.summary, fetchedAt: data.fetchedAt } : null, chainLoading: analysisLoading }} />
      </section>
    </div>
  );
}
