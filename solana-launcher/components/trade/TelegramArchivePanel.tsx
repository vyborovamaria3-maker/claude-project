"use client";
import TelegramLivePublicPanel from "./TelegramLivePublicPanel";
import type {TelegramArchive} from "@/lib/trade/telegram-archive-read";
import type {TgLiveReport} from "@/lib/trade/unified-source-loaders";
import {sourceStatusText,type SourceSlot} from "@/lib/trade/unified-source-coordinator";

export default function TelegramArchivePanel({mint,archive,live}:{mint:string;archive:SourceSlot<TelegramArchive>;live:SourceSlot<TgLiveReport>}){
 const data=archive.data;
 return <section aria-label="Telegram" data-tag="trade.analysis.telegram-archive" className="space-y-3 rounded-2xl border border-bg-border bg-bg-card/60 p-4">
  <header className="flex items-center justify-between gap-3"><h2 className="text-sm font-semibold">Telegram — упоминания контракта</h2></header>
  <p className="text-xs text-content-muted">Источник: локальный архив Telegram. Общий анализ также проверяет ограниченную выборку публичных каналов; это отдельный источник.</p>
  <div role="status" aria-live="polite" className="text-sm">
    {archive.phase==="loading"?"Проверяем архив…":!data?sourceStatusText(archive):
      data.kind==="disconnected"?"Фоновый архив не настроен или не содержит записей этого контракта. Это не означает отсутствия упоминаний в Telegram; онлайн-проверка ниже.":data.kind==="empty"?"В доступном архиве пока не найдено совпадений по этому контракту. Это не поиск по всему Telegram.":"Архивных записей в выборке: "+data.returned+". Подтверждённых публичных ссылок: "+data.posts.length+"."}
    {archive.cached&&data&&" Из кэша."}
  </div>
  {data && <p className="text-xs text-content-muted">Архивный фоновый сбор: {data.running===true?"активен":data.running===false?"не запущен":"неизвестно"}.{data.truncated?" Показана ограниченная выборка.":""}</p>}
  {data && data.posts.length>0 && <ul className="divide-y divide-bg-border">{data.posts.map(p=><li key={p.key} className="flex flex-wrap justify-between gap-2 py-2 text-xs">
    <a className="text-primary underline" href={p.url} target="_blank" rel="noopener noreferrer">{'@'+p.channel} — открыть публикацию</a>
    {p.at&&<time dateTime={p.at}>{new Date(p.at).toLocaleString("ru-RU")}</time>}
  </li>)}</ul>}
  <TelegramLivePublicPanel key={mint} mint={mint} source={live} />
 </section>;
}
