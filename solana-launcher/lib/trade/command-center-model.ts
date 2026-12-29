import {insights} from "./command-center-insights.ts";
import type { AnalysisData } from "../../app/trade/analysis/page";
import type { SourceSlot, SourceSnapshot, SourcePhase } from "./unified-source-coordinator";
import type { UnifiedValues } from "./unified-source-loaders";
import { classifyXArchiveRow } from "./x-archive-capsule.mjs";
import { publicPostUrl } from "./telegram-archive-read.ts";

export type SourceId = "blockchain" | "twitter" | "telegram" | "kols";
export type Metric = readonly [label: string, value: string];
export type Card = { state: string; tone: "neutral" | "ok" | "warn"; metrics: Metric[]; note: string; checkedAt: number | null; cached: boolean };
export type Evidence = { id: string; source: SourceId; at: number; label: string; href: string };
const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 8 });
const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? number.format(n) : "—";
const hasResult = (phase: SourcePhase) => phase === "ready" || phase === "partial" || phase === "empty";
const phaseTitle: Record<SourcePhase,string> = { idle:"Не запущен", loading:"Загрузка", ready:"Получено", partial:"Частично", empty:"Пустая выборка", unavailable:"Недоступно", busy:"Источник занят", cancelled:"Отменено" };
const SOL = "So11111111111111111111111111111111111111112";
const sig = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const time = (n: unknown): number | null => typeof n === "number" && Number.isSafeInteger(n) && n >= 946684800000 && n < 4102444800000 ? n : null;
const parseTime = (s: unknown) => typeof s === "string" && s.length < 60 ? time(Date.parse(s)) : null;
const tone = (phase: SourcePhase): Card["tone"] => phase === "ready" ? "ok" : (phase === "partial" || phase === "empty" || phase === "busy" || phase === "unavailable") ? "warn" : "neutral";
function state(slot: SourceSlot<unknown>) { return { state: phaseTitle[slot.phase], tone: tone(slot.phase), checkedAt: time(slot.checkedAt), cached: slot.cached }; }
export function overviewModel(mint: string, data: AnalysisData | null, snapshot: SourceSnapshot<UnifiedValues>, loading: boolean, chainFailed = false) {
  const d = data?.mint === mint ? data : null, p = d?.previewCoverage, summary = d?.summary;
  // Don't mix one mint's snapshot into another, even during a route change.
  const blank = { phase: "idle", data: null, checkedAt: null, cached: false } as const;
  const slots = snapshot.mint === mint ? snapshot.slots : null;
  const tx = slots?.twitter ?? blank, xl=slots?.twitterLive??blank, ta = slots?.telegramArchive ?? blank, tl = slots?.telegramLive ?? blank, ko = slots?.kol ?? blank;
  const x = hasResult(tx.phase) && tx.data?.mint === mint ? tx.data : null;
  const a = hasResult(ta.phase) ? ta.data : null;
  const live = hasResult(tl.phase) && tl.data?.mint === mint && tl.data.verified_session ? tl.data : null;
  const channels = new Set(live?.sources.filter(s => s.status === "checked_bounded").map(s => s.channel.toLowerCase()) ?? []);
  const checkedGlobal=live?.global_public?.status==="checked_bounded";
  const checkedLive = channels.size > 0 || checkedGlobal;
  const freshX=hasResult(xl.phase)&&xl.data?.mint===mint?xl.data:null;
  const exactFreshX=freshX?.rows.filter(v=>v.kind==="exact_mint")??[];
  const contextFreshX=freshX?.rows.filter(v=>v.kind==="ticker_context")??[];
  const k = hasResult(ko.phase) && ko.data?.mint === mint ? ko.data : null;
  const gmgn = !!(k?.available && k?.configured && !["not_configured","unavailable","cache_miss"].includes(k.gmgnStatus ?? ""));
  const gmgnCount = (rows?: unknown[]) => gmgn && rows && (rows.length || (!k?.errors?.length && !k?.stale && k?.gmgnStatus !== "partial")) ? count(rows.length) : "—";
  const local = k?.localKol?.status !== "unavailable" ? k?.localKol : null;
  const literal = x?.records.filter(v => classifyXArchiveRow(v) === "archive_literal") ?? [];
  const archiveAvailable = !!a && a.kind !== "disconnected";
  const livePosts = new Set<string>();
  const events = new Map<string,Evidence>();
  function add(event: Evidence) { if (!events.has(event.id)) events.set(event.id,event); }
  if (checkedLive && live) for (const row of live.rows) {
    const href = publicPostUrl(row.source_url);
    if (!href || !channels.has("@"+new URL(href).pathname.split("/")[1].toLowerCase())) continue;
    livePosts.add(href.toLowerCase());
    const at = parseTime(row.occurred_at);
    if (at) add({ id:"tg:"+href.toLowerCase(), source:"telegram", at, label:"Публичный пост · @"+new URL(href).pathname.split("/")[1], href });
  }
  if(checkedGlobal)for(const row of live?.global_public?.rows??[]){
    const href=publicPostUrl(row.source_url),at=parseTime(row.occurred_at);
    if(href&&at){livePosts.add(href.toLowerCase());add({id:"tg:"+href.toLowerCase(),source:"telegram",at,label:"Telegram · глобальный точный mint",href});}
  }
  for(const row of exactFreshX){const at=parseTime(row.postedAt);if(at&&row.visibility==="public_guest_verified")add({id:"x:"+row.id,source:"twitter",at,label:"X · свежий точный контракт",href:row.url});}
  for (const row of literal) {
    const at=time(row.postedAt);
    if (at && /^[1-9][0-9]{0,23}$/.test(row.id) && row.publicUrl === "https://x.com/i/web/status/"+row.id)
      add({ id:"x:"+row.id, source:"twitter", at, label:"Точный адрес в посте X", href:row.publicUrl });
  }
  for (const row of p?.confirmedSwaps ?? []) {
    const at=time(row.timestamp*1000);
    if (!at || !sig.test(row.signature) || row.baseMint !== mint || !["buy","sell"].includes(row.side) ||
        !["pump_amm_exact_event_settlement","pump_bonding_curve_settlement"].includes(row.source) ||
        !["verified_sol_swap","verified_other_quote_swap"].includes(row.status) ||
        (row.quoteMint === SOL) !== (row.status === "verified_sol_swap")) continue;
    const asset = row.quoteMint === SOL ? "SOL" : row.quoteMint.slice(0,5)+"…"+row.quoteMint.slice(-4);
    add({ id:"tx:"+row.signature, source:"blockchain", at, label:(row.side === "buy" ? "Покупка" : "Продажа")+" · котировка "+asset, href:"https://solscan.io/tx/"+row.signature });
  }
  const chainPhase: SourcePhase = loading ? "loading" : d ? "partial" : chainFailed ? "unavailable" : "idle";
  const tgPhase: SourcePhase = ta.phase === "loading" || tl.phase === "loading" ? "loading"
    : checkedLive || archiveAvailable ? ((livePosts.size || (a?.returned ?? 0)) ? "partial" : checkedLive && archiveAvailable ? "empty" : "partial")
    : tl.phase !== "idle" ? tl.phase : ta.phase;
  const cards: Record<SourceId,Card> = {
    blockchain: { state: phaseTitle[chainPhase], tone:tone(chainPhase), checkedAt:time(d?.fetchedAt), cached:p?.cacheState==="hit",
      metrics: p ? [["Транзакции",count(p.recordsRead)],["Сделки в SOL",count(p.verifiedSolSwaps)],["Иная котировка",count(p.verifiedOtherQuoteSwaps)]]
        : [["Сделки",count(summary?.totalTrades)],["Кошельки",count(summary?.uniqueWallets)],["Объём, SOL",typeof summary?.totalVolumeSol === "number" && Number.isFinite(summary.totalVolumeSol) && summary.totalVolumeSol >= 0 ? number.format(summary.totalVolumeSol):"—"]],
      note:p ? "Helius · активность по адресу, не вся история токена."+(p.hasMore ? " Есть следующая страница." : "") : d ? "Показатели полученной истории; не полный охват рынка." : "Результата по этому адресу пока нет." },
    twitter: { ...state(slots?.twitterLive&&xl.phase!=="idle"?xl:tx), cached:xl.cached||tx.cached || !!x?.cached||!!freshX?.fromCache, metrics:[["Архивные связи",count(x?.sampleCount)],[slots?.twitterLive?"Точные адреса в архиве":"Точные адреса",x ? count(literal.length) : "—"],["Авторы",count(x?.uniqueHandlesInSample)],...(slots?.twitterLive?[["Свежие точные адреса",freshX?count(exactFreshX.length):"—"] as const,["Контекст по тикеру",freshX?count(contextFreshX.length):"—"] as const]:[])],
      note:"Локальный архив X. Связь по контексту не равна упоминанию адреса."+(x?.truncated ? " Выборка обрезана." : "")+(slots?.twitterLive?" Свежая публичная проверка: "+phaseTitle[xl.phase].toLowerCase()+". Архив и поиск не суммируются.":"") },
    telegram: { state:phaseTitle[tgPhase], tone:tone(tgPhase), checkedAt:time(Math.max(tl.checkedAt ?? 0,ta.checkedAt ?? 0)), cached:tl.cached || ta.cached || !!live?.from_cache,
      metrics:[["Проверено каналов",channels.size>0 ? count(channels.size) : "—"],["Публичные посты",checkedLive ? count(livePosts.size) : "—"],["Строки архива",archiveAvailable ? count(a?.returned) : "—"]],
      note:"Публичная проверка: "+phaseTitle[tl.phase].toLowerCase()+". Архив: "+phaseTitle[ta.phase].toLowerCase()+". "+(live?.global_public?"Глобальная выборка: "+(checkedGlobal?"проверена ограниченная страница":"не подтверждена")+".":"Только настроенные каналы.") },
    kols: { ...state(ko), cached:ko.cached || !!k?.stale || k?.gmgnStatus==="cached",
      metrics:[["Сделки KOL",gmgnCount(k?.kolTrades)],["Smart Money",gmgnCount(k?.smartMoneyTrades)],["События архива",count(local?.historicalEventCount)]],
      note:"Источники: GMGN и локальный архив KOL. "+(k?.stale ? "Снимок устарел." : gmgn ? "Данные выборочные; PnL не рассчитан." : "Подтверждённой выборки GMGN нет.") }
  };
  return { cards, findings:insights(mint,data,snapshot), events:[...events.values()].sort((a,b)=>b.at-a.at || a.id.localeCompare(b.id)).slice(0,8) };
}
