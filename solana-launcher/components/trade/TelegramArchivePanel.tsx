"use client";
import { useEffect, useState } from "react";
import TelegramLivePublicPanel from "./TelegramLivePublicPanel";
import { readTelegramArchive, type TelegramArchive } from "@/lib/trade/telegram-archive-read";
type View={mint:string;result?:TelegramArchive;error?:string};
export default function TelegramArchivePanel({mint}:{mint:string}){
 const [reload,setReload]=useState(0),[view,setView]=useState<View|null>(null);
 useEffect(()=>{
   const c=new AbortController();let alive=true;
   setView(null);
   const id=setTimeout(()=>c.abort(),12000);
   void readTelegramArchive(mint,c.signal).then(result=>{
     if(alive)setView({mint,result});
   }).catch((e:unknown)=>{if(alive)setView({mint,error:e instanceof Error?e.message:"source_unavailable"});});
   return ()=>{alive=false;clearTimeout(id);c.abort();};
 },[mint,reload]);
 const current=view?.mint===mint?view:null;
 const data=current?.result;
 return <section aria-label="Telegram" data-tag="trade.analysis.telegram-archive" className="space-y-3 rounded-2xl border border-bg-border bg-bg-card/60 p-4">
  <header className="flex items-center justify-between gap-3"><h2 className="text-sm font-semibold">Telegram · упоминания контракта</h2>
  <button type="button" className="rounded-lg border border-bg-border px-3 py-2 text-xs" disabled={!current} onClick={()=>setReload(n=>n+1)}>Обновить архив</button></header>
  <p className="text-xs text-content-muted">Источник: локальный архив Telegram. Онлайн-поиск и платный AI не запускаются.</p>
  <div role="status" aria-live="polite" className="text-sm">
    {!current ? "Проверяю архив…" : current.error ? (current.error==="login_needed" ? "Сессия сайта истекла или нет доступа. Войдите и повторите." : "Не удалось получить подтверждённый ответ архива. Повторите проверку.") :
      data?.kind==="disconnected" ? "В архиве нет записей по этому контракту. Сборщик Telegram не подключён; это не означает, что упоминаний в Telegram нет." :
      data?.kind==="empty" ? "В доступном архиве пока не найдено совпадений по этому контракту. Это не поиск по всему Telegram." :
      `Архивных записей в выборке: ${data?.returned ?? 0}. Подтверждённых публичных ссылок: ${data?.posts.length ?? 0}.`}
  </div>
  {data && <p className="text-xs text-content-muted">Сессия серверного автосборщика: {data.session===true?"настроена":data.session===false?"не настроена":"неизвестно"}. Фоновый сбор: {data.running===true?"активен":data.running===false?"не запущен":"неизвестно"}.{data.truncated?" Показана ограниченная выборка.":""}</p>}
  {data && data.posts.length>0 && <ul className="divide-y divide-bg-border">{data.posts.map(p=><li key={p.key} className="flex flex-wrap justify-between gap-2 py-2 text-xs">
    <a className="text-primary underline" href={p.url} target="_blank" rel="noopener noreferrer">{'@'+p.channel} · открыть публикацию</a>
    {p.at&&<time dateTime={p.at}>{new Date(p.at).toLocaleString("ru-RU")}</time>}
  </li>)}</ul>}
  <TelegramLivePublicPanel key={mint} mint={mint} />
 </section>;
}
