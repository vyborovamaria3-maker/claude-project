"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useSearchParams } from "next/navigation";
import {takeTgGraphReceipt,hasTgGraphReceipt} from "@/lib/trade/tg-observed-opt-in.mjs";
import {takeXArchiveOptIn,hasXArchiveOptIn} from "@/lib/trade/x-archive-opt-in.mjs";
import { classifyTelegramTimeline, telegramArchiveWarning } from "@/lib/trade/telegram-source-state.mjs";
import {
  AlertTriangle,
  BrainCircuit,
  Gauge,
  Loader2,
  Network,
  Radar,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  Twitter,
  Zap,
} from "lucide-react";
import { siteDesign } from "@/lib/siteDesign";
import { unifiedAnalysisTarget } from "@/lib/trade/unified-analysis-state";
import {
  DEFAULT_SOCIAL_OPTIONS,
  IMPULSE_THRESHOLD_PCT,
  MINT_RE,
  clamp,
  deriveSocialMetrics,
  numberOr,
  pct,
  score,
  signedPct,
  toTimestamp,
  upsertWarning,
  type AiEnvelope,
  type ChainAnalysis,
  type Channel,
  type Lookback,
  type Market,
  type Metric,
  type PriceSocial,
  type SocialOptions,
  type SocialTimeline,
  type TimelineItem,
  type TwitterStats,
} from "@/lib/trade/social-intelligence";
import {
  buildSocialSourceParams,
  fetchJson,
  readChainStream,
} from "@/lib/trade/social-intelligence-api";
import {
  buildAnalysisSnapshot,
  type AnalysisSnapshot,
} from "@/lib/trade/intelligence-agent";


import { buildPartialChainAiSnapshot, type PartialChainAiInput } from "@/lib/trade/partial-chain-ai-snapshot";
import { describeBoundedHistory } from "@/lib/trade/bounded-history-display";

export type SocialAnalysisView = "all" | "blockchain" | "telegram" | "twitter" | "ai";
type EmbeddedSocial = {
  mint: string;
  view: SocialAnalysisView;
  chain: ChainAnalysis | null;
  chainPreview?: PartialChainAiInput | null;
  chainLoading: boolean;
};

