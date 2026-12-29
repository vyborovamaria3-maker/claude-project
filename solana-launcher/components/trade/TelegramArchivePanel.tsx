"use client";
import {useId,useMemo,useState,type ReactNode} from "react";
import TelegramLivePublicPanel from "./TelegramLivePublicPanel";
import {sourceStatusText,type SourceSlot} from "@/lib/trade/unified-source-coordinator";
import type {TelegramArchive} from "@/lib/trade/telegram-archive-read";
import type {TgLiveReport,XArchive} from "@/lib/trade/unified-source-loaders";
import type {AnalysisData} from "../../app/trade/analysis/page";
import provenance from "@/lib/trade/analysis-feature-provenance.json";
import {DOSSIER_WINDOWS,observedTelegramPosts,observedPriceWindows,telegramTimeline,quoteLabel,
 type TelegramDossier,type DossierChannel,type DossierHistory,type DossierCohort,type ObservedPost,type ObservedPriceWindow} from "@/lib/trade/telegram-dossier-view";
import styles from "./telegram-intelligence.module.css";

type Props={mint:string;archive:SourceSlot<TelegramArchive>;live:SourceSlot<TgLiveReport>;dossier:SourceSlot<TelegramDossier>;twitter:SourceSlot<XArchive>;chain:AnalysisData|null;chainLoading:boolean;chainFailed:boolean};
type ChannelView={handle:string;record:DossierChannel|null;observed:ObservedPost[]};
type Tone="good"|"warn"|"neutral";
const unknown="Неизвестно";
const format=new Intl.NumberFormat("ru-RU",{maximumFractionDigits:2});
const count=(n:number|null|undefined)=>typeof n==="number"?format.format(n):"—";
const pct=(n:number|null|undefined,signed=false)=>typeof n==="number"?(signed&&n>0?"+":"")+format.format(n)+"%":"—";
const rate=(n:number|null|undefined)=>typeof n==="number"?pct(n*100):"—";
const minutes=(n:number|null|undefined)=>typeof n==="number"?format.format(n)+" мин":"—";
const usd=(n:number|null|undefined)=>typeof n==="number"?"$"+format.format(n):"—";
const stamp=(time:string|number|null|undefined)=>time==null||!Number.isFinite(new Date(time).getTime())?"—":new Intl.DateTimeFormat("ru-RU",{timeZone:"UTC",dateStyle:"short",timeStyle:"short"}).format(new Date(time))+" UTC";
const labelWindow:Record<string,string>={"5m":"5 мин","15m":"15 мин","1h":"1 час","4h":"4 часа","24h":"24 часа","72h":"72 часа"};
const completed=(s:SourceSlot<unknown>)=>["ready","partial","empty"].includes(s.phase);
const knownStatus=(s:SourceSlot<unknown>)=>s.phase==="ready"||s.phase==="partial"?"Частичная выборка":s.phase==="empty"?"Нет записей в выборке":s.phase==="loading"?"Проверяем…":s.phase==="idle"?"Не запущен":"Недоступно";
const roleText=(channel:DossierChannel|null)=>channel?.role==="first_observed"?"Первый наблюдаемый колл":channel?.role==="later_observed"?"Более поздний колл":"Публичное упоминание";
const signedTone=(n:number|null|undefined)=>typeof n==="number"?(n>0?styles.pos:n<0?styles.neg:styles.muted):styles.muted;
function Badge({children,tone="neutral"}:{children:ReactNode;tone?:Tone}){return <span className={styles.badge} data-tone={tone}>{children}</span>;}
function Kpi({label,value,note}:{label:string;value:ReactNode;note?:ReactNode}){return <div className={styles.kpi}><div className={styles.label}>{label}</div><div className={styles.kpiValue}>{value}</div>{note&&<div className={styles.small}>{note}</div>}</div>;}
function EvidenceLink({url,children}:{url:string;children?:ReactNode}){return <a href={url} target="_blank" rel="noopener noreferrer" className={styles.link}>{children??"Публикация ↗"}</a>;}
function EvidenceLinks({urls}:{urls:string[]}){
 return urls.length?<span className={styles.links}>{urls.map((url,i)=><EvidenceLink key={url} url={url}>[{i+1}] ↗</EvidenceLink>)}</span>:<span className={styles.small}>Нет подтверждённых ссылок</span>;
}
function NoteList({items}:{items:string[]}){
 return items.length>0?<ul className={styles.noteList}>{items.map((s,i)=><li key={i}>{s}</li>)}</ul>:null;
}
function SectionHeading({kicker,title,extra}:{kicker:string;title:string;extra?:ReactNode}){return <div className={styles.heading}><div><div className={styles.kicker}>{kicker}</div><h2>{title}</h2></div>{extra}</div>;}
function Disclosure({title,children,note,tag}:{title:string;children:ReactNode;note?:string;tag?:string}){
 return <details className={styles.disclosure} data-tag={tag}><summary><span>{title}{note&&<span className={styles.small}>{note}</span>}</span></summary><div className={styles.detailsBody}>{children}</div></details>;
}
function HistoryTable({history}:{history:DossierHistory|null}){
 return <section className={styles.inner} aria-label="Исторические результаты сигналов">
 <SectionHeading kicker="ДОХОДНОСТЬ СИГНАЛОВ" title="Поведение цены после колла" extra={<Badge>Цена, не PnL</Badge>}/>
 <p className={styles.small}>Текущий mint исключён. Только измеренные зрелые окна с ценовой базой. Медиана — не среднее; пиковая цена — не фактическая прибыль.</p>
 <div className={styles.tableWrap}><table><caption className={styles.sr}>Исторические окна результатов и покрытие</caption>
 <thead><tr><th>Окно</th><th>Изменение медианы закрытия</th><th>Набл. пик</th><th>От закрытия к пику</th><th>Измерено / доступно</th></tr></thead>
 <tbody>{DOSSIER_WINDOWS.map(label=>{const w=history?.windows.find(row=>row.label===label);return <tr key={label}>
 <th scope="row">{labelWindow[label]}</th><td className={signedTone(w?.medianReturnPct)}>{pct(w?.medianReturnPct,true)}</td><td className={signedTone(w?.medianPeakPct)}>{pct(w?.medianPeakPct,true)}</td><td className={signedTone(w?.medianDrawdownPct)}>{pct(w?.medianDrawdownPct,true)}</td><td>{w?count(w.samples)+" / "+count(w.eligible):"—"}{w&&w.samples<5&&<div className={styles.small}>мало данных</div>}</td>
 </tr>;})}</tbody></table></div>
 <Disclosure title="Частота положительных закрытий, 2× / 5× и интервал">
 <div className={styles.tableWrap}><table><caption className={styles.sr}>Доля исходов и 95% интервал</caption><thead><tr><th>Окно</th><th>Закрытие &gt; 0</th><th>Пик ≥ 2×</th><th>Пик ≥ 5×</th><th>95% интервал доли</th></tr></thead>
 <tbody>{DOSSIER_WINDOWS.map(label=>{const w=history?.windows.find(row=>row.label===label);return <tr key={label}><th scope="row">{labelWindow[label]}</th><td>{rate(w?.positiveRate)}</td><td>{rate(w?.twoXRate)}</td><td>{rate(w?.fiveXRate)}</td><td>{w?.confidence95?rate(w.confidence95[0])+" – "+rate(w.confidence95[1]):"—"}</td></tr>;})}</tbody></table></div></Disclosure>
 <p className={styles.small}>«От закрытия к пику» — не внутрипериодная максимальная просадка (MDD/MAE). Неполные окна и результаты с n&lt;5 не оцениваются. Отсутствие показателя ≠ 0.</p>
 </section>;
}
const COHORTS:readonly {id:DossierCohort["dimension"];title:string}[]=[
 {id:"period",title:"Стабильность · 7 / 30 / 90 дней"},
 {id:"weekday",title:"Дни недели · UTC"},
 {id:"utc_hour",title:"Часы · UTC"},
 {id:"market_cap",title:"Капитализация при колле"},
 {id:"narrative",title:"Нарративы · лексические категории"}
];
function CohortTable({history}:{history:DossierHistory|null}){
 return <section className={styles.inner}>
 <SectionHeading kicker="СПЕЦИАЛИЗАЦИЯ" title="В каких условиях сигналы сильнее"/>
 <p className={styles.small}>Только зрелые 24-часовые ценовые окна, минимум 5 измерений на группу. День недели и время — отдельные наблюдаемые разрезы, не совместная тепловая карта.</p>
 {COHORTS.map(c=>{const rows=history?.cohorts.filter(row=>row.dimension===c.id)??[];return <div className={styles.cohort} key={c.id}>
 <h3>{c.title}</h3>
 {rows.length===0?<p className={styles.small}>Сопоставимых наблюдений недостаточно.</p>:
 c.id==="period"||c.id==="weekday"||c.id==="utc_hour"?<div className={styles.heatgrid}>{rows.map(row=><div key={row.label} className={styles.heat} data-sign={row.medianReturnPct===null?"unknown":row.medianReturnPct>0?"positive":row.medianReturnPct<0?"negative":"neutral"} title={row.confidence95?"95% интервал доли "+rate(row.confidence95[0])+" – "+rate(row.confidence95[1]):"95% интервал не установлен"}>
 <span>{row.label}</span><b>{pct(row.medianReturnPct,true)}</b><span>{row.samples}/{row.eligible} окон</span></div>)}</div>:
 <div className={styles.tableWrap}><table><caption className={styles.sr}>{c.title}</caption><thead><tr><th>Сегмент</th><th>n / доступно</th><th>Медиана 24ч</th><th>Положит. 24ч</th><th>95% интервал доли</th></tr></thead><tbody>{rows.map(row=><tr key={row.label}><th scope="row">{row.label}</th><td>{row.samples} / {row.eligible}</td><td className={signedTone(row.medianReturnPct)}>{pct(row.medianReturnPct,true)}</td><td>{rate(row.positiveRate)}</td><td>{row.confidence95?rate(row.confidence95[0])+" – "+rate(row.confidence95[1]):"—"}</td></tr>)}</tbody></table></div>}
 </div>;})}
 </section>;
}
function HistoricalSummary({history}:{history:DossierHistory|null}){
 const noHistory="Архив исходов канала не подключён или не содержит зрелых записей; результат неизвестен, а не равен нулю.";
 return <>
 <div className={styles.kpiGrid}>
 <Kpi label="Уникальные mint / оценено" value={history?count(history.uniqueMints)+" / "+count(history.evaluated):"—"} note={history?count(history.pending)+" ожидают / неизвестны":"Текущий mint исключён"}/>
 <Kpi label="Первые / топ-3 (набл.)" value={history?count(history.first)+" / "+count(history.top3):"—"} note="Только сопоставимые источники"/>
 <Kpi label="Медиана опережения" value={minutes(history?.medianLeadMinutes)} note="От наблюдаемого колла"/>
 <Kpi label="Исторические win / rug" value={history?rate(history.winRate)+" / "+rate(history.rugRate):"—"} note={history?"Известных исходов: "+history.evaluated:"Нет оценённой истории"}/>
 <Kpi label="Рост → rug" value={count(history?.winThenRug)} note="Отдельный исход; возможное пересечение win/rug"/>
 </div>
 {!history&&<p className={styles.notice}>{noHistory}</p>}
 {history&&<p className={styles.small}>Историческая оценка только до {stamp(history.asOf)}. Не учитывает будущие исходы текущего токена.</p>}
 <div className={styles.rowGrid}>
 <HistoryTable history={history}/>
 <section className={styles.inner}>
 <SectionHeading kicker="ОРИГИНАЛЬНОСТЬ · РЕПУТАЦИЯ" title="Лидер или репостер?"/>
 <div className={styles.kpiGridCompact}>
 <Kpi label="Исторических win" value={count(history?.wins)} note={history?count(history.evaluated)+" известных исходов":undefined}/>
 <Kpi label="Исторических rug" value={count(history?.rugs)} note="Классификация источника"/>
 <Kpi label="Явные репосты" value={count(history?.forwarded)} note={history?count(history.originalityKnown)+" с наблюдаемой метаинформацией":"Не проверено"}/>
 <Kpi label="Серия удачных / неудачных" value="—" note="Нет подтверждённой упорядоченной истории исходов"/>
 </div>
 <p className={styles.small}>Нет отметки о пересылке ≠ доказанная самостоятельность. Ранний колл в выборке ≠ первый во всём Telegram.</p>
 <div className={styles.separator}/>
 <h3>Сравнительная alpha</h3>
 {history?.alpha.status==="measured"?<p className={styles.muted}>Медиана превышения сопоставимой группы: <b className={signedTone(history.alpha.medianExcessPct)}>{pct(history.alpha.medianExcessPct,true)}</b></p>:<p className={styles.muted}>{unknown}. Нужна сопоставимая выборка токенов того же времени, нарратива и капитализации.</p>}
 {history?.alpha.reason&&<p className={styles.small}>{history.alpha.reason}</p>}
 </section>
 <CohortTable history={history}/>
 <section className={styles.inner}>
 <SectionHeading kicker="КАЧЕСТВО ВХОДА" title="Рыночные условия на момент колла"/>
 <div className={styles.kpiGridCompact}>
 <Kpi label="Медиана капитализации" value={usd(history?.entry.marketCapMedianUsd)}/>
 <Kpi label="Медиана ликвидности" value={usd(history?.entry.liquidityMedianUsd)}/>
 <Kpi label="Возраст токена" value={minutes(history?.entry.tokenAgeMedianMinutes)}/>
 <Kpi label="Время до 2×" value={minutes(history?.entry.timeTo2xMedianMinutes)}/>
 <Kpi label="Время до просадки" value={minutes(history?.entry.timeToDrawdownMedianMinutes)}/>
 <Kpi label="Исполнимость / slippage / MAE" value="—" note="Нет полных исторических котировок и глубины рынка"/>
 </div>
 <p className={styles.small}>Нельзя обещать вход по цене колла: спред, комиссии и наличие ликвидности не подтверждены.</p>
 <div className={styles.separator}/>
 <SectionHeading kicker="ПОВЕДЕНИЕ АВТОРА" title="Предупреждения, выходы, версии постов"/>
 <div className={styles.kpiGridCompact}>
 <Kpi label="Замеченные редакции" value={count(history?.integrity.editedObserved)} note="Сохранённые публичные публикации"/>
 <Kpi label="Замеченные удаления" value={count(history?.integrity.deletedObserved)} note="Наблюдавшиеся публикации; отсутствие строки не доказательство"/>
 <Kpi label="Явные предупреждения" value={count(history?.integrity.warningObserved)}/>
 <Kpi label="Явные выходы" value="—" note="Нет подтверждённой истории выходов"/>
 </div>
 <p className={styles.small}>Действия автора — не подтверждённые сделки. Мы не присваиваем оценку «честности» без истории доказательств.</p>
 </section>
 </div>
 <section className={styles.inner}>
 <SectionHeading kicker="СВЯЗИ · ПУБЛИЧНОЕ ПОДТВЕРЖДЕНИЕ" title="DEV, X, кошельки и другие каналы"/>
 {history?.connections.status==="evidence"&&history.connections.items.length>0?<ul className={styles.noteList}>{history.connections.items.map((row,i)=><li key={row.kind+row.target+i}>{row.kind==="forward_observed"?"Подтверждённая пересылка":"Публичная ссылка на X"}: {row.target} <EvidenceLinks urls={row.evidence}/></li>)}</ul>:<p className={styles.muted}>{unknown}. Нет пригодной истории публичных связей.</p>}
 {history?.connections.reason&&<p className={styles.small}>{history.connections.reason}</p>}
 <p className={styles.small}>Только ссылки и события с доказательством. Ни общий владелец, ни связь с DEV/кошельком, ни сговор по совпадениям не устанавливаются.</p>
 </section>
 <Disclosure title={"История уникальных коллов"+(history?" · "+count(history.uniqueMints):"")} note="Только prior exact-mint публичные записи; до 20 последних" tag="trade.analysis.telegram-call-history">
 {history?.calls?.length?<div className={styles.tableWrap}><table><caption className={styles.sr}>Предыдущие уникальные коллы канала</caption><thead><tr><th>Токен</th><th>Публикация UTC</th><th>Исход по источнику</th><th>Изменение 24ч</th><th>Доказательство</th></tr></thead><tbody>{history.calls.map(call=><tr key={call.mint}><th scope="row" title={call.mint}>{call.mint.slice(0,7)}…{call.mint.slice(-6)}</th><td>{stamp(call.at)}</td><td>{call.outcome==="win"?"Win":call.outcome==="loss"?"Loss":call.outcome==="rug"?"Rug":call.outcome==="win_then_rug"?"Рост → rug":call.outcome==="pending"?"Ожидает зрелости":"Неизвестен"}</td><td className={signedTone(call.return24hPct)}>{pct(call.return24hPct,true)}</td><td><EvidenceLink url={call.url}>Пост ↗</EvidenceLink></td></tr>)}</tbody></table></div>:<p className={styles.small}>Нет предоставленных исторических доказательств отдельных коллов.</p>}
 {history?.callsTruncated&&<p className={styles.small}>Показана только последняя ограниченная часть истории. Сводные показатели рассчитаны по доступной исторической выборке, не по строкам этой таблицы.</p>}
 </Disclosure>
 {history?.limitations&&<NoteList items={history.limitations}/>}
 </>;
}
function PriceSamplesChart({windows}:{windows:ObservedPriceWindow[]}){
 if(!windows.length)return null;
 const baseline=windows[0],points=[{x:0,y:0,label:"База" as string},...windows.map(w=>({x:w.minutes,y:w.returnPct,label:"+"+w.minutes+"м"}))];
 const low=Math.min(0,...points.map(p=>p.y)),high=Math.max(0,...points.map(p=>p.y)),span=Math.max(1,high-low);
 const px=(m:number)=>36+m/60*444,py=(n:number)=>116-(n-low)/span*85;
 return <svg className={styles.chart} viewBox="0 0 512 150" role="img" aria-label={"Относительные изменения цены в наблюдаемых свопах, "+quoteLabel(baseline.quoteMint)+". Пунктир не означает непрерывную цену."}>
 <line x1="30" x2="493" y1={py(0)} y2={py(0)} stroke="#49665d" strokeDasharray="4 4"/>
 <polyline points={points.map(p=>px(p.x)+","+py(p.y)).join(" ")} fill="none" stroke="#75dfbf" strokeWidth="2" strokeDasharray="3 5"/>
 {points.map((p,i)=><g key={p.label}><circle cx={px(p.x)} cy={py(p.y)} r="4" fill="#75dfbf"/><text x={px(p.x)} y={Math.max(14,py(p.y)-9)} textAnchor={i===0?"start":p.x===60?"end":"middle"} fontSize="10" fill="#d9f1e7">{pct(p.y,true)}</text><text x={px(p.x)} y="140" textAnchor={i===0?"start":p.x===60?"end":"middle"} fontSize="10" fill="#b9d1c9">{p.label}</text></g>)}
 </svg>;
}
function PublicRows({rows}:{rows:ObservedPost[]}){
 if(!rows.length)return <p className={styles.small}>Проверяемых публичных ссылок пока нет.</p>;
 return <ul className={styles.posts}>{rows.map(row=><li key={row.url.toLowerCase()}><div className={styles.heading}><EvidenceLink url={row.url}>{row.handle} · открыть публикацию ↗</EvidenceLink><span className={styles.small}>{row.at?stamp(row.at):"Время не установлено"}{row.editedAt?" · время наблюдаемой редакции":""}</span></div>
 <div className={styles.chips}><Badge>{row.explicit===true?"Явный колл":"Упоминание"}</Badge>{row.editedAt&&<Badge tone="warn">Зафиксирована редакция</Badge>}{row.forwardedFrom&&<Badge>Пересылка из {row.forwardedFrom}</Badge>}{row.sources.map(source=><Badge key={source}>{source==="dossier"?"Досье":source==="archive"?"Архив":source==="global_live"?"Глобальная бесплатная проверка":"Публичная проверка"}</Badge>)}</div>
 {row.excerpt&&<p className={styles.excerpt}>{row.excerpt}</p>}</li>)}</ul>;
}
function ChannelDetails({channel,id,onClose}:{channel:ChannelView;id:string;onClose:()=>void}){
 const data=channel.record;
 return <section id={id} className={styles.panel} data-tag="trade.analysis.telegram-dossier-expanded" aria-label={"Досье "+channel.handle}>
 <SectionHeading kicker="РАСШИРЕННОЕ ДОСЬЕ" title={channel.handle+" · "+roleText(data)} extra={<button type="button" className={styles.button} onClick={onClose}>Свернуть досье −</button>}/>
 <p className={styles.muted}>Роль применительно к текущему mint: {data?roleText(data):"Есть только наблюдаемое упоминание, история канала не установлена"}. {data?.firstCallAt?"Первый явный колл в выборке: "+stamp(data.firstCallAt)+".":""}</p>
 <NoteList items={data?.conclusion??[]}/>
 <div className={styles.chips}><Badge>{data?count(data.mentions)+" постов в архивной выборке":count(channel.observed.length)+" видимых публичных ссылок"}</Badge><Badge>{data?count(data.explicitCalls)+" явных коллов":"Колл не подтверждён"}</Badge>{data?.firstAt&&<Badge>Наблюдается с {stamp(data.firstAt)}</Badge>}</div>
 <HistoricalSummary history={data?.history??null}/>
 <section className={styles.inner}>
 <SectionHeading kicker="СВЯЗЬ С ТЕКУЩИМ ТОКЕНОМ" title="Публичные посты и аргументы"/>
 <PublicRows rows={channel.observed}/>
 <NoteList items={data?.limitations??[]}/>
 </section>
 </section>;
}
function ChannelCards({channels,active,onSelect,panelId}:{channels:ChannelView[];active:string|null;onSelect:(handle:string)=>void;panelId:string}){
 const [filter,setFilter]=useState<"all"|"early"|"history"|"later">("all");
 const rows=channels.filter(c=>filter==="all"||filter==="early"&&c.record?.role==="first_observed"||filter==="history"&&(c.record?.history?.evaluated??0)>=5||filter==="later"&&c.record?.role==="later_observed");
 const filters=[["all","Все"],["early","Ранние"],["history","История ≥ 5"],["later","Поздние"]] as const;
 return <section className={styles.panel}>
 <SectionHeading kicker="ПРОФИЛИ КАНАЛОВ" title="Каналы текущего токена" extra={<Badge>Наблюдаемая выборка</Badge>}/>
 <div className={styles.chips} aria-label="Фильтр каналов">{filters.map(([id,label])=><button type="button" className={styles.button} key={id} aria-pressed={id===filter} onClick={()=>setFilter(id)}>{label}</button>)}</div>
 <p className={styles.small}>До 12 профилей; остальные проверенные публикации доступны ниже. Выбор карточки не запускает новых запросов.</p>
 {rows.length===0?<p className={styles.muted}>В этом разделе пока нет подтверждённых профилей.</p>:<div className={styles.channelGrid}>{rows.map(c=>{
 const h=c.record?.history;
 return <button type="button" key={c.handle} className={styles.channelCard} aria-controls={active===c.handle?panelId:undefined} aria-expanded={active===c.handle} onClick={()=>onSelect(c.handle)} data-tag="trade.analysis.telegram-channel-card" id={panelId+"-"+c.handle.slice(1)}>
 <div className={styles.channelTitle}><span aria-hidden="true" className={styles.avatar}>{c.handle[1]?.toUpperCase()??"T"}</span><span className={styles.channelName}>{c.handle}<span className={styles.small}>{roleText(c.record)}</span></span><span aria-hidden="true">{active===c.handle?"−":"+"}</span></div>
 <div className={styles.small}>{h?count(h.evaluated)+" / "+count(h.uniqueMints)+" исходов · "+count(h.pending)+" ожидают":"История не установлена"}</div><div className={styles.small}>{h&&h.winRate!==null?"Win "+rate(h.winRate)+" · Rug "+rate(h.rugRate):"Результативность не установлена"}</div>
 </button>;})}</div>}
 </section>;
}
function SourceCoverage({dossier,archive,live,chain,chainLoading,chainFailed,twitter}:Props){
 const a=archive.data,l=live.data,d=dossier.data;
 const cached=(s:SourceSlot<unknown>)=>s.cached?" · из кэша":"";
 const sourceNote=(s:SourceSlot<unknown>)=>sourceStatusText(s)+(s.phase==="busy"&&s.retryAt?" Повторить после "+stamp(s.retryAt)+".":"");
 return <section className={styles.panel} data-tag="trade.analysis.telegram-source-coverage">
 <SectionHeading kicker="ПОКРЫТИЕ ИСТОЧНИКОВ" title="На чём основан вывод" extra={<Badge tone="warn">Не весь Telegram</Badge>}/>
 <div className={styles.kpiGrid}>
 <Kpi label="Архив досье" value={knownStatus(dossier)} note={d?.status==="evidence"?count(d.coverage.posts)+" постов / "+count(d.coverage.channels)+" каналов"+cached(dossier):sourceNote(dossier)}/>
 <Kpi label="Архив Telegram" value={knownStatus(archive)} note={completed(archive)&&a?.kind!=="disconnected"&&a?count(a.returned)+" записей / "+count(a.posts.length)+" публичных ссылок"+cached(archive):sourceNote(archive)}/>
 <Kpi label="Живая публичная проверка" value={knownStatus(live)} note={completed(live)&&l?.verified_session?count(l.sources.filter(s=>s.status==="checked_bounded").length)+"/"+l.sources.length+" настроенных каналов · "+count(l.rows.length)+" ссылок"+cached(live):sourceNote(live)}/>
 <Kpi label="Блокчейн" value={chainLoading?"Проверяем…":chain?"Ограниченная выборка":chainFailed?"Недоступно":"Не получен"} note="Только подтверждённые свопы; без полной цены"/>
 <Kpi label="X / Twitter" value={knownStatus(twitter)} note="Только архивные точные упоминания адреса"/>
 </div>
 {d?.coverage.reason&&<p className={styles.small}>{d.coverage.reason}</p>}
 {d&&(d.coverage.historyTruncated||d.coverage.postTruncated)&&<p className={styles.notice}>Архивная история или список постов ограничен. Отсутствующие записи не считаются отрицательными.</p>}
 {a&&completed(archive)&&<p className={styles.small}>Фоновый архив: {a.running===true?"сбор активен":a.running===false?"не запущен":"неизвестно"}.{a.truncated?" Показана ограниченная выборка.":""} Архив и живая проверка — разные источники.</p>}

 </section>;
}
function FeatureTable({data,history}:{data:TelegramDossier|null;history:DossierHistory|null}){
 const labels=provenance.groups.Telegram.labels;
 const available=data?.status==="evidence",testedEmpty=data?.status==="empty";
 function windowCount(mins:number,channels=false):string{
   if(!data||!available||!data.asOf)return "—";
   const asOf=Date.parse(data.asOf);
   if(!Number.isFinite(asOf))return "—";
   const rows=data.posts.filter(p=>Date.parse(p.at)>asOf-mins*60000&&Date.parse(p.at)<=asOf);
   return (data.coverage.postTruncated?"≥ ":"")+count(channels?new Set(rows.map(p=>p.handle)).size:rows.length);
 }
 const historyLabels=new Set(["Evaluated historical calls","Historical win rate","Historical rug rate"]);
 function value(label:string):string{
 if(historyLabels.has(label))return history?(label==="Evaluated historical calls"?count(history.evaluated):label==="Historical win rate"?rate(history.winRate):rate(history.rugRate)):"—";
 if(!available&&!testedEmpty)return "—";
 switch(label){
 case "Mentions":case "Retained messages":return count(data?.coverage.posts);
 case "Mentions 5m":return windowCount(5);
 case "Mentions 15m":return windowCount(15);
 case "Mentions 1h":case "Mentions / h":return windowCount(60);
 case "Mentions 6h":return windowCount(360);
 case "Mentions 24h":return windowCount(1440);
 case "Channels":case "Channels retained":return count(data?.coverage.channels);
 case "Channels 6h":return windowCount(360,true);
 case "Channels 24h":return windowCount(1440,true);
 case "Explicit calls":return count(data?.coverage.explicitCalls);
 case "Explicit call share":return data&&data.coverage.posts>0?(data.posts.some(p=>p.explicit===null)?"≥ ":"")+rate(data.coverage.explicitCalls/data.coverage.posts):"—";
 case "First signal":return stamp(data?.token.firstCallAt);
 case "Top/first source":return data?.token.firstChannel??"—";
 case "AI coordination risk":return "—"; // no AI score is inferred from heuristic edges
 default:return "—";
 }
 }
 return <div className={styles.tableWrap}><p className={styles.small}>{provenance.groups.Telegram.coreCount} основных параметров + дополнительные поля реестра. Временные счётчики — только наблюдаемые записи относительно момента чтения архива, не весь Telegram. Данные не отправляются в AI; отсутствие оценки не подменяется нулём. Историческая оценка в таблице относится только к выбранному каналу.</p><table><caption className={styles.sr}>Реестр параметров Telegram</caption><thead><tr><th>Показатель</th><th>Значение в архивной выборке</th><th>Источник</th></tr></thead><tbody>{labels.map(label=><tr key={label}><th scope="row">{label}</th><td>{value(label)}</td><td>{label.startsWith("AI")||label==="Dominant intent"?"AI не запущен":value(label)==="—"?"Недостаточно данных":historyLabels.has(label)?"История выбранного канала":"Сохранённые публичные записи"}</td></tr>)}</tbody></table></div>;
}
export default function TelegramArchivePanel(props:Props){
 const {mint,archive,live,dossier,twitter,chain}=props;
 const [selected,setSelected]=useState<string|null>(null);
 const panelId=useId();
 const data=completed(dossier)&&dossier.data?.mint===mint?dossier.data:null;
 const observed=useMemo(()=>observedTelegramPosts(mint,dossier,archive,live),[mint,dossier,archive,live]);
 const channels=useMemo(()=>{
   const out=new Map<string,ChannelView>();
   for(const c of data?.channels??[])out.set(c.handle,{handle:c.handle,record:c,observed:[]});
   for(const p of observed){let c=out.get(p.handle);if(!c){c={handle:p.handle,record:null,observed:[]};out.set(p.handle,c);}c.observed.push(p);}
   return [...out.values()].sort((a,b)=>(Number(b.record?.role==="first_observed")-Number(a.record?.role==="first_observed"))||(a.record?.firstAt??a.observed[0]?.at??"9999").localeCompare(b.record?.firstAt??b.observed[0]?.at??"9999")||a.handle.localeCompare(b.handle)).slice(0,12);
 },[data,observed]);
 const focused=channels.find(c=>c.handle===selected)??null;
 const timeline=useMemo(()=>telegramTimeline(mint,observed,twitter,chain),[mint,observed,twitter,chain]);
 const prices=useMemo(()=>observedPriceWindows(mint,data?.token.firstCallAt??null,observed,chain),[mint,data,observed,chain]);
 const confirmed=data?.status==="evidence";
 const hasEvidence=observed.length>0;
 const anchorTime=Date.parse(data?.token.firstCallAt??observed.find(p=>p.at)?.at??"");
 const nearby=Number.isFinite(anchorTime)?[...timeline].sort((a,b)=>Math.abs(a.at-anchorTime)-Math.abs(b.at-anchorTime)).slice(0,12).sort((a,b)=>a.at-b.at):timeline.slice(-12);
 const pending=dossier.phase==="loading"||archive.phase==="loading"||live.phase==="loading";
 const first=data?.token.firstCallAt??null;
 const headline=confirmed?(first?"Есть наблюдаемый явный колл; репутация зависит от истории":"Есть публичные упоминания; явный колл не подтверждён"):hasEvidence?"Есть публичные ссылки; качество коллов пока не установлено":pending?"Проверяем Telegram-источники…":dossier.phase==="idle"&&archive.phase==="idle"&&live.phase==="idle"?"Запустите общий анализ токена": "Подтверждённых публичных записей в полученной выборке пока нет";
 const liveData=completed(live)&&live.data?.mint===mint&&live.data.verified_session?live.data:null;
 const localChecked=liveData?.sources.filter(s=>s.status==="checked_bounded").length??0;
 const globalChecked=liveData?.global_public?.status==="checked_bounded";
 const liveHits=new Set([...(liveData?.rows??[]),...(globalChecked?liveData!.global_public!.rows:[])].map(r=>r.source_url.toLowerCase())).size;
 const contextual=liveData?.ticker?.candidates.length??0;
 const currentHeadline=liveHits>0?"Свежая проверка: найдены точные публичные упоминания mint":
    liveData&&(localChecked>0||globalChecked)?"Свежая ограниченная проверка завершена: точных совпадений пока нет":
    live.phase==="loading"?"Проверяем свежие публичные источники Telegram…":headline;
 const story=confirmed?data!.token.summary:[];
 return <div className={styles.workspace} data-tag="trade.analysis.telegram-archive" aria-label="Telegram Intelligence">
 {/* This section is always first. It is never a disclosure, and stays above
     the selected channel dossier regardless of the previous tab or failures. */}
 <section className={styles.verdict} data-tag="trade.analysis.telegram-verdict" aria-label="Общий вывод по Telegram-анализу токена">
 <div className={styles.heading}><div className={styles.kicker}>01 / ОБЩИЙ ВЫВОД ПО ТОКЕНУ · TELEGRAM</div><Badge tone="warn">Ограниченный охват</Badge></div>
 <div className={styles.verdictGrid}>
 <div aria-live="polite">
 <h2 className={styles.verdictTitle}>{currentHeadline}</h2>
 {liveData&&<p className={styles.muted}>Свежая выборка · {stamp(liveData.checked_at)}: {localChecked} настроенных публичных каналов; {globalChecked?"глобальная бесплатная выборка проверена":"глобальная проверка не подтверждена"}. Точных ссылок: {liveHits}. {contextual>0?("Совпадений по тикеру: "+contextual+" (не доказательство mint)."):""} {liveData.from_cache?"Результат из ограниченного кэша.":""}</p>}
 {story.length>0&&<p className={styles.small}>Отдельно: исторические сохранённые доказательства (не свежая проверка).</p>}
 <NoteList items={story}/>
 {hasEvidence&&!confirmed&&<p className={styles.muted}>Получено {observed.length} уникальных публичных точных ссылок из доступных источников. Без подтверждённого досье нельзя судить о качестве источника, оригинальности или исторической результативности.</p>}
 {!hasEvidence&&<p className={styles.muted}>Пустая или недоступная выборка не означает отсутствия интереса во всём Telegram. Сначала оцениваем покрытие, затем делаем выводы.</p>}
 <p className={styles.small}>Хронология — не причинность. Анализ не является рекомендацией купить токен.</p>
 </div>
 <div className={styles.kpiGridCompact}>
 <Kpi label="Первый явный колл" value={first?stamp(first):"—"} note="Первый в архивной выборке"/>
 <Kpi label="Каналы архива досье" value={confirmed||data?.status==="empty"?count(data?.coverage.channels):"—"} note="Не полный охват"/>
 <Kpi label="Явные коллы" value={confirmed||data?.status==="empty"?count(data?.coverage.explicitCalls)+" / "+count(data?.coverage.posts):"—"} note="Из постов архива досье"/>
 <Kpi label="Координация (эвристика)" value={data?.token.coordinationRisk!=null?count(data.token.coordinationRisk)+" / 100":"—"} note="Не вероятность сговора"/>
 </div></div>
 <NoteList items={data?.token.limitations??[]}/>
 <TelegramLivePublicPanel mint={mint} source={live}/>
 </section>
 <ChannelCards channels={channels} active={focused?.handle??null} panelId={panelId} onSelect={handle=>setSelected(prev=>prev===handle?null:handle)}/>
 {focused&&<ChannelDetails key={focused.handle} channel={focused} id={panelId} onClose={()=>{const target=panelId+"-"+focused.handle.slice(1);setSelected(null);requestAnimationFrame(()=>document.getElementById(target)?.focus());}}/>}
 <div className={styles.rowGrid}>
 <section className={styles.panel}>
 <SectionHeading kicker="КОНТЕКСТ ТОКЕНА" title="Кто начал волну?"/>
 <p className={styles.small}>Сопоставляем публичные сообщения, архивные точные адреса X и подтверждённые сделки. Разница во времени не доказывает влияния.</p>
 {timeline.length?<ol className={styles.timeline}>{nearby.map(e=><li key={e.href}><span className={styles.small}>{stamp(e.at)}</span><b>{e.label}</b><EvidenceLink url={e.href}>↗</EvidenceLink></li>)}</ol>:<p className={styles.muted}>Недостаточно подтверждённых событий для хронологии.</p>}
 <PriceSamplesChart windows={prices}/>
 <div className={styles.kpiGridCompact}>
 {[5,15,60].map(minutesValue=>{const w=prices.find(v=>v.minutes===minutesValue);return <Kpi key={minutesValue} label={"Около +"+minutesValue+" мин"} value={w?<span className={signedTone(w.returnPct)}>{pct(w.returnPct,true)}</span>:"—"} note={w?<span>{quoteLabel(w.quoteMint)} · сравнение наблюдений <EvidenceLink url={w.baselineHref}>до ↗</EvidenceLink> <EvidenceLink url={w.observedHref}>после ↗</EvidenceLink></span>:"Нет пары подтверждённых свопов"}/>;})}
 </div>
 <p className={styles.small}>База — своп ≤5 мин до явного колла; второе наблюдение не позже 1 мин после целевого момента, в той же котировке. Это не полное ценовое окно и не фактический PnL.</p>
 <Disclosure title={"Хронология · "+timeline.length+" наблюдаемых событий"} tag="trade.analysis.telegram-timeline-table">
 <div className={styles.tableWrap}><table><caption className={styles.sr}>Сохранённые публичные и on-chain наблюдения</caption><thead><tr><th>Время UTC</th><th>Событие</th><th>Доказательство</th></tr></thead><tbody>{timeline.map(e=><tr key={e.href}><td>{stamp(e.at)}</td><td>{e.label}</td><td><EvidenceLink url={e.href}>Открыть ↗</EvidenceLink></td></tr>)}</tbody></table></div></Disclosure>
 </section>
 <section className={styles.panel}>
 <SectionHeading kicker="НАРРАТИВЫ И АРГУМЕНТЫ" title="Что обсуждают каналы"/>
 {data?.token.narratives.length?<div className={styles.narratives}>{data.token.narratives.map(r=><div key={r.label} className={styles.inner}><div className={styles.heading}><b>{r.label}</b><Badge>{r.posts} постов · {r.channels} каналов</Badge></div><EvidenceLinks urls={r.evidence}/></div>)}</div>:<p className={styles.muted}>В доступной выборке нет пригодных лексических категорий. Нарратив и тональность не установлены.</p>}
 <p className={styles.small}>Классификация по сохранённому тексту точных публичных упоминаний; не факт о проекте и не AI-анализ тональности.</p>
 {observed.some(p=>p.excerpt)&&<PublicRows rows={observed.filter(p=>p.excerpt).slice(0,4)}/>}
 <div className={styles.separator}/>
 <SectionHeading kicker="КООРДИНАЦИЯ · FOMO" title="Копипаст, пересылки и связи"/>
 <div className={styles.kpiGridCompact}><Kpi label="Независимые источники" value={count(data?.token.independentEstimate)} note="Отсутствие сходства не доказывает независимость"/><Kpi label="Набл. связи" value={confirmed?count(data?.edges.length):"—"} note="Только зафиксированные признаки"/></div>
 {data?.edges.length?<ul className={styles.edges}>{data.edges.map((edge,i)=><li key={edge.from+edge.to+edge.kind+i}><div className={styles.edge}><span>{edge.from}</span><span aria-hidden="true">→</span><span>{edge.to}</span></div><p className={styles.small}>{edge.kind==="forward_observed"?"Зафиксированная пересылка":"Сходство текста (эвристика)"} · {minutes(edge.minutes)}{edge.similarity!==null?" · сходство "+rate(edge.similarity):""} <EvidenceLinks urls={edge.evidence}/></p></li>)}</ul>:<p className={styles.muted}>Нет достаточных наблюдений для графа. Это не доказывает отсутствия координации.</p>}
 <p className={styles.small}>Ни оплата продвижения, ни общий владелец, ни искусственный разгон по одному совпадению не установлены.</p>
 </section>
 </div>
 <SourceCoverage {...props}/>
 <section className={styles.panel}>
 <SectionHeading kicker="ДОКАЗАТЕЛЬСТВА И ПАРАМЕТРЫ" title="Полная наблюдаемая выборка" extra={<Badge>Раскрыть по необходимости</Badge>}/>
 <Disclosure title={"Все публичные ссылки · "+observed.length} tag="trade.analysis.telegram-public-posts"><PublicRows rows={observed}/></Disclosure>
 <Disclosure title="Исторические профили каналов" note="Только ранее полученные результаты" tag="trade.analysis.telegram-channel-table">
 <div className={styles.tableWrap}><table><caption className={styles.sr}>Все доступные профили каналов</caption><thead><tr><th>Канал</th><th>Роль</th><th>Уникальные mint / оценено</th><th>Рост / rug</th><th>Медиана опережения</th></tr></thead><tbody>{channels.map(c=><tr key={c.handle}><th scope="row">{c.handle}</th><td>{roleText(c.record)}</td><td>{c.record?.history?count(c.record.history.uniqueMints)+" / "+count(c.record.history.evaluated):"—"}</td><td>{c.record?.history?rate(c.record.history.winRate)+" / "+rate(c.record.history.rugRate):"—"}</td><td>{minutes(c.record?.history?.medianLeadMinutes)}</td></tr>)}</tbody></table></div>
 {channels.length===0&&<p className={styles.small}>Нет доступных профилей.</p>}
 </Disclosure>
 <Disclosure title="28 параметров Telegram и дополнительные поля реестра" tag="trade.analysis.telegram-feature-table"><FeatureTable data={data} history={focused?.record?.history??null}/></Disclosure>
 </section>
 <p className={styles.small}>Показаны только сохранённые публичные данные с наблюдаемым происхождением. Никаких скрытых запросов, AI-вызовов или обхода ограничений источников. Все времена UTC.</p>
 </div>;
}

