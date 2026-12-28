"use client";
import {useEffect,useState} from "react";
import {classifyXArchiveRow} from "@/lib/trade/x-archive-capsule.mjs";
import {hasXArchiveOptIn,setXArchiveOptIn} from "@/lib/trade/x-archive-opt-in.mjs";
import {sourceStatusText,type SourceSlot} from "@/lib/trade/unified-source-coordinator";
import type {XArchive} from "@/lib/trade/unified-source-loaders";

const prettyDate=(time:number|null)=>time===null?"-":new Date(time).toLocaleString("ru-RU");
const prettyCount=(value:number|null)=>value===null?"-":value.toLocaleString("ru-RU");
export default function XArchiveEvidencePanel({mint,source}:{mint:string;source:SourceSlot<XArchive>}){
 const data=source.data?.mint===mint?source.data:null;
 const [selected,setSelected]=useState(false);
 useEffect(()=>{setSelected(hasXArchiveOptIn(mint));},[mint,source.checkedAt,source.phase]);
 useEffect(()=>{
   if(!selected)return;
   const timer=setInterval(()=>{if(!hasXArchiveOptIn(mint))setSelected(false);},1000);
   return()=>clearInterval(timer);
 },[mint,selected]);
 return <section className="rounded-2xl border border-bg-border bg-bg-card/60 p-4" data-tag="trade.analysis.x-archive">
  <h2 className="text-sm font-semibold text-content">X — локальный исторический архив</h2>
  <p className="mt-2 text-xs text-content-muted">Поиск только по точному адресу и ссылкам в доступном архиве. Это не live-поиск и не полный охват X. Источник обновляется общей кнопкой «Анализировать».</p>
  <p aria-live="polite" role="status" className="mt-3 text-xs text-content-muted">{sourceStatusText(source)}
    {source.phase==="busy"&&source.retryAt&&<span> Повторить после {new Date(source.retryAt).toLocaleTimeString("ru-RU")}.</span>}
  </p>
  {data&&<div className="mt-3 space-y-3">
   <p className="text-xs text-content-muted">Совпадений: {data.sampleCount}{data.truncated?"+":""}; авторов в выборке: {data.uniqueHandlesInSample}. Последняя запись: {prettyDate(data.newestObservedAt)}. {data.cached?"Сохранённый серверный результат.":""} {data.liveStatus==="not_verified"?"Живой источник не подтверждён.":""}</p>
   <ul className="space-y-2">{data.records.map(item=><li key={item.id} className="rounded-lg border border-bg-border p-3 text-xs">
     <a href={item.publicUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-primary">{item.handle?"@"+item.handle:"Публичная запись X"}</a>
     <span className="ml-2 text-content-muted">{prettyDate(item.postedAt)}</span>
     <p className="mt-1 text-content-muted">Просмотры {prettyCount(item.views)} · лайки {prettyCount(item.likes)} · репосты {prettyCount(item.reposts)} · ответы {prettyCount(item.replies)}</p>
     <p className="mt-1 text-content-muted">Сохранено: {prettyDate(item.firstSeenAt)}. {classifyXArchiveRow(item)==="archive_literal"?"Архив зафиксировал буквальный адрес в публикации.":classifyXArchiveRow(item)==="context_only"?"Связь только по контексту токена; буквальное упоминание не подтверждено.":"Тип связи не подтверждает буквального упоминания."} Метод: {item.matchMethod??"-"} / {item.matchLevel??"-"}. Технический балл: {item.confidence??"-"} (не вероятность).</p>
   </li>)}</ul>
  </div>}
  {data&&<label className="mt-4 flex items-start gap-2 text-xs text-content-muted">
    <input type="checkbox" checked={selected} onChange={event=>setSelected(setXArchiveOptIn(mint,event.target.checked))}/>
    <span>Учесть архив X в следующем вручную запущенном AI-анализе этого токена (выбор действует 2 минуты). Только количества и тип связи, без ссылок и текстов. Это не запускает сбор X.</span>
  </label>}
 </section>;
}
