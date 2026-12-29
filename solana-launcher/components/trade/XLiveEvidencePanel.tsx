import type {SourceSlot} from "@/lib/trade/unified-source-coordinator";
import type {XLiveReport} from "@/lib/trade/x-live-view";

export default function XLiveEvidencePanel({source,mint}:{source:SourceSlot<XLiveReport>;mint:string}){
 const report=source.data?.mint===mint&&source.phase!=="loading"&&source.phase!=="cancelled"?source.data:null;
 const unavailable=source.phase==="unavailable"||!report;
 const exact=report?.rows.filter(x=>x.kind==="exact_mint")??[];
 const context=report?.rows.filter(x=>x.kind==="ticker_context")??[];
 return <section aria-label="Свежая публичная выборка X" className="rounded-xl border border-white/10 bg-white/5 p-4">
  <h3 className="font-semibold">X / свежий публичный поиск</h3>
  {source.phase==="loading"?<p role="status">Проверяем публичную выдачу X…</p>:
   source.phase==="busy"?<p>Источник занят; повторите общий анализ после паузы.</p>:
   report?.status==="empty"?<p>В ограниченной выдаче нет результатов. Это не означает отсутствия упоминаний.</p>:
   report?.status==="evidence"?<><p>Точные упоминания: {exact.length} · Контекст по тикеру: {context.length}</p>
    <ul>{report.rows.map(r=><li key={r.id}><a href={r.url} target="_blank" rel="noopener noreferrer">@{r.handle} · {r.kind==="exact_mint"?"точный контракт":"тикер, не доказательство токена"}</a> <time dateTime={r.postedAt}>{new Date(r.postedAt).toLocaleString("ru-RU")}</time></li>)}</ul></>:
   <p>{report?.status==="session_not_authorized"?"Нужна авторизация одного аккаунта X.":report?.status==="challenge"?"X запросил дополнительную проверку.":report?.status==="rate_limited"?"Лимит X; повтор автоматически не выполняется.":unavailable?"Свежий источник не подтверждён.":"Проверка не завершилась достоверным результатом."} Не равно нулю.</p>}
  {report&&<p className="text-xs opacity-70">Просмотр: {new Date(report.checkedAt).toLocaleString("ru-RU")} · {report.tickerVerified?`Верифицированный тикер $${report.ticker}`:"Тикер не подтверждён; проверен только контракт"} · Ограниченный поиск, архив отдельно. {source.cached||report.fromCache?"Из кэша предыдущей проверки.":""}</p>}
 </section>;
}
