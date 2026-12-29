"use client";
import {publicPostUrl} from "@/lib/trade/telegram-archive-read";
import {sourceStatusText,type SourceSlot} from "@/lib/trade/unified-source-coordinator";
import type {TgLiveReport} from "@/lib/trade/unified-source-loaders";

export default function TelegramLivePublicPanel({mint,source}:{mint:string;source:SourceSlot<TgLiveReport>}){
 const d=source.data?.mint===mint?source.data:null;
 return <div data-tag="telegram-live-public" className="space-y-2 rounded-xl border border-bg-border p-3">
  <div className="flex items-center justify-between gap-2"><h3 className="text-xs font-semibold">Живая проверка публичных каналов</h3></div>
  <p className="text-xs text-content-muted">Только ограниченная выборка настроенных публичных каналов, до 5 результатов на канал. Не весь Telegram; проверка не создаёт торговых сигналов и не меняет архив.</p>
  <div aria-live="polite" role="status" className="text-xs">
    {d?"Проверка: "+(d.verified_session?"сессия подтверждена":"сессия не подтверждена")+". Публичных совпадений: "+d.rows.length+". "+(d.status==="checked_configured_subset"?"Настроенная выборка проверена.":"Проверка ограничена или не завершена.")+(d.from_cache||source.cached?" Свежий результат из кэша.":""):sourceStatusText(source)}
    {source.phase==="busy"&&source.retryAt&&<span> Повторить после {new Date(source.retryAt).toLocaleTimeString("ru-RU",{timeZone:"UTC"})+" UTC"}.</span>}
  </div>
  {d&&<ul className="text-xs text-content-muted">{d.sources.map(s=><li key={s.channel}>{s.channel}: {s.status==="checked_bounded"?"проверено "+s.checked+"; найдено совпадений "+s.matching:"проверка недоступна"}</li>)}</ul>}
  {d&&d.rows.length>0&&<ul className="space-y-1 text-xs">{d.rows.map(row=><li key={row.source_url}><a href={publicPostUrl(row.source_url)!} target="_blank" rel="noopener noreferrer" className="text-primary underline">Публичная публикация Telegram</a> <time dateTime={row.occurred_at}>{new Date(row.occurred_at).toLocaleString("ru-RU",{timeZone:"UTC"})+" UTC"}</time></li>)}</ul>}
 </div>;
}
