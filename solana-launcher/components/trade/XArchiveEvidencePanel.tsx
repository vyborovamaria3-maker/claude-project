"use client";
import { useEffect, useRef, useState } from "react";
import { classifyXArchiveRow } from "@/lib/trade/x-archive-capsule.mjs";
import { hasXArchiveOptIn, setXArchiveOptIn } from "@/lib/trade/x-archive-opt-in.mjs";

type RecordRow = {
  id: string; publicUrl: string; handle: string | null;
  postedAt: number | null; firstSeenAt: number | null; linkedAt: number | null;
  views: number | null; likes: number | null; reposts: number | null; replies: number | null;
  matchMethod: string | null; matchLevel: string | null; confidence: number | null;
};
type Archive = {
  version: 1; mint: string; provenance: "local_x_collector_archive"; live: false;
  complete: false; riskClassificationAvailable: false; sampleCount: number;
  uniqueHandlesInSample: number; truncated: boolean; newestObservedAt: number | null;
  records: RecordRow[];
};
const prettyDate = (time: number | null) => time === null ? "—" : new Date(time).toLocaleString("ru-RU");
const prettyCount = (value: number | null) => value === null ? "—" : value.toLocaleString("ru-RU");

export default function XArchiveEvidencePanel({ mint }: { mint: string }) {
  const [data, setData] = useState<Archive | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [selected, setSelected] = useState(false);
  useEffect(() => { setSelected(hasXArchiveOptIn(mint)); }, [mint]);
  useEffect(() => {
    if (!selected) return;
    const timer = setInterval(() => { if (!hasXArchiveOptIn(mint)) setSelected(false); }, 1000);
    return () => clearInterval(timer);
  }, [mint, selected]);
  useEffect(() => () => pending.current?.abort(), []);
  async function load() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setXArchiveOptIn(mint, false); setSelected(false);
    setLoading(true); setError(null); setData(null);
    try {
      const result = await fetch("/api/trade/x-archive-evidence?mint=" + encodeURIComponent(mint), {
        credentials: "include", cache: "no-store", signal: controller.signal
      });
      const value = await result.json() as Archive;
      if (!result.ok || value.version !== 1 || value.mint !== mint ||
          value.provenance !== "local_x_collector_archive" || value.live !== false ||
          value.riskClassificationAvailable !== false || value.complete !== false ||
          !Array.isArray(value.records) || value.records.length > 20 ||
          value.sampleCount !== value.records.length ||
          value.records.some(row => !/^[0-9]{1,24}$/.test(row.id) ||
            row.publicUrl !== "https://x.com/i/web/status/" + row.id)) {
        throw new Error("archive_unavailable");
      }
      if (!controller.signal.aborted) setData(value);
    } catch {
      if (!controller.signal.aborted) setError("Локальный архив X недоступен. Это не означает отсутствия публикаций.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
      if (pending.current === controller) pending.current = null;
    }
  }
  return <section className="rounded-2xl border border-bg-border bg-bg-card/60 p-4" data-tag="trade.analysis.x-archive">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-sm font-semibold text-content">X — локальный исторический архив</h2>
      <button type="button" disabled={loading} onClick={() => void load()} className="rounded-lg border border-bg-border px-3 py-2 text-xs">
        {loading ? "Загрузка…" : "Загрузить сохранённые данные"}
      </button>
    </div>
    <p className="mt-2 text-xs text-content-muted">Запрос ищет по точному адресу в базе. Связь с публикацией может быть взята из контекста задачи и не означает, что автор написал адрес. Не live-поиск, не полный охват X. Источник не рассчитывает риск ботов.</p>
    {error && <p role="status" className="mt-3 text-xs text-content-muted">{error}</p>}
    {data && <div className="mt-3 space-y-3">
      <p className="text-xs text-content-muted">Показано: {data.sampleCount}{data.truncated ? "+" : ""}; авторов в выборке: {data.uniqueHandlesInSample}. Последнее сохранённое наблюдение: {prettyDate(data.newestObservedAt)}.</p>
      {data.records.length === 0 && <p className="text-xs text-content-muted">В доступном архиве нет связанных записей. Это не доказательство отсутствия упоминаний.</p>}
      <ul className="space-y-2">{data.records.map(item => <li key={item.id} className="rounded-lg border border-bg-border p-3 text-xs">
        <a href={item.publicUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-primary">{item.handle ? "@" + item.handle : "Публичная запись X"}</a>
        <span className="ml-2 text-content-muted">{prettyDate(item.postedAt)}</span>
        <p className="mt-1 text-content-muted">Просмотры {prettyCount(item.views)} · лайки {prettyCount(item.likes)} · репосты {prettyCount(item.reposts)} · ответы {prettyCount(item.replies)}</p>
        <p className="mt-1 text-content-muted">Сохранено: {prettyDate(item.firstSeenAt)}. {classifyXArchiveRow(item) === "archive_literal" ? "Архив зафиксировал буквальный адрес в публикации." : classifyXArchiveRow(item) === "context_only" ? "Косвенная связь по контексту задачи; буквальное упоминание не подтверждено." : "Тип связи не подтверждает буквальное упоминание."} Метод: {item.matchMethod ?? "—"} / {item.matchLevel ?? "—"}. Эвристический балл: {item.confidence ?? "—"} (не вероятность).</p>
      </li>)}</ul>
    </div>}
    {(data || error) && <label className="mt-4 flex items-start gap-2 text-xs text-content-muted">
      <input type="checkbox" checked={selected} onChange={(event) => {
        setSelected(setXArchiveOptIn(mint, event.target.checked));
      }} />
      <span>Учесть архив X в следующем AI-анализе этого токена (выбор действует 2 минуты). В модель попадут только количества и типы связей, без ссылок и текста. Это не запускает сбор X.</span>
    </label>}
  </section>;
}