export default function SocialIntelligencePanel({ requestOnly = false, embedded }: { requestOnly?: boolean; embedded?: EmbeddedSocial } = {}) {
  const embeddedMint = embedded?.mint;
  const embeddedChain = embedded?.chain ?? null;
  const embeddedPreview = embedded?.chainPreview ?? null;
  const embeddedChainLoading = embedded?.chainLoading ?? false;
  const view = embedded?.view ?? "all";
  const params = useSearchParams();
  const initialMintRef = useRef(embeddedMint ?? (params.get("mint")?.trim() || ""));
  const initialMint = initialMintRef.current;

  const [query, setQuery] = useState(initialMint);
  const [mint, setMint] = useState(initialMint);
  const [options, setOptions] = useState<SocialOptions>(DEFAULT_SOCIAL_OPTIONS);
  const [x, setX] = useState<TwitterStats | null>(null);
  const [tg, setTg] = useState<SocialTimeline | null>(null);
  const [market, setMarket] = useState<Market | null>(null);
  const [chain, setChain] = useState<ChainAnalysis | null>(null);
  const [ai, setAi] = useState<TokenRequestEnvelope | null>(null);
  const [snapshot, setSnapshot] = useState<AnalysisSnapshot | null>(null);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [loading, setLoading] = useState(false);
  const [chainLoading, setChainLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if(requestOnly)return;
    if (embeddedMint) return;
    void fetchJson<{ items: Channel[] }>("/api/trade/social-channels?limit=100")
      .then((value) => setChannels(Array.isArray(value.items) ? value.items : []))
      .catch(() => {});
  }, [requestOnly, embeddedMint]);

  const run = useCallback(
    async (next: string) => {
      const contract = (embeddedMint ?? next).trim();
      // The parent owns the contract and stream when embedded; a source
      // request cannot replace its address, race the chain load or navigate.
      if (embeddedMint && (embeddedChainLoading || (abortRef.current && !abortRef.current.signal.aborted))) return;
      if (!MINT_RE.test(contract)) {
        setError("Введи корректный Solana mint / CA.");
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      const analysisRequestId = crypto.randomUUID();
      abortRef.current = controller;

      setMint(contract);
      setQuery(contract);
      setLoading(true);
      setChainLoading(true);
      setError(null);
      setWarnings([]);
      setX(null);
      setTg(null);
      setMarket(null);
      setChain(null);
      setAi(null);
      setSnapshot(null);
      if (!embeddedMint) {
        const query = new URLSearchParams(window.location.search);
        query.set("mint", contract);
        const target = "/trade/analysis/social?" + query.toString();
        if (window.location.pathname + window.location.search !== target) window.history.replaceState(null, "", target);
      }

      if(requestOnly){
        try{
          const answer=await fetchJson<TokenRequestEnvelope>("/api/trade/social-ai",controller.signal,{
            method:"POST",headers:{"content-type":"application/json","x-analysis-request-id":analysisRequestId},body:JSON.stringify({mint:contract}),
          });
          if(!controller.signal.aborted)setAi(answer);
        }catch{
          if(!controller.signal.aborted)setError("Не удалось подготовить проверенный ответ. Проверьте адрес и повторите запрос.");
        }finally{
          if(!controller.signal.aborted){setLoading(false);setChainLoading(false);if(abortRef.current===controller)abortRef.current=null;}
        }
        return;
      }

      const { x: xParams, tg: tgParams } = buildSocialSourceParams(contract, options);

      // Reuse the validated, mint-scoped stream result from the analysis page.
      // An unavailable result remains null; never start a second stream here.
      const chainPromise = (embeddedMint ? Promise.resolve(embeddedChain) : readChainStream(contract, controller.signal))
        .then((value) => {
          if (!controller.signal.aborted) {
            setChain(value);
            if (embeddedMint && !value) {
              const prior = describeBoundedHistory(embeddedPreview, embeddedMint);
              setWarnings(items => upsertWarning(items, prior?.text ??
                "История сделок не получена; это не ноль. Откройте «Обзор» и обновите выборку."));
            }
          }
          return value;
        })
        .catch((chainError: unknown) => {
          if (controller.signal.aborted) return null;
          const message = chainError instanceof Error ? chainError.message : "недоступна";
          setWarnings((value) => upsertWarning(value, `Trade history: ${message}`));
          return null;
        })
        .finally(() => {
          if (!controller.signal.aborted) setChainLoading(false);
        });

      const selectedMetadata=embeddedPreview?.mint===contract && (hasXArchiveOptIn(contract)||hasTgGraphReceipt(contract));
      const [xResult, tgResult, marketResult, channelResult] = await Promise.allSettled([
        selectedMetadata ? Promise.resolve(null) : fetchJson<TwitterStats>(`/api/trade/dev-twitter?${xParams}&force=1`, controller.signal, { method: "POST" }),
        fetchJson<SocialTimeline>(
          `/api/trade/social-token?mint=${encodeURIComponent(contract)}&${tgParams.toString()}`,
          controller.signal,
        ),
        fetchJson<Market>(`/api/token-ohlcv?mint=${encodeURIComponent(contract)}`, controller.signal),
        fetchJson<{ items: Channel[] }>("/api/trade/social-channels?limit=100", controller.signal),
      ]);
      if (controller.signal.aborted) return;

      const nextX = xResult.status === "fulfilled" ? xResult.value : null;
      const storedTelegram = classifyTelegramTimeline(tgResult.status === "fulfilled" ? tgResult.value : null);
      const nextTg = storedTelegram.status === "stored_records" ? storedTelegram.timeline as SocialTimeline : null;
      const nextMarket = marketResult.status === "fulfilled" ? marketResult.value : null;
      const nextChannels = channelResult.status === "fulfilled" && Array.isArray(channelResult.value.items)
        ? channelResult.value.items
        : channels;
      setX(nextX);
      setTg(nextTg);
      setMarket(nextMarket);
      if (channelResult.status === "fulfilled") setChannels(nextChannels);

      const sourceWarnings = [
        !nextX ? (selectedMetadata ? "X: live-сбор не запускался для проверки сохранённых метаданных." : "X: недоступен") : null,
        telegramArchiveWarning(storedTelegram),
        !nextMarket ? "Market: недоступен" : null,
        channelResult.status !== "fulfilled" ? "TG reputation: недоступна" : null,
      ].filter((value): value is string => value != null);
      setWarnings((value) => sourceWarnings.reduce(upsertWarning, value));

      if (!nextX && !nextTg && !embeddedPreview) {
        setError("Нет данных X и Telegram");
        setLoading(false);
        if (abortRef.current === controller) abortRef.current = null;
        return;
      }

      const nextChain = await chainPromise;
      if (controller.signal.aborted) return;
      const deterministic = deriveSocialMetrics(nextX, nextTg, nextMarket, nextChain, null, nextChannels, options);
      const baseSnapshot = buildAnalysisSnapshot({
        mint: contract,
        symbol: nextX?.symbol || options.symbol || null,
        tokenName: nextMarket?.pair?.name || null,
        derived: deterministic,
        x: nextX,
        tg: nextTg,
        market: nextMarket,
        chain: nextChain,
      });
      const partialSnapshot = embeddedPreview ? buildPartialChainAiSnapshot(embeddedPreview, contract, baseSnapshot.evidence) : null;
      if (embeddedPreview && !partialSnapshot) {
        setSnapshot(null);
        setError("Нет проверенной выборки Helius для частичного AI-анализа. Полный отчёт не запрашивался.");
        setLoading(false);
        if (abortRef.current === controller) abortRef.current = null;
        return;
      }
      const nextSnapshot = partialSnapshot ?? baseSnapshot;
      if (embeddedPreview) {
        setWarnings(value => upsertWarning(value, partialSnapshot
          ? `ИИ: ограниченная выборка Helius; полный PnL, держатели, bundles и весь рынок не проверены. ${partialSnapshot.evidence.length > 0
            ? `Передано публичных сообщений: ${partialSnapshot.evidence.length}; покрытие и недостающие связи неизвестны.`
            : "Публичные сообщения X/TG не попали в запрос; покрытие неизвестно."}`
          : "AI: Helius preview has no usable verified sample; no chain inference requested."));
      }
      setSnapshot(nextSnapshot);

      // Capture is server-computed from canonical X/Telegram responses; the browser never submits scores.
      if (nextX && nextTg) {
        void fetch("/api/trade/fomo-snapshot", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mint: contract }),
        })
          .then(async (response) => {
            const payload = await response.json().catch(() => ({})) as { error?: unknown; status?: unknown };
            if (!response.ok) {
              throw new Error(typeof payload.error === "string" ? payload.error : "capture_unavailable");
            }
            return payload;
          })
          .catch((captureError: unknown) => {
            if (abortRef.current !== controller) return;
            const message = captureError instanceof Error ? captureError.message : "capture_unavailable";
            setWarnings((value) => upsertWarning(value, "FOMO capture: " + message));
          });
      }

      if (nextSnapshot.evidence.length || partialSnapshot !== null) {
        try {
          const qwen = await fetchJson<AiEnvelope>("/api/trade/social-ai", controller.signal, {
            method: "POST",
            headers: { "content-type": "application/json", "x-analysis-request-id": analysisRequestId },
            body: JSON.stringify({
              mint: contract,
              symbol: nextX?.symbol || options.symbol,
              tokenName: nextMarket?.pair?.name,
              // Only the snapshot is used; avoid sending a redundant unbounded timeline.
              ...(partialSnapshot ? {telegramPublicReceipt:takeTgGraphReceipt(contract)??undefined,...(takeXArchiveOptIn(contract)?{includeXArchiveMetadata:true}:{})} : {}),
              timeline: [],
              snapshot: nextSnapshot,
            }),
          });
          if (!controller.signal.aborted) setAi(qwen);
        } catch (aiError: unknown) {
          if (!controller.signal.aborted) {
            const message = aiError instanceof Error ? aiError.message : "AI недоступен";
            setWarnings((value) => upsertWarning(value, `Qwen: ${message}`));
            setAi({ agent: "qwen", available: false, error: message });
          }
        }
      }

      if (!controller.signal.aborted) setLoading(false);
      if (abortRef.current === controller) abortRef.current = null;
    },
    [channels, options, requestOnly, embeddedMint, embeddedChain, embeddedPreview, embeddedChainLoading],
  );

  useEffect(() => {
    // URL mint pre-fills only; AI starts exclusively via submit.
    return () => abortRef.current?.abort();
  }, []);

  const derived = useMemo(
    () => deriveSocialMetrics(x, tg, market, chain, ai, channels, options),
    [x, tg, market, chain, ai, channels, options],
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(embeddedMint ?? query);
  };

  const crossSource = view === "all" || view === "ai";
  const shownGroups = derived.groups.filter(group => crossSource ||
    (view === "telegram" && group.title === "Telegram") ||
    (view === "twitter" && group.title === "X / Twitter") ||
    (view === "blockchain" && ["Cross-platform / Timing", "Price event evidence"].includes(group.title)));
  const sourceTitle = view === "telegram" ? "Telegram · Каналы / Calls" :
    view === "twitter" ? "X / Twitter · Posts / KOLs" :
    view === "blockchain" ? "Blockchain · cross-source evidence" : null;

  return (
    <div className="space-y-5" data-tag="trade.social_intelligence.v7">
      {!embeddedMint && <a className="text-sm text-content-muted underline" href={unifiedAnalysisTarget(mint, "ai", params.toString())}>← Единая вкладка анализа</a>}
      <header className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <Network className="h-5 w-5 text-primary" />
            <h1 className="text-lg font-semibold text-content">{sourceTitle ?? (requestOnly ? "Анализ токена · Twitter + Telegram + блокчейн" : "Social Intelligence · X + Telegram + Graph + Qwen")}</h1>
          </div>
          <p className="mt-1 text-xs text-content-muted">{requestOnly || embeddedMint ? "Анализ запускается только по кнопке и использует данные трёх источников." : "Все deterministic-параметры, entity graph, cross-platform evidence и AI-гипотезы в одном snapshot."}</p>
        </div>
        {mint && <div className="font-mono text-[10px] text-content-faint">{mint.slice(0, 8)}…{mint.slice(-7)}</div>}
      </header>

      <form onSubmit={submit} className="surface-panel rounded-2xl border border-bg-border p-4">
        <div className={embeddedMint ? (requestOnly ? "flex justify-end" : "grid gap-3 lg:grid-cols-3") : requestOnly ? "grid gap-3 lg:grid-cols-[1fr_auto]" : "grid gap-3 lg:grid-cols-[1.5fr_.55fr_.55fr_.45fr]"}>
          {!embeddedMint && <Field label="Solana mint / CA">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-content-faint" />
              <input value={query} onChange={(event) => setQuery(event.target.value)} className={`${siteDesign.controls.inputClassName} pl-9 font-mono`} placeholder="Вставь contract" />
            </div>
          </Field>}
          {!requestOnly && <><Field label="Ticker"><input value={options.symbol} onChange={(event) => setOptions((value) => ({ ...value, symbol: event.target.value }))} className={siteDesign.controls.inputClassName} placeholder="BONK" /></Field>
          <Field label="Период"><select value={options.lookback} onChange={(event) => setOptions((value) => ({ ...value, lookback: event.target.value as Lookback }))} className={siteDesign.controls.inputClassName}>{[["1", "1 час"], ["6", "6 часов"], ["24", "24 часа"], ["72", "3 дня"], ["168", "7 дней"], ["720", "30 дней"], ["all", "Всё"]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field></>}
          <div className="flex items-end"><button disabled={loading || embeddedChainLoading} className={`${siteDesign.controls.primaryActionClassName} w-full`}>{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Radar className="h-4 w-4" />} Анализ</button></div>
        </div>
        {!requestOnly && <details className="mt-3">
          <summary className="cursor-pointer text-[11px] font-semibold text-content-muted">Фильтры источников</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
            <Field label="X posts"><input type="number" min={10} max={100} value={options.xLimit} onChange={(event) => setOptions((value) => ({ ...value, xLimit: Math.max(10, Math.min(100, numberOr(event.target.value))) }))} className={siteDesign.controls.inputClassName} /></Field>
            <Field label="TG signals"><input type="number" min={20} max={500} value={options.tgLimit} onChange={(event) => setOptions((value) => ({ ...value, tgLimit: Math.max(20, Math.min(500, numberOr(event.target.value))) }))} className={siteDesign.controls.inputClassName} /></Field>
            <Field label="Min TG score"><input type="number" min={0} max={100} value={options.tgMinChannelScore} onChange={(event) => setOptions((value) => ({ ...value, tgMinChannelScore: clamp(numberOr(event.target.value)) }))} className={siteDesign.controls.inputClassName} /></Field>
            <Check label="Verified X only" value={options.xVerifiedOnly} set={(checked) => setOptions((value) => ({ ...value, xVerifiedOnly: checked }))} />
            <Check label="Exclude suspicious X" value={options.xExcludeSuspicious} set={(checked) => setOptions((value) => ({ ...value, xExcludeSuspicious: checked }))} />
            <Check label="Explicit TG calls" value={options.tgExplicitCallsOnly} set={(checked) => setOptions((value) => ({ ...value, tgExplicitCallsOnly: checked }))} />
          </div>
        </details>}
      </form>

      {error && <Notice tone="danger" text={error} />}
      {warnings.length > 0 && <Notice tone="warning" text={warnings.join(" · ")} />}

      {requestOnly && <TokenRequestPanel ai={ai} loading={loading} error={error} view={view} />}
      {!requestOnly && (x || tg) && <>
        {crossSource && <><MainFindings derived={derived} x={x} tg={tg} chain={chain} market={market} snapshot={snapshot} />
        <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 xl:grid-cols-11">
          <Kpi label="Social score" value={score(derived.socialScore)} icon={<Gauge />} />
          <Kpi label="X score" value={x ? score(derived.xScore) : "—"} icon={<Twitter />} />
          <Kpi label="TG score" value={tg ? score(derived.tgScore) : "—"} icon={<Send />} />
          <Kpi label="Organic" value={score(derived.organic)} icon={<Sparkles />} />
          <Kpi label="FOMO pressure" value={score(derived.fomoPressure)} icon={<Zap />} />
          <Kpi label="FOMO quality" value={score(derived.fomoQuality)} icon={<Sparkles />} />
          <Kpi label="Manipulation" value={score(derived.manipulation)} icon={<ShieldAlert />} />
          <Kpi label="Social risk" value={score(derived.socialRisk)} icon={<ShieldAlert />} />
          <Kpi label="Early" value={score(derived.early)} icon={<Zap />} />
          <Kpi label="Alpha" value={score(derived.alpha)} icon={<Radar />} />
          <Kpi label="AI confidence" value={ai?.result?.overallConfidence != null ? pct(ai.result.overallConfidence * 100) : "—"} icon={<BrainCircuit />} />
        </section>
        {snapshot && <GraphStats snapshot={snapshot} />}</>}
        {(crossSource || view === "blockchain") && <PricePanel price={derived.price} loading={chainLoading} />}
        <section className="surface-panel rounded-2xl border border-bg-border p-4">
          <div className="mb-3 flex items-center justify-between">
            <div><h2 className="text-sm font-semibold text-content">Все параметры</h2><p className="text-[10px] text-content-faint">Snapshot передаёт агенту все отображаемые поля; отсутствующие данные остаются «—».</p></div>
            <button type="button" onClick={() => void run(mint)} disabled={loading || embeddedChainLoading || !mint} className={siteDesign.controls.actionButtonClassName}><RefreshCw className="h-4 w-4" />Обновить</button>
          </div>
          <div className="grid gap-4 xl:grid-cols-2">{shownGroups.map((group) => <MetricTable key={group.title} title={group.title} rows={group.rows} />)}</div>
        </section>

        {view !== "blockchain" && <TimelinePanel x={view === "telegram" ? null : x} tg={view === "twitter" ? null : tg} impulseAt={crossSource ? derived.price.impulseTime : null} impulseChange={derived.price.impulseChange} />}
      </>}
      {!requestOnly && crossSource && !x && !tg && snapshot?.version === "partial-chain-ai-v1" && <GraphStats snapshot={snapshot} />}
      {!requestOnly && crossSource && (snapshot || ai) && <>
        {!x && !tg && snapshot?.version === "partial-chain-ai-v1" && <Notice tone="warning" text="AI использует только ограниченную подтверждённую выборку блокчейна; X и Telegram недоступны, глобальные метрики неизвестны." />}
        <AiPanel ai={ai} snapshot={snapshot} />
      </>}
    </div>
  );
}

type TokenRequestEnvelope = AiEnvelope & {tokenAnalysis?:{
  asOf:string;cached:boolean;facts:Record<string,string|number|null>;
  sourceStatus:Record<string,{queried:boolean;truncated:boolean}>;
}};
function TokenRequestPanel({ai,loading,error,view}:{ai:TokenRequestEnvelope|null;loading:boolean;error:string|null;view:SocialAnalysisView}){
 const report=ai?.tokenAnalysis;
 return <section className="surface-panel rounded-2xl border border-bg-border p-4" data-testid="token-request-report">
  <h2 className="text-sm font-semibold text-content">Ответ ИИ</h2>
  <p className="mt-3 whitespace-pre-line text-sm leading-6 text-content-soft">{loading?"Читаем Twitter, Telegram и блокчейн. Готовим ответ…":error?"Ответ не получен. Повторный запрос запускается только по кнопке.":ai?.result?.summary||"Нажмите «Анализ» для выбранного токена."}</p>
  {report&&<>
   <div className="mt-4 grid gap-3 sm:grid-cols-3">{[
    ["x","Twitter","x.sampledMessages","Сообщений в выборке"],
    ["tg","Telegram","tg.sampledMessages","Сообщений после фильтра"],
    ["blockchain","Блокчейн","chain.sampledStoredTradeRows","Сохранённых записей сделок"],
   ].filter(([source])=>view==="telegram"?source==="tg":view==="twitter"?source==="x":view==="blockchain"?source==="blockchain":true).map(([source,label,key,caption])=><div key={source} className="rounded-xl border border-bg-border p-3">
    <h3 className="text-xs font-semibold text-content">{label}</h3>
    <div className="mt-2 text-lg text-content">{report.sourceStatus[source]?.queried?report.facts[key]??"—":"—"}</div>
    <p className="text-xs text-content-muted">{caption}{report.sourceStatus[source]?.truncated?" · выборка ограничена":""}</p>
   </div>)}</div>
   <p className="mt-3 text-xs text-content-faint">Снимок источников: {report.asOf}. {report.cached?"Сохранённый ответ — нового обращения к ИИ не было.":"Ответ получен по вашему запросу."} Фоновый анализ выключен.</p>
  </>}
 </section>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block"><span className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wider text-content-faint">{label}</span>{children}</label>;
}
function Check({ label, value, set }: { label: string; value: boolean; set: (value: boolean) => void }) {
  return <label className="flex min-h-10 items-center gap-2 rounded-xl border border-bg-border bg-bg-card px-3 text-xs text-content-muted"><input type="checkbox" checked={value} onChange={(event) => set(event.target.checked)} />{label}</label>;
}
function Notice({ tone, text }: { tone: "danger" | "warning"; text: string }) {
  return <div className={`flex gap-2 rounded-xl border p-3 text-xs ${tone === "danger" ? "border-danger/30 bg-danger/10 text-danger" : "border-warning/30 bg-warning/10 text-content-muted"}`}><AlertTriangle className="h-4 w-4 shrink-0" />{text}</div>;
}
function Kpi({ label, value, icon }: { label: string; value: string; icon: ReactNode }) {
  return <div className="surface-panel rounded-xl border border-bg-border p-3"><div className="flex items-center justify-between text-content-faint"><span className="text-[9px] uppercase tracking-wider">{label}</span><span className="[&>svg]:h-3.5 [&>svg]:w-3.5">{icon}</span></div><div className="mt-2 font-mono text-lg font-bold text-content">{value}</div></div>;
}
function MainFindings({
  derived,
  x,
  tg,
  chain,
  market,
  snapshot,
}: {
  derived: ReturnType<typeof deriveSocialMetrics>;
  x: TwitterStats | null;
  tg: SocialTimeline | null;
  chain: ChainAnalysis | null;
  market: Market | null;
  snapshot: AnalysisSnapshot | null;
}) {
  const xPosts = snapshot?.rawSummary.xPosts ?? x?.topTweets?.length ?? 0;
  const xRiskPosts = snapshot?.rawSummary.xRiskUniversePosts ?? x?.riskUniverse?.totalTweets ?? x?.totalTweets ?? 0;
  const tgMessages = snapshot?.rawSummary.telegramMessages ?? tg?.timeline?.length ?? 0;
  const tgMatched = snapshot?.rawSummary.telegramMatchedBeforeLimit ?? tg?.mentions ?? 0;
  const trades = snapshot?.rawSummary.trades ?? chain?.trades?.length ?? chain?.summary?.totalTrades ?? 0;
  const wallets = snapshot?.rawSummary.wallets ?? chain?.wallets?.length ?? chain?.summary?.uniqueWallets ?? 0;
  const bundles = snapshot?.rawSummary.bundles ?? chain?.bundles?.length ?? 0;
  const chainWallets = chain?.wallets || [];
  const washWallets = chainWallets.filter((wallet) => wallet.isWashTrader === true).length;
  const verifiedFreshWallets = chainWallets.filter((wallet) => wallet.freshnessVerified && wallet.isFresh === true).length;
  const verifiedSmartWallets = chainWallets.filter((wallet) => wallet.smartClassificationAvailable && wallet.isSmart === true).length;
  const pricePeriod = market?.pair?.changeH1 != null
    ? "1h"
    : market?.pair?.change24h != null
      ? "24h"
      : null;
  const priceChange = pricePeriod === "1h"
    ? market?.pair?.changeH1
    : pricePeriod === "24h"
      ? market?.pair?.change24h
      : null;
  const strongest = [
    { label: "X", score: derived.xScore },
    { label: "Telegram", score: derived.tgScore },
    { label: "Alpha composite", score: derived.alpha },
  ].sort((left, right) => right.score - left.score)[0]?.label || "—";
  const organicText = derived.organic >= 70
    ? "выглядит органично"
    : derived.manipulation >= 55
      ? "похоже на разгон"
      : "сигнал смешанный";
  const onChainBase = washWallets > 0
    ? `обнаружены wash-признаки у ${washWallets} кошельков`
    : bundles > 0
      ? `есть ${bundles} синхронных buy-кластеров — стоит перепроверить`
      : verifiedSmartWallets > 0
        ? `есть ${verifiedSmartWallets} верифицированных smart-wallet сигналов`
        : trades > 0
          ? "явных on-chain аномалий в доступной выборке не видно"
          : "on-chain данных пока мало";
  const onChainVerdict = chain
    ? `${onChainBase}${chain.truncated || chain.summary?.historyTruncated ? "; история обрезана" : ""}`
    : "trade history ещё не загрузилась";
  return (
    <section className="surface-panel rounded-2xl border border-bg-border p-4">
      <div className="mb-3 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold text-content">Главные выводы</h2>
          </div>
          <p className="mt-1 text-[10px] text-content-faint">Короткая сводка перед таблицей: что видно по соцсетям и блокчейну.</p>
        </div>
        <div className="text-[10px] font-semibold uppercase tracking-wider text-content-faint">Сильнее всего: {strongest}</div>
      </div>
      <div className="grid gap-3 lg:grid-cols-3">
        <FindingCard
          icon={<Twitter />}
          title="Twitter / X"
          verdict={x ? `${organicText}; X score ${score(derived.xScore)}` : "данные X не пришли"}
          facts={!x ? ["Источник X недоступен"] : [
            `${xPosts} постов в отображаемой выборке`,
            `${xRiskPosts || xPosts} постов в risk-universe`,
            `бот-риск ${score(x?.riskUniverse?.botRiskScore ?? x?.botRiskScore ?? 0)}`,
          ]}
        />
        <FindingCard
          icon={<Send />}
          title="Telegram"
          verdict={tg ? `TG score ${score(derived.tgScore)}; ${tgMessages ? "есть сигналы" : "сигналов мало"}` : "Telegram сейчас недоступен"}
          facts={!tg ? ["Источник Telegram недоступен"] : [
            `${tgMessages} сообщений в timeline`,
            `${tgMatched} совпадений до лимита`,
            `первый сигнал: ${tg?.origin?.source_handle || tg?.origin?.source_name || "—"}`,
          ]}
        />
        <FindingCard
          icon={<Network />}
          title="Blockchain"
          verdict={onChainVerdict}
          facts={!chain ? ["История сделок не получена; число операций и кошельков неизвестно"] : [
            `${trades} трейдов · ${wallets} кошельков`,
            `${washWallets} wash · ${verifiedSmartWallets} smart · ${verifiedFreshWallets} fresh`,
            `${bundles} синхронных buy-кластеров`,
            `цена${pricePeriod ? ` ${pricePeriod}` : ""}: ${signedPct(priceChange)}`,
          ]}
        />
      </div>
    </section>
  );
}
function FindingCard({ icon, title, verdict, facts }: { icon: ReactNode; title: string; verdict: string; facts: string[] }) {
  return <div className="rounded-xl border border-bg-border bg-bg-card p-3"><div className="flex items-center gap-2 text-content"><span className="text-primary [&>svg]:h-4 [&>svg]:w-4">{icon}</span><h3 className="text-xs font-semibold">{title}</h3></div><p className="mt-2 min-h-10 text-sm leading-5 text-content-soft">{verdict}</p><div className="mt-3 space-y-1.5">{facts.map((fact) => <div key={fact} className="flex items-start gap-2 text-[10px] leading-4 text-content-muted"><span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-primary" />{fact}</div>)}</div></div>;
}
function GraphStats({ snapshot }: { snapshot: AnalysisSnapshot }) {
  const graph = snapshot.graph.stats;
  if (snapshot.version === "partial-chain-ai-v1") return <section className="surface-panel rounded-2xl border border-bg-border p-4" data-testid="bounded-entity-graph">
    <h2 className="text-sm font-semibold text-content">Entity Graph · ограниченная выборка</h2>
    <p className="mt-1 text-[10px] text-content-faint">В графе только адрес токена; ноль установленных связей в выборке не означает отсутствие связей в полной истории.</p>
    <div className="mt-3 grid gap-3 sm:grid-cols-2"><Kpi label="Наблюдаемые узлы" value={String(graph.nodes)} icon={<Network />} /><Kpi label="Установленные связи" value={String(graph.edges)} icon={<Network />} /><Kpi label="X / Telegram" value="Не установлено" icon={<Twitter />} /><Kpi label="Кошельки / бандлы" value="Не установлено" icon={<ShieldAlert />} /></div>
  </section>;
  return <section className="surface-panel rounded-2xl border border-bg-border p-4"><div className="mb-3 flex items-center gap-2"><Network className="h-4 w-4 text-primary" /><div><h2 className="text-sm font-semibold text-content">{snapshot.version === "partial-chain-ai-v1" ? "Entity Graph · ограниченная выборка" : "Entity Graph · наблюдаемые связи"}</h2><p className="text-[10px] text-content-faint">Deterministic candidate links; AI может подтверждать, опровергать и открывать новые гипотезы.</p></div></div><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-8"><Kpi label="Features" value={`${snapshot.featureCount - snapshot.missingFeatureCount}/${snapshot.featureCount}`} icon={<Gauge />} /><Kpi label="Nodes" value={String(graph.nodes)} icon={<Network />} /><Kpi label="Edges" value={String(graph.edges)} icon={<Network />} /><Kpi label="X accounts" value={String(graph.xAccounts)} icon={<Twitter />} /><Kpi label="TG channels" value={String(graph.tgChannels)} icon={<Send />} /><Kpi label="Links" value={String(graph.sharedLinks)} icon={<Network />} /><Kpi label="Copy edges" value={String(graph.copyEdges)} icon={<ShieldAlert />} /><Kpi label="Amplify edges" value={String(graph.amplificationEdges)} icon={<Zap />} /></div></section>;
}
function MetricTable({ title, rows }: { title: string; rows: Metric[] }) {
  return <div className="overflow-hidden rounded-xl border border-bg-border"><div className="border-b border-bg-border bg-bg-elevated/60 px-3 py-2 text-xs font-semibold text-content">{title}</div><div className="divide-y divide-bg-border">{rows.map((row) => <div key={row.label} className="grid grid-cols-[minmax(0,1fr)_minmax(90px,.8fr)] gap-3 px-3 py-2 text-[11px]"><div><div className="text-content-muted">{row.label}</div>{row.note && <div className="mt-0.5 text-[9px] text-content-faint">{row.note}</div>}</div><div className="break-words text-right font-mono font-semibold text-content">{row.value}</div></div>)}</div></div>;
}
function PricePanel({ price, loading }: { price: PriceSocial; loading: boolean }) {
  return <section className="surface-panel rounded-2xl border border-bg-border p-4"><div className="mb-3 flex items-center gap-2"><TrendingUp className="h-4 w-4 text-primary" /><div><h2 className="text-sm font-semibold text-content">Price ↔ Social lead/lag</h2><p className="text-[10px] text-content-faint">{loading ? "Trade history загружается параллельно — social уже доступен." : `Ближайший price impulse ≥ ${IMPULSE_THRESHOLD_PCT}% за 5 минут.`}</p></div></div><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-8"><Kpi label="Direction" value={price.leadDirection} icon={<Zap />} /><Kpi label="Lead / lag" value={price.leadLagMinutes == null ? "—" : `${Math.abs(price.leadLagMinutes).toFixed(1)}m`} icon={<Gauge />} /><Kpi label="Confidence" value={score(price.leadLagConfidence)} icon={<Radar />} /><Kpi label="+5m" value={signedPct(price.reaction5)} icon={<TrendingUp />} /><Kpi label="+15m" value={signedPct(price.reaction15)} icon={<TrendingUp />} /><Kpi label="+1h" value={signedPct(price.reaction60)} icon={<TrendingUp />} /><Kpi label="Max up 1h" value={signedPct(price.maxUpside)} icon={<TrendingUp />} /><Kpi label="Max DD 1h" value={signedPct(price.maxDrawdown)} icon={<ShieldAlert />} /></div></section>;
}
function AiPanel({ ai, snapshot }: { ai: AiEnvelope | null; snapshot: AnalysisSnapshot | null }) {
  const result = ai?.result;
  if (snapshot?.version === "partial-chain-ai-v1") {
    const report = ai as (AiEnvelope & {reportKind?: string; result?: {partialChainEvidence?: {version?: string; coverage?: string; highlights?: unknown[]}}}) | null;
    const partial = report?.result?.partialChainEvidence;
    const local=(ai as unknown as {localSourceObservations?: {telegram?:{links?:{url:string}[]}|null;xArchive?:{links?:{url:string;kind?:string}[]}|null;linkedInView?:{x:number;telegram:number}}}|null)?.localSourceObservations;
    const tgLinks=(local?.telegram?.links||[]).filter(q=>typeof q.url==="string"&&/^https:\/\/t\.me\/[a-z][a-z0-9_]{3,31}\/[1-9]\d{0,15}$/.test(q.url)).slice(0,3);
    const xLinks=(local?.xArchive?.links||[]).filter(q=>typeof q.url==="string"&&/^https:\/\/x\.com\/i\/web\/status\/[1-9]\d{0,23}$/.test(q.url)).slice(0,3);
    const verifiedReport = report?.reportKind === "partial_chain_evidence" && partial?.version === "bounded-chain-highlights-v1" && partial.coverage === "partial" && Array.isArray(partial.highlights) && partial.highlights.length >= 1 && partial.highlights.length <= 3;
    return <section className="surface-panel rounded-2xl border border-bg-border p-4" data-testid="partial-chain-ai-report">
      <h2 className="text-sm font-semibold text-content">Qwen AI · Ограниченный блокчейн-анализ</h2>
      <p className="mt-1 text-[10px] text-content-faint">Только наблюдаемые факты выборки Helius. Полная история, социальные связи, держатели, цена и владельцы не установлены.</p>
      {local && <div className="mt-2 space-y-1 text-xs text-content-muted" aria-label="Источники ограниченного отчёта"><p>Учтены лишь подтверждённые метаданные включённых источников. Это не анализ тональности или охвата всей сети.</p>{((local.linkedInView?.x||0)+(local.linkedInView?.telegram||0)>0)&&<p>Публичные записи в исходной выборке сохранены. В режиме одной страницы Helius их тексты не передаются модели; полный отчёт по социальным данным является отдельным режимом.</p>}{tgLinks.map(x=><a key={x.url} href={x.url} target="_blank" rel="noopener noreferrer" className="mr-3 underline">Telegram: точное упоминание</a>)}{xLinks.map(x=><a key={x.url} href={x.url} target="_blank" rel="noopener noreferrer" className="mr-3 underline">X: {x.kind==="archive_literal"?"буквальное совпадение в архиве":x.kind==="context_only"?"контекстная связь":"связь не подтверждена"}</a>)}</div>}
      {!ai ? <p className="mt-2 text-xs text-content-faint">Ожидание результата.</p> : !ai.available || !result?.summary || !verifiedReport ? <p className="mt-2 text-xs text-warning">Qwen недоступен: {ai.error || "Нет проверенного отчёта"}</p> : <p className="mt-3 whitespace-pre-line text-sm leading-6 text-content-soft">{result.summary}</p>}
    </section>;
  }
  const advanced = result as (typeof result & {
    discoveredRelationships?: Array<{ source?: string; target?: string; type?: string; confidence?: number; status?: string; rationale?: string }>;
    anomalies?: Array<{ type?: string; severity?: string; confidence?: number; explanation?: string }>;
    contradictions?: Array<{ statement?: string; confidence?: number }>;
    whatWouldChangeConclusion?: string[];
    finalIntelligence?: { marketState?: string; socialState?: string; manipulationAssessment?: string; bullCase?: string; bearCase?: string; unknowns?: string[]; confidence?: number };
  }) | undefined;
  return <section className="surface-panel rounded-2xl border border-bg-border p-4"><div className="mb-3 flex items-center gap-2"><BrainCircuit className="h-4 w-4 text-primary" /><div><h2 className="text-sm font-semibold text-content">Qwen AI · Full Intelligence Analyst</h2><p className="text-[10px] text-content-faint">{snapshot ? `${snapshot.featureCount} features · ${snapshot.graph.stats.nodes} nodes · ${snapshot.graph.stats.edges} deterministic edges` : "Ожидается unified snapshot"}</p></div></div>{!ai ? <div className="text-xs text-content-faint">AI запускается после сборки unified snapshot.</div> : !result ? <div className="text-xs text-warning">Qwen недоступен: {ai.error || "нет результата"}</div> : <div className="space-y-4"><div className="grid gap-4 lg:grid-cols-[1.1fr_.9fr]"><div><p className="text-sm leading-6 text-content-soft">{result.summary || "—"}</p><div className="mt-3 rounded-xl border border-bg-border bg-bg-card p-3"><div className="text-[10px] uppercase tracking-wider text-content-faint">Campaign narrative</div><div className="mt-1 text-xs leading-5 text-content-muted">{result.campaignHypothesis?.narrative || "—"}</div></div></div><div className="space-y-2">{(result.reasoningSummary || []).map((value, index) => <div key={`${index}-${value.slice(0, 24)}`} className="rounded-lg border border-bg-border bg-bg-elevated/50 px-3 py-2 text-xs text-content-muted">{value}</div>)}</div></div>{advanced?.finalIntelligence && <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3"><Insight label="Market state" text={advanced.finalIntelligence.marketState} /><Insight label="Social state" text={advanced.finalIntelligence.socialState} /><Insight label="Manipulation" text={advanced.finalIntelligence.manipulationAssessment} /><Insight label="Bull case" text={advanced.finalIntelligence.bullCase} /><Insight label="Bear case" text={advanced.finalIntelligence.bearCase} /><Insight label="Unknowns" text={(advanced.finalIntelligence.unknowns || []).join(" · ")} /></div>}{Boolean(advanced?.discoveredRelationships?.length) && <AdvancedList title="New graph relationships" rows={(advanced?.discoveredRelationships || []).slice(0, 20).map((item) => `${item.type || "link"}: ${item.source || "?"} → ${item.target || "?"} · ${item.status || "hypothesis"} · ${item.confidence == null ? "—" : pct(item.confidence * 100)} · ${item.rationale || ""}`)} />}{Boolean(advanced?.anomalies?.length) && <AdvancedList title="Anomalies" rows={(advanced?.anomalies || []).slice(0, 20).map((item) => `${item.severity || "info"} · ${item.type || "anomaly"} · ${item.explanation || ""}`)} />}{Boolean(advanced?.contradictions?.length) && <AdvancedList title="Contradictions" rows={(advanced?.contradictions || []).slice(0, 15).map((item) => item.statement || "—")} />}{Boolean(advanced?.whatWouldChangeConclusion?.length) && <AdvancedList title="What would change the conclusion" rows={(advanced?.whatWouldChangeConclusion || []).slice(0, 15)} />}</div>}</section>;
}
function Insight({ label, text }: { label: string; text?: string }) {
  return <div className="rounded-xl border border-bg-border bg-bg-card p-3"><div className="text-[9px] uppercase tracking-wider text-content-faint">{label}</div><div className="mt-1 text-xs leading-5 text-content-muted">{text || "—"}</div></div>;
}
function AdvancedList({ title, rows }: { title: string; rows: string[] }) {
  return <div className="rounded-xl border border-bg-border bg-bg-card p-3"><div className="text-[10px] font-semibold uppercase tracking-wider text-content-faint">{title}</div><div className="mt-2 space-y-1.5">{rows.map((row, index) => <div key={`${title}-${index}-${row.slice(0, 24)}`} className="text-xs leading-5 text-content-muted">• {row}</div>)}</div></div>;
}
function TimelinePanel({ x, tg, impulseAt, impulseChange }: { x: TwitterStats | null; tg: SocialTimeline | null; impulseAt: number | null; impulseChange: number | null }) {
  const items = useMemo(() => {
    const next: TimelineItem[] = [...(tg?.timeline || [])].filter((item) => toTimestamp(item.occurred_at) != null);
    for (const tweet of x?.topTweets || []) {
      const time = toTimestamp(tweet.timestamp);
      if (time == null) continue;
      next.push({ platform: "x", source_handle: tweet.author, source_name: null, source_url: null, text: tweet.text, occurred_at: new Date(time).toISOString(), metrics: { likes: tweet.likes, retweets: tweet.retweets, views: tweet.views } });
    }
    if (impulseAt != null) next.push({ platform: "price", source_handle: "on-chain", source_name: "price impulse", source_url: null, text: `Nearest 5m impulse: ${signedPct(impulseChange)}`, occurred_at: new Date(impulseAt).toISOString(), metrics: null });
    return next.sort((a, b) => numberOr(toTimestamp(a.occurred_at)) - numberOr(toTimestamp(b.occurred_at))).slice(-100);
  }, [x, tg, impulseAt, impulseChange]);

  return <section className="surface-panel rounded-2xl border border-bg-border p-4"><h2 className="text-sm font-semibold text-content">Signal timeline · TG → X → Price → Hype</h2><div className="mt-3 space-y-2">{items.length ? items.map((item) => <div key={`${item.platform}-${item.source_handle || item.source_name}-${item.occurred_at}-${item.text.slice(0, 32)}`} className="grid grid-cols-[70px_120px_1fr] gap-2 rounded-xl border border-bg-border bg-bg-card/50 p-2 text-[10px]"><div className="font-mono text-content-faint">{new Date(item.occurred_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</div><div className="font-semibold text-content">{item.platform.toUpperCase()} · {item.source_handle || item.source_name || "source"}</div><div className="line-clamp-2 text-content-muted">{item.text}</div></div>) : <div className="text-xs text-content-faint">Нет timestamped сигналов.</div>}</div></section>;
}