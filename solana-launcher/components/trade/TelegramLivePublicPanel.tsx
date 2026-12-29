"use client";
import {publicPostUrl} from "@/lib/trade/telegram-archive-read";
import {sourceStatusText,type SourceSlot} from "@/lib/trade/unified-source-coordinator";
import type {TgLiveReport} from "@/lib/trade/unified-source-loaders";

export default function TelegramLivePublicPanel({mint,source}:{mint:string;source:SourceSlot<TgLiveReport>}){
 const d=source.data?.mint===mint?source.data:null;
 const localChecked=!!d?.verified_session&&d.sources.some(s=>s.status==="checked_bounded");
 return <div data-tag="telegram-live-public" className="space-y-2 rounded-xl border border-bg-border p-3">
  <div className="flex items-center justify-between gap-2"><h3 className="text-xs font-semibold">Живая проверка публичных каналов</h3></div>
  <p className="text-xs text-content-muted">Настроенные публичные каналы: до 5 проверенных сообщений на канал по mint/тикеру вместе. Глобальный поиск только при подтверждённой бесплатной квоте, не более 10 результатов. Не весь Telegram; архив не меняется.</p>
  <div aria-live="polite" role="status" className="text-xs">
    {d?"Проверка: "+(d.verified_session?"сессия подтверждена":"сессия не подтверждена")+(localChecked?". Точных публичных совпадений в проверенных каналах: "+d.rows.length+". ":". Точные совпадения неизвестны (проверенных каналов нет). ")+(d.status==="checked_configured_subset"?"Настроенная выборка проверена.":"Проверка ограничена или не завершена.")+(d.from_cache||source.cached?" Свежий результат из кэша.":""):sourceStatusText(source)}
    {source.phase==="busy"&&source.retryAt&&<span> Повторить после {new Date(source.retryAt).toLocaleTimeString("ru-RU",{timeZone:"UTC"})+" UTC"}.</span>}
  </div>
  {d&&<ul className="text-xs text-content-muted">{d.sources.map(s=><li key={s.channel}>{s.channel}: {s.status==="checked_bounded"?"проверено "+s.checked+"; найдено совпадений "+s.matching:"проверка недоступна"}</li>)}</ul>}
  {d&&d.rows.length>0&&<ul className="space-y-1 text-xs">{d.rows.map(row=><li key={row.source_url}><a href={publicPostUrl(row.source_url)!} target="_blank" rel="noopener noreferrer" className="text-primary underline">Публичная публикация Telegram</a> <time dateTime={row.occurred_at}>{new Date(row.occurred_at).toLocaleString("ru-RU",{timeZone:"UTC"})+" UTC"}</time></li>)}</ul>}
  {d?.global_public&&<div className="space-y-1 text-xs">
    <strong>Глобальный публичный поиск · только mint</strong>
    <p>{d.global_public.status==="checked_bounded"?"Проверена одна ограниченная страница":d.global_public.status==="free_quota_unavailable"?"Бесплатная квота сейчас недоступна: поиск не выполнялся":d.global_public.status==="disabled"?"Не включён":d.global_public.status==="rate_limited"?"Лимит Telegram: повтор не выполнялся":"Глобальный поиск недоступен или не подтверждён"}</p>
    {d.global_public.quota&&<p>Свободных запросов: {d.global_public.quota.remaining} / {d.global_public.quota.total_daily}. Telegram Stars не использовались.</p>}
    {d.global_public.status==="checked_bounded"&&<p>Точных публичных совпадений: {d.global_public.rows.length}. Это не весь Telegram.</p>}
    <ul>{d.global_public.rows.map(r=><li key={r.source_url}><a href={r.source_url} target="_blank" rel="noopener noreferrer" className="text-primary underline">Точный mint · публичный канал</a> <time dateTime={r.occurred_at}>{new Date(r.occurred_at).toLocaleString("ru-RU",{timeZone:"UTC"})+" UTC"}</time></li>)}</ul>
  </div>}
  {d?.ticker&&<div className="space-y-1 text-xs">
    <strong>Тикер: {d.ticker.symbol?"$"+d.ticker.symbol:"не подтверждён"}</strong>{d.ticker.metadata_at_ms!==null&&<p>Метаданные точной Solana-пары · {new Date(d.ticker.metadata_at_ms).toLocaleString("ru-RU",{timeZone:"UTC"})+" UTC"}.</p>}
    <p>{d.ticker.status==="checked_bounded"?"Контекстная проверка завершена":d.ticker.status==="partial"?"Ограниченная проверка":d.ticker.status==="bridge_upgrade_required"?"Требуется обновление локального сборщика":"Тикер недоступен для проверки"}. Совпадения по cashtag могут относиться к другому токену. Они не входят в точные сигналы, граф или досье.</p>
    <ul>{d.ticker.candidates.map(r=><li key={r.source_url}><a href={r.source_url} target="_blank" rel="noopener noreferrer" className="text-primary underline">Неоднозначное совпадение по тикеру</a> <time dateTime={r.occurred_at}>{new Date(r.occurred_at).toLocaleString("ru-RU",{timeZone:"UTC"})+" UTC"}</time></li>)}</ul>
  </div>}
 </div>;
}

