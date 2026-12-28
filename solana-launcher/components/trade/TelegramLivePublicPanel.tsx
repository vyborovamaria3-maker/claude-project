"use client";
import {useEffect,useRef,useState} from "react";
import {rememberTgGraphReceipt,forgetTgGraphReceipt} from "@/lib/trade/tg-observed-opt-in.mjs";
import {publicPostUrl} from "@/lib/trade/telegram-archive-read";
type Source={channel:string;status:string;checked:number;matching:number};
type Report={status:string;mint:string;checked_at:string;verified_session:boolean;from_cache:boolean;full_telegram_coverage:false;archive_saved:false;sources:Source[];rows:{source_url:string;occurred_at:string}[]};
function isReport(raw:unknown,mint:string):raw is Report{
 if(!raw||typeof raw!=="object")return false;
 const r=raw as Record<string,unknown>;
 return r.mint===mint&&r.full_telegram_coverage===false&&r.archive_saved===false&&typeof r.verified_session==="boolean"&&typeof r.from_cache==="boolean"&&typeof r.checked_at==="string"&&typeof r.status==="string"&&Array.isArray(r.sources)&&r.sources.length<=4&&r.sources.every(s=>s&&typeof s.channel==="string"&&/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(s.channel)&&typeof s.status==="string"&&Number.isInteger(s.checked)&&s.checked>=0&&s.checked<=5&&Number.isInteger(s.matching)&&s.matching>=0&&s.matching<=s.checked)&&Array.isArray(r.rows)&&r.rows.length<=20&&r.rows.every(x=>x&&typeof x.source_url==="string"&&publicPostUrl(x.source_url)!==null&&typeof x.occurred_at==="string");
}
export default function TelegramLivePublicPanel({mint}:{mint:string}){
 const running=useRef<AbortController|null>(null);
 const [view,setView]=useState<{pending?:boolean;error?:string;report?:Report}|null>(null);
 useEffect(()=>()=>{running.current?.abort();running.current=null;},[mint]);
 async function query(){
  if(running.current)return;
  forgetTgGraphReceipt(mint);
  const c=new AbortController();running.current=c;setView({pending:true});const timeout=setTimeout(()=>c.abort(),45000);
  try {
   const res=await fetch("/api/trade/telegram-public-query?mint="+encodeURIComponent(mint),{method:"POST",credentials:"same-origin",cache:"no-store",signal:c.signal});
   const raw:unknown=await res.json();
   if(!res.ok){const v=raw as {retry_after_seconds?:unknown};const wait=typeof v?.retry_after_seconds==="number"&&Number.isInteger(v.retry_after_seconds)?v.retry_after_seconds:60;throw Error(res.status===429?`Следующая проверка доступна через ${wait} сек.`:res.status===401||res.status===403?"Нужна авторизация сайта.":"Локальный Telegram-сборщик недоступен. Архив не изменён.");}
   if(!isReport(raw,mint))throw Error("Некорректный ответ Telegram-сборщика.");
   if(running.current===c&&!c.signal.aborted){rememberTgGraphReceipt(mint,res.headers.get("X-Potapoff-TG-Observation"));setView({report:raw});}
  }catch(e){if(running.current===c)setView({error:c.signal.aborted?"Истёк лимит времени проверки. Архив не изменён.":e instanceof Error?e.message:"Проверка недоступна."});}
  finally{clearTimeout(timeout);if(running.current===c)running.current=null;}
 }
 const d=view?.report;
 return <div data-tag="telegram-live-public" className="space-y-2 rounded-xl border border-bg-border p-3">
  <div className="flex items-center justify-between gap-2"><h3 className="text-xs font-semibold">Живая проверка публичных каналов</h3><button type="button" className="rounded-lg border border-primary/30 px-3 py-2 text-xs text-primary" disabled={view?.pending===true} onClick={()=>void query()}>{view?.pending?"Проверяю…":"Проверить Telegram сейчас"}</button></div>
  <p className="text-xs text-content-muted">Только заранее разрешённые публичные каналы, до 5 результатов на канал. Не весь Telegram. Проверка не создаёт торговых сигналов и не меняет архив.</p>
  <p className="text-xs text-content-muted">После успешной проверки ручной AI-анализ этого контракта в течение двух минут может учесть число публичных совпадений. Ссылки остаются здесь; тексты постов не передаются.</p>
  <div aria-live="polite" role="status" className="text-xs">{view?.error??(view?.pending?"Запрошена ограниченная проверка точного контракта…":d?`Проверка: ${d.verified_session?"сессия подтверждена":"сессия не подтверждена"}. Публичных совпадений: ${d.rows.length}. ${d.status==="checked_configured_subset"?"Настроенная выборка проверена.":"Проверка ограничена или не завершена."}${d.from_cache?" Повторный результат из краткосрочного кеша.":""}`:"")}</div>
  {d&&<ul className="text-xs text-content-muted">{d.sources.map(s=><li key={s.channel}>{s.channel}: {s.status==="checked_bounded"?`проверено ${s.checked}; точных совпадений ${s.matching}`:"проверка недоступна"}</li>)}</ul>}
  {d&&d.rows.length>0&&<ul className="space-y-1 text-xs">{d.rows.map(row=><li key={row.source_url}><a href={publicPostUrl(row.source_url)!} target="_blank" rel="noopener noreferrer" className="text-primary underline">Публичная публикация Telegram</a> <time dateTime={row.occurred_at}>{new Date(row.occurred_at).toLocaleString("ru-RU")}</time></li>)}</ul>}
 </div>;
}
