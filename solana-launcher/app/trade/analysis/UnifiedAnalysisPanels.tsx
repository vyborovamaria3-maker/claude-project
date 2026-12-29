"use client";

import { useEffect, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { BrainCircuit, Users } from "lucide-react";
import TokenInfo from "@/components/trade/TokenInfo";
import {sourceStatusText,type SourceSnapshot} from "@/lib/trade/unified-source-coordinator";
import type {UnifiedValues,UnifiedKolResponse} from "@/lib/trade/unified-source-loaders";
import { summarizeKolRows, type AnalysisTab } from "@/lib/trade/unified-analysis-state";
import type { AnalysisData } from "./page";
import {finiteDisplayNumber, formatDisplayCount} from "@/lib/trade/display-number";
import AnalysisPanelBoundary from "./AnalysisPanelBoundary";
import AnalysisCommandCenter from "./AnalysisCommandCenter";
import BlockchainWorkspace from "./BlockchainWorkspace";
import type {MarketFields} from "@/lib/trade/command-center-market";

function Loading() {
  return <div className="glass rounded-2xl border border-bg-border p-6 text-sm text-content-muted">Загружаю раздел…</div>;
}
const PumpFunChart = dynamic(() => import("@/components/PumpFunChart"), { ssr: false, loading: Loading });
const HoldersTab = dynamic(() => import("@/components/chart/tabs/HoldersTab"), { loading: Loading });
const DevAnalysis = dynamic(() => import("@/components/trade/DevAnalysis"), { loading: Loading });
const TokenCampaignPanel = dynamic(() => import("@/components/trade/TokenCampaignPanel"), { loading: Loading });
const BlockchainAnalyticsDashboard = dynamic(() => import("@/components/trade/BlockchainAnalyticsDashboard"), { loading: Loading });
const DevForensicsTab = dynamic(() => import("@/components/chart/tabs/DevForensicsTab"), { loading: Loading });
const DevHistoryV2 = dynamic(() => import("@/components/trade/DevHistoryV2"), { loading: Loading });
const BlockchainAiReportPanel = dynamic(() => import("@/components/trade/BlockchainAiReportPanel"), { loading: Loading });
const ForensicEvidencePanel = dynamic(() => import("@/components/trade/ForensicEvidencePanel"), { loading: Loading });
const SocialIntelligencePanel = dynamic(() => import("@/components/trade/SocialIntelligencePanel"), { loading: Loading });
const TelegramArchivePanel = dynamic(() => import("@/components/trade/TelegramArchivePanel"), { loading: () => <section className="glass rounded-2xl border border-bg-border p-6" aria-label="Общий вывод по Telegram-анализу токена"><h2 className="text-sm font-semibold">Общий вывод по Telegram-анализу токена</h2><p className="mt-2 text-sm text-content-muted">Загружаем раздел…</p></section> });
const XIntelligencePanel = dynamic(() => import("@/components/trade/XIntelligencePanel"), { loading: () => <section className="glass rounded-2xl border border-bg-border p-6" aria-label="Общий вывод по X-анализу токена"><h2 className="text-sm font-semibold">Общий вывод по X-анализу токена</h2><p className="mt-2 text-sm text-content-muted">Загружаем раздел…</p></section> });
const KolIntelligencePanel = dynamic(() => import("@/components/trade/KolIntelligencePanel"), { loading: Loading });
const KolAiAnalysis = dynamic(() => import("@/components/trade/KolAiAnalysis"), { loading: Loading });

type Props = {
  mint: string;
  activeTab: AnalysisTab;
  analysisRevision: number;
  analysisLoading: boolean;
  chainFailed: boolean;
  onTab: (tab: AnalysisTab) => void;
  sources:SourceSnapshot<UnifiedValues>;
  data: AnalysisData | null;
  results: ReactNode;
};
type KolState = { data: UnifiedKolResponse | null; loading: boolean; error: string | null };

function RequestPanel({ title, children }: { title: string; children: ReactNode }) {
  const [requested, setRequested] = useState(false);
  return requested ? <>{children}</> : (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-bg-border bg-bg-card/60 p-4">
      <h3 className="text-sm font-semibold text-content">{title}</h3>
      <button type="button" className="rounded-lg border border-primary/25 bg-primary/10 px-3 py-2 text-xs text-primary" onClick={() => setRequested(true)}>Загрузить по запросу</button>
    </section>
  );
}

function display(value: unknown, usd = false) {
  const n = finiteDisplayNumber(value);
  return n === null ? "-" : (usd ? "$" : "") + formatDisplayCount(n);
}
function KolOverviewCard({ state }: { state: KolState }) {
  const data = state.data;
  const isComplete = !!data?.configured && !!data.available && !data.stale && !data.errors?.length;
  const k = summarizeKolRows(data?.kolTrades ?? [], isComplete);
  const smart = summarizeKolRows(data?.smartMoneyTrades ?? [], isComplete);
  return (
    <section className="min-w-0 overflow-hidden rounded-2xl border border-bg-border bg-bg-card/60" data-tag="trade.analysis.overview.kols">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-bg-border px-4 py-3">
        <div className="flex items-center gap-2"><Users className="h-4 w-4 text-primary" /><h2 className="text-sm font-semibold text-content">KOLs / Smart Money</h2></div>
      </div>
      <div className="grid grid-cols-2 gap-2 p-4 md:grid-cols-4">
        {[["KOL trades", k.count], ["KOL wallets", k.wallets], ["Smart trades", smart.count], ["Smart wallets", smart.wallets], ["KOL net", k.net], ["Smart Money net", smart.net]].map(([label, value], index) =>
          <div key={String(label)} className={"rounded-xl border border-bg-border bg-bg-elevated/35 px-3 py-2.5 " + (index >= 4 ? "col-span-2" : "")}>
            <div className="text-[9px] uppercase tracking-wide text-content-faint">{label}</div>
            <div className="mt-1 font-mono text-sm font-semibold text-content">{state.loading ? "…" : display(value as number | null, index >= 4)}</div>
          </div>
        )}
      </div>
      {data?.localKol && <div className="border-t border-bg-border p-3 text-xs space-y-2" data-tag="trade.analysis.kol-local">
        <h3 className="font-semibold">Локальные KOL-сведения</h3>
        <p className="text-content-muted">Источник: локальный архив событий KOL. {data.localKol.status==="evidence"?"Есть подтверждённая архивная выборка.":data.localKol.status==="historical"?"Найдена только историческая активность.":data.localKol.status==="empty"?"В доступной выборке нет событий. Это не отсутствие KOL на рынке.":"Источник недоступен."} Полный охват рынка, PnL и принадлежность кошельков не подтверждены.</p>
        <p>Исторических событий: {display(data.localKol.historicalEventCount)}.</p>
        {Object.entries(data.localKol.windows).map(([window,v])=><p key={window}>{window}: покупатели {display(v.buyers)} · продавцы {display(v.sellers)} · событий Buy {display(v.buy_event_count)} / Sell {display(v.sell_event_count)}</p>)}
        {data.localKol.actors.length>0&&<ul className="divide-y divide-bg-border">{data.localKol.actors.map(a=><li key={a.handle} className="py-2"><strong>{a.handle}</strong> · событий {display(a.trades)} · {a.verified?"профиль подтверждён":"профиль не подтверждён"}{a.lastActivityAt&&<span className="text-content-muted"> · {new Date(a.lastActivityAt).toLocaleString("ru-RU")}</span>}</li>)}</ul>}
      </div>}
      {data?.gmgnStatus&&<p className="px-4 pb-2 text-xs text-content-muted">GMGN / Smart Money: {data.gmgnStatus==="not_configured"?"не подключён":data.gmgnStatus==="cache_miss"?"нет сохранённой выборки":data.gmgnStatus==="unavailable"?"недоступен":"ограниченная выборка"}.</p>}
      <p className="px-4 pb-4 text-[11px] text-content-faint" role="status">
        {state.error ?? (state.loading ? "Проверяю источник…" :
          !data ? "Запустите общий анализ." :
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
export default function UnifiedAnalysisPanels({ mint, activeTab, analysisRevision, analysisLoading, chainFailed, onTab, sources, data, results }: Props) {
  
  const [marketSnapshot,setMarketSnapshot]=useState<MarketFields|null>(null);
  const chainView = activeTab === "overview";
  const [seenBlockchain, setSeenBlockchain] = useState(activeTab === "blockchain");
  const kol:KolState={data:sources.slots.kol.data,loading:sources.slots.kol.phase==="loading",error:sources.slots.kol.reason?sourceStatusText(sources.slots.kol):null};
  const [kolAiRequestId, setKolAiRequestId] = useState<string|null>(null);
  useEffect(() => {
    if (activeTab === "blockchain") setSeenBlockchain(true);
  }, [activeTab]);
  useEffect(()=>setKolAiRequestId(null),[analysisRevision]);
  const kolAiReady = Boolean(kol.data?.available && kol.data.configured && !kol.data.stale && !kol.data.errors?.length && Number.isSafeInteger(kol.data.fetchedAt) && (kol.data.kolTrades.length || kol.data.smartMoneyTrades.length));
  return (
    <div className="space-y-4" data-tag="trade.analysis.unified">
      {activeTab!=="overview" && activeTab!=="telegram" && activeTab!=="twitter" && <section className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4" aria-label="Общий анализ — состояния источников" data-tag="trade.analysis.source-status">
        {([["Блокчейн",analysisLoading?"Загрузка…":data?"Получена выборка.":"Результат не получен."],["Telegram",sourceStatusText(sources.slots.telegramLive)+" Архив: "+sourceStatusText(sources.slots.telegramArchive)+" Досье: "+sourceStatusText(sources.slots.telegramDossier)],["X / Twitter","Свежий поиск: "+sourceStatusText(sources.slots.twitterLive)+" Архив: "+sourceStatusText(sources.slots.twitter)+" Досье: "+sourceStatusText(sources.slots.twitterDossier)],["KOL / Smart Money",sourceStatusText(sources.slots.kol)]] as const).map(([label,text])=><div key={label} className="rounded-lg border border-bg-border p-3 text-xs" role="status"><strong>{label}</strong><p className="text-content-muted mt-1">{text}</p></div>)}
      </section>}

      {chainView && <AnalysisCommandCenter mint={mint} overview={activeTab==="overview"} data={data} sources={sources} loading={analysisLoading} failed={chainFailed} onTab={onTab} marketData={marketSnapshot}
        chart={<AnalysisPanelBoundary key={mint + ":chart"} label="График"><PumpFunChart mint={mint} showBottomTabs={false} /></AnalysisPanelBoundary>}
        market={<AnalysisPanelBoundary key={mint + ":info"} label="Данные токена"><TokenInfo mint={mint} compact={activeTab==="overview"} onMarket={setMarketSnapshot} /></AnalysisPanelBoundary>}/>}

      {(seenBlockchain || activeTab === "blockchain") && <section hidden={activeTab !== "blockchain"} data-tag="trade.analysis.blockchain-container">
        <AnalysisPanelBoundary key={mint + ":chain-workspace"} label="Блокчейн">
          <BlockchainWorkspace mint={mint} data={data} kol={kol.data} loading={analysisLoading} failed={chainFailed} results={results}
            holders={<>
              <RequestPanel title="Концентрация держателей · отдельный запрос"><AnalysisPanelBoundary label="Держатели"><HoldersTab mint={mint} /></AnalysisPanelBoundary></RequestPanel>
              <RequestPanel title="Связи аккаунтов / кампании · отдельный запрос"><AnalysisPanelBoundary key={mint + ":campaign:" + analysisRevision} label="Связи аккаунтов"><TokenCampaignPanel mint={mint} initialData={data?.campaignAssessment} preferInitialData /></AnalysisPanelBoundary></RequestPanel>
            </>}
            methods={<>
              <RequestPanel title="Blockchain Analytics · V3.4 / V3.5 (расширенный запрос)"><BlockchainAnalyticsDashboard mint={mint} /></RequestPanel>
              <RequestPanel title="DEV · исходный анализ (расширенный запрос)"><DevAnalysis mint={mint} /></RequestPanel>
              <RequestPanel title="История запусков DEV (расширенный запрос)"><DevHistoryV2 mint={mint} /></RequestPanel>
              <RequestPanel title="Dev Forensics (расширенный запрос)"><DevForensicsTab mint={mint} /></RequestPanel>
              <RequestPanel title="Сохранённые on-chain доказательства"><div id="verified-evidence"><ForensicEvidencePanel mintOverride={mint} /></div></RequestPanel>
              <RequestPanel title="График и сведения токена · отдельный запрос"><PumpFunChart mint={mint} showBottomTabs={false} /><TokenInfo mint={mint} compact={false} onMarket={setMarketSnapshot} /></RequestPanel>
              {data?.previewCoverage ? <p className="p-3 text-xs text-content-muted">Для ограниченной выборки откройте AI / EE: используется уже полученный снимок.</p> : <RequestPanel title="AI-анализ блокчейна"><BlockchainAiReportPanel mint={mint} /></RequestPanel>}
            </>} />
        </AnalysisPanelBoundary>
      </section>}

      <section hidden={activeTab !== "kols"} className={activeTab === "kols" ? "space-y-4" : undefined} data-tag="trade.analysis.tab.kols">
        <KolOverviewCard state={kol} />
        {(kol.loading || kol.data || kol.error) && <KolIntelligencePanel mint={mint} shared={kol} />}
        {kolAiReady && !kolAiRequestId && (
          <button type="button" className="flex items-center gap-2 rounded-xl border border-primary/25 bg-primary/10 px-4 py-3 text-xs text-primary" onClick={() => setKolAiRequestId(crypto.randomUUID())}>
            <BrainCircuit className="h-4 w-4" /> Запустить AI-анализ KOLs
          </button>
        )}
        {kolAiRequestId && kolAiReady && kol.data && <KolAiAnalysis mint={mint} sourceOverride={kol.data} requestId={kolAiRequestId} />}
      </section>

      {activeTab === "twitter" && <AnalysisPanelBoundary key={mint + ":x-workspace"} label="X / Twitter"><XIntelligencePanel key={mint} mint={mint} archive={sources.slots.twitter} dossier={sources.slots.twitterDossier} live={sources.slots.twitterLive} telegram={sources.slots.telegramDossier} chain={data} chainLoading={analysisLoading} chainFailed={chainFailed}/></AnalysisPanelBoundary>}

      {activeTab === "telegram" && <AnalysisPanelBoundary key={mint + ":telegram-workspace"} label="Telegram"><TelegramArchivePanel key={mint} mint={mint} archive={sources.slots.telegramArchive} live={sources.slots.telegramLive} dossier={sources.slots.telegramDossier} twitter={sources.slots.twitter} chain={data} chainLoading={analysisLoading} chainFailed={chainFailed} /></AnalysisPanelBoundary>}
      {activeTab==="ai" && <section data-tag="trade.analysis.shared-social">
        <AnalysisPanelBoundary key={mint + ":social:" + analysisRevision} label="Социальный анализ"><SocialIntelligencePanel key={analysisRevision} requestOnly={true} embedded={{ mint, view: "ai", chain: data?.previewCoverage ? null : data, chainPreview: data?.previewCoverage ? { mint: data.mint, coverage: data.previewCoverage, summary: data.summary, fetchedAt: data.fetchedAt } : null, chainLoading: analysisLoading }} /></AnalysisPanelBoundary>
      </section>}
    </div>
  );
}
