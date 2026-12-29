"use client";
import {useMemo,useState, type KeyboardEvent, type ReactNode} from "react";
import type {DevDossier,DevGroup,DevStats,DevCounts,DevEvent,DevLaunch} from "@/lib/trade/dev-dossier";
import {displayAmount,displaySigned,displayTimeMs,shortAddress,validSignature} from "@/lib/trade/blockchain-profile-model";
import styles from "./blockchain-workspace.module.css";
import {activeCoverageLabel} from "@/lib/trade/dev-dossier-ui";

export function Badge({children,tone}:{children:ReactNode;tone?:"good"|"warn"|"bad"}){return <span className={styles.badge} data-tone={tone}>{children}</span>;}
export function Kpi({label,value,note}:{label:string;value:ReactNode;note:string}){return <div className={styles.kpi}><dl><dt>{label}</dt><dd>{value}</dd></dl><p>{note}</p></div>;}
export const pct=(v:number|null|undefined)=>typeof v==="number"&&Number.isFinite(v)?displaySigned(v,2)+"%":"—";
const usd=(v:number|null|undefined)=>typeof v==="number"&&Number.isFinite(v)?"$"+displayAmount(v,2):"—";
const tone=(v:number|null|undefined)=>typeof v==="number"&&Number.isFinite(v)?v>0?styles.up:v<0?styles.down:styles.sub:styles.sub;
const stat=(s:DevStats,formatter:(v:number|null)=>string)=>s.n>=5?formatter(s.median):"—";
const statNote=(s:DevStats)=>"n="+s.n+(s.n<5?" · мало данных":"");
const truth=(v:boolean|null)=>v===true?"Да":v===false?"Нет (наблюдалось)":"Неизвестно";
const rate=(c:DevCounts,total=c.known)=>c.known?c.yes+"/"+total:"—";
const rateNote=(c:DevCounts,total:number)=>c.known?c.known<total?("Неизвестны "+Math.max(0,total-c.known)+" из "+total+" · не доля всей группы"):(displayAmount(100*c.yes/c.known,1)+"% всей покрытой группы"):"Нет подтверждения";
const role={verified:"Создатель подтверждён",observed:"Наблюдаемый источник",heuristic:"Возможный создатель",unknown:"Создатель не проверен"} as const;
const themes:Record<string,string>={ai_agent:"AI Agent",cat:"Кошки",dog:"Собаки",frog:"Frog / Pepe",politics_us:"Политика США",gaming:"Gaming",defi:"DeFi",celebrity:"Знаменитости",animal_meme:"Мемы животных",unknown:"Без темы",other:"Другие"};
const cohort:Record<string,string>={growth:"Рост ≥20%",middle:"Промежуток",decline:"Падение ≤−20%"};
const eventName:Record<DevEvent["kind"],string>={create:"Создан токен",sell:"Наблюдалась продажа DEV",migration:"Миграция",narrative:"Наблюдаемое упоминание / тема",price1h:"Ценовой результат через 1 ч",price24h:"Ценовой результат через 24 ч",funding:"Наблюдался перевод средств"};

export function EvidenceLink({reference}:{reference:string|null|undefined}){
 if(!reference)return <span className={styles.tiny}>Подпись / ссылка не сохранена</span>;
 const safe = validSignature(reference) ? "https://solscan.io/tx/"+reference :
  /^https:\/\/x\.com\/i\/web\/status\/[0-9]{1,24}$/.test(reference) || /^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}\/[0-9]{1,16}$/.test(reference) ? reference : null;
 return safe?<a className={styles.mono} href={safe} target="_blank" rel="noopener noreferrer" title={reference}>{shortAddress(reference)}</a>:
  <span className={styles.mono} title={reference}>{shortAddress(reference)}</span>;
}

function groupValue(g:DevGroup|undefined){
 return g && g.returns24h.n>=5 && g.strength!=="insufficient"?g.returns24h.median:null;
}
function GroupTable({groups}:{groups:DevGroup[]}) {
 return <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Тема</th><th>Известно / всего</th><th>Рост ≥20%</th><th>Медиана +24 ч</th></tr></thead><tbody>
  {groups.map(g=><tr key={g.key}><td><strong>{themes[g.key]??g.key}</strong><span className={styles.micro}>{g.strength==="insufficient"?"Малая выборка":g.strength==="descriptive"?"Описательно":"Расширенная выборка"}</span></td><td>{g.known24h}/{g.total}</td><td>{g.known24h?g.up+"/"+g.known24h:"—"}</td><td className={tone(groupValue(g))}>{pct(groupValue(g))}<span className={styles.micro}>n={g.returns24h.n}{g.riseInterval95Pct&&" · 95% ДИ доли роста: "+displayAmount(g.riseInterval95Pct[0],1)+"–"+displayAmount(g.riseInterval95Pct[1],1)+"%"}</span></td></tr>)}
 </tbody></table></div>;
}
function Heatmap({bins}:{bins:DevDossier["timeBins"]}){
 const days=[1,2,3,4,5,6,0], labels=["Пн","Вт","Ср","Чт","Пт","Сб","Вс"],hours=[0,6,12,18];
 return <div className={styles.heat} role="table" aria-label="Доходность по дням недели и времени UTC">
 <span/><span>00–06</span><span>06–12</span><span>12–18</span><span>18–24</span>
 {days.map((day,i)=><div key={day} style={{display:"contents"}} role="row"><strong role="rowheader">{labels[i]}</strong>
 {hours.map(h=>{const b=bins.find(x=>x.weekdayUtc===day&&x.hourFromUtc===h),value=groupValue(b);return <div role="cell" key={h} className={styles.cell} data-tone={value!==null?value>0?"good":value<0?"bad":undefined:undefined} title={labels[i]+" "+h+":00 UTC"}><b>{pct(value)}</b><span className={styles.tiny}>{b?"n="+b.returns24h.n:"нет данных"}</span></div>;})}</div>)}
 </div>;
}
function Launches({launches, onSelect,selected}:{launches:DevLaunch[];onSelect:(mint:string)=>void;selected:string|null}){
 const [expanded,setExpanded]=useState(false);
 const sorted=useMemo(()=>[...launches].sort((a,b)=>(b.createdAtMs??-1)-(a.createdAtMs??-1)),[launches]);
 return <section className={styles.panel}><div className={styles.panelHead}><div><h2>История запусков DEV</h2><p className={styles.sub}>Подтверждённая и кандидатная история разделены. Текущий mint исключён сервером.</p></div><Badge>{launches.length} в архиве</Badge></div>
 {sorted.length===0?<p className={styles.empty}>Нет доступной истории. Это не означает, что предыдущих запусков не было.</p>:<div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Токен / mint</th><th>Создание UTC</th><th>Тема / источник</th><th>Набл. максимум MC</th><th>+1 ч</th><th>+24 ч</th><th>Миграция</th></tr></thead><tbody>
 {sorted.slice(0,expanded?Math.min(sorted.length,200):8).map(l=><tr key={l.mint} data-selected={l.mint===selected}><td><button type="button" onClick={()=>onSelect(l.mint)} title={l.mint}>{l.symbol??shortAddress(l.mint)}</button><span className={styles.micro}>{shortAddress(l.mint)} · {role[l.evidence]}</span></td>
 <td>{l.evidence==="verified"?displayTimeMs(l.createdAtMs):"—"}<span className={styles.micro}>{l.source??"Источник неизвестен"} · <EvidenceLink reference={l.reference}/></span></td><td>{l.narrative?themes[l.narrative]??l.narrative:"Без подтверждённой темы"}<span className={styles.micro}>{l.narrativeSource??"Источник неизвестен"}</span></td><td>{usd(l.observedPeakCapUsd)}</td><td className={tone(l.return1hPct)}>{pct(l.return1hPct)}</td><td className={tone(l.return24hPct)}>{pct(l.return24hPct)}</td><td>{truth(l.migrated)}</td></tr>)}
 </tbody></table></div>}
 {sorted.length>8&&<button type="button" className={styles.button} aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>{expanded?"Свернуть историю":"Показать больше ("+Math.min(sorted.length,200)+")"}</button>}
 {expanded&&sorted.length>200&&<p className={styles.sub}>Показано до 200 архивных строк; когорты рассчитаны сервером по доступной ограниченной истории.</p>}</section>;
}
function Cases({d,selected,onSelect}:{d:DevDossier;selected:string|null;onSelect:(mint:string)=>void}){
 const selectedLaunch=d.launches.find(x=>x.mint===selected);
 const selectedCase=d.cases.find(x=>x.mint===selected)??(!selectedLaunch?d.cases[0]:undefined);
 const l=selectedLaunch??d.launches.find(x=>x.mint===selectedCase?.mint);
 const events=useMemo(()=>[...(selectedCase?.events??[])].sort((a,b)=>a.atMs-b.atMs),[selectedCase]);
 const comparisons=["growth","decline"].flatMap(key=>{const c=d.cases.find(x=>x.outcome===key);const x=d.launches.find(l=>l.mint===c?.mint);return x?[x]:[];});
 return <div className={styles.two}><section className={styles.panel}><div className={styles.panelHead}><div><h2>Хронология предыдущего запуска</h2><p className={styles.sub}>Что наблюдалось сначала, до и после ценового результата</p></div><Badge tone="warn">Не причинность</Badge></div>
 {d.cases.length>0&&<div className={styles.toolbar}>{d.cases.slice(0,8).map(c=><button type="button" key={c.mint} aria-pressed={c.mint===selectedCase?.mint} onClick={()=>onSelect(c.mint)}>{cohort[c.outcome]} · {shortAddress(c.mint)}</button>)}</div>}
 {l&&<div className={styles.heroDelta}><div className={styles.split}><strong>{l.symbol??shortAddress(l.mint)}</strong><span>1 ч: <b className={tone(l.return1hPct)}>{pct(l.return1hPct)}</b> · 24 ч: <b className={tone(l.return24hPct)}>{pct(l.return24hPct)}</b></span></div><p className={styles.sub}>Наблюдаемый максимум MC: {usd(l.observedPeakCapUsd)} · миграция: {truth(l.migrated)}</p></div>}
 {events.length===0?<p className={styles.empty}>Нет достаточной хронологии для данного запуска.</p>:<div>{events.map((e,i)=><div className={styles.event} key={e.kind+":"+e.atMs+":"+i}><strong>{eventName[e.kind]}</strong><span className={styles.sub}>{displayTimeMs(e.atMs)} · {e.source}</span><EvidenceLink reference={e.reference}/></div>)}</div>}
 <p className={styles.note}>Временная последовательность не доказывает, что продажа, пост или ликвидность вызвали движение цены.</p></section>
 <section className={styles.panel}><h2>Сопоставление сценариев</h2>
 {comparisons.length===0?<p className={styles.empty}>Нет сопоставимых архивных исходов.</p>:comparisons.map(x=><div key={x.mint} className={styles.highlight} style={{marginTop:8}}><div className={styles.split}><strong>{x.symbol??shortAddress(x.mint)}</strong><strong className={tone(x.return24hPct)}>{pct(x.return24hPct)} · 24 ч</strong></div><p className={styles.sub}>Тема: {x.narrative?themes[x.narrative]??x.narrative:"неизвестна"} · первая наблюдаемая продажа: {x.firstObservedSellMinutes===null?"—":displayAmount(x.firstObservedSellMinutes,1)+" мин"} · начальная ликвидность: {usd(x.initialLiquidityUsd)}</p><button className={styles.button} type="button" onClick={()=>onSelect(x.mint)}>Разобрать события</button></div>)}
 <div className={styles.note} style={{marginTop:8}}><strong>Что ещё нужно:</strong> одинаковое покрытие первых 15 минут, цена и ликвидность в сравнимые окна, рыночный режим до запуска, реальные источники ранних сообщений и полный учёт позиции DEV.</div></section></div>;
}
export type DossierState={phase:"idle"|"loading"|"error"|"ready";data:DevDossier|null;error?:string};
export default function DevDossierPanel({state,onRead,current}:{state:DossierState;onRead:()=>void;current:ReactNode}){
 const [subTab,setSubTab]=useState<"finger"|"history">("finger"),[caseMint,setCaseMint]=useState<string|null>(null);
 const d=state.data;
 const compare=d?.behavior??[];
 const grow=compare.find(b=>b.key==="growth"),fall=compare.find(b=>b.key==="decline");
 const sellComparison=grow&&fall&&grow.earlySell.known>=5&&fall.earlySell.known>=5&&grow.earlySell.known===grow.total&&fall.earlySell.known===fall.total ? {grow:grow.earlySell,fall:fall.earlySell}:null;
 const activeCoverage=activeCoverageLabel(compare);
 function switchKey(e:KeyboardEvent<HTMLButtonElement>){if(["ArrowLeft","ArrowRight","Home","End"].includes(e.key)){e.preventDefault();const next=e.key==="Home"?"finger":e.key==="End"?"history":subTab==="finger"?"history":"finger";setSubTab(next);e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('[data-sub="'+next+'"]')?.focus();}}
 if(!d)return <section className={styles.panel}><div className={styles.panelHead}><div><h2>DEV · архивное досье</h2><p className={styles.sub}>История, нарративы, исходы и поведение из сохранённых данных. Без запуска нового RPC или AI.</p></div><button type="button" className={styles.button} onClick={onRead} disabled={state.phase==="loading"}>{state.phase==="loading"?"Читаю архив…":"Прочитать локальный архив"}</button></div>
 {state.phase==="error"?<p className={styles.note} role="alert">{state.error==="auth_required"?"Требуется активная сессия сайта.":"Локальный DEV-архив не вернул проверяемый ответ."} Нет подтверждённых данных; это не ноль.</p>:<p className={styles.empty}>{state.phase==="loading"?"Получаю ограниченную локальную выборку…":"Откройте сохранённое досье. Новый сбор не запускается."}</p>}{current}</section>;
 const c=d.coverage;
 return <div className={styles.section} data-tag="trade.analysis.dev-dossier">
 <section className={styles.panel}><div className={styles.panelHead}><div><div className={styles.row}><h2>Досье DEV</h2><Badge tone={d.creator.evidence==="verified"?"good":"warn"}>{role[d.creator.evidence]}</Badge><Badge>{d.status==="ready"?"Архивная выборка":d.status==="partial"?"Неполный архив":"Нет достаточных данных"}</Badge></div>
 <p className={styles.sub}>{d.creator.address?<a className={styles.mono} href={"https://solscan.io/account/"+d.creator.address} target="_blank" rel="noopener noreferrer">{d.creator.address}</a>:"Адрес не установлен"} · <EvidenceLink reference={d.creator.reference}/></p>
 <p className={styles.tiny}>Срез архива: {displayTimeMs(d.asOfMs)} · Последнее наблюдение: {displayTimeMs(c.latestObservationMs)}{d.cutoffMs!==undefined&&" · До "+displayTimeMs(d.cutoffMs)}</p>
 <p className={styles.tiny}>Подтверждённое создание: {d.creator.evidence==="verified"?displayTimeMs(d.creator.createdAtMs):"—"} · Первое наблюдение: {displayTimeMs(d.creator.observedAtMs)} · {d.creator.source??"Источник не установлен"}</p></div><button type="button" className={styles.button} onClick={onRead} disabled={state.phase==="loading"}>{state.phase==="loading"?"Читаю…":"Перечитать архив"}</button></div>
 <p className={styles.note}>{c.capped?"Ограничение выборки достигнуто; ":""}Текущий токен исключён из исторических исходов. {d.limits.find(x=>x.startsWith("Срез исходов")||x.startsWith("Время создания текущего mint"))??""} Метки и отсутствие наблюдений не доказывают репутацию или поведение вне окна. {state.error?"Последнее чтение не удалось; сохранён предыдущий архивный срез.":""}</p></section>
 <nav className={styles.subtabs} role="tablist" aria-label="Разделы досье DEV">{(["finger","history"] as const).map(x=><button key={x} id={"dev-"+x} role="tab" data-sub={x} aria-selected={subTab===x} aria-controls={"dev-panel-"+x} tabIndex={subTab===x?0:-1} type="button" onKeyDown={switchKey} onClick={()=>setSubTab(x)}>{x==="finger"?"Почерк DEV":"История · нарративы · время"}</button>)}</nav>
 {subTab==="finger"&&<section role="tabpanel" id="dev-panel-finger" aria-labelledby="dev-finger" className={styles.section}>
 <div className={styles.summaryHero}><section className={styles.panel}><div className={styles.headline}>ПОВТОРЯЕМЫЕ ДЕЙСТВИЯ</div><h2 style={{margin:"5px 0"}}>{sellComparison?"Продажи DEV в первые 15 минут: сравнение":"Недостаточно исходов для выводов о ранних продажах"}</h2>
 <p>{sellComparison?<>В группе роста ≥20% ранняя продажа наблюдалась в <b>{rate(sellComparison.grow)}</b>, в группе падения ≤−20% — в <b>{rate(sellComparison.fall)}</b>. Сопоставляем известные результаты +24 ч.</>:"Нужны подтверждённый создатель, время создания, покрытие первых 15 минут и одинаковые зрелые ценовые окна."}</p><p className={styles.sub} style={{marginTop:8}}>Описательная связь, не причина. Рыночный режим, ликвидность, темы и пропуски могут влиять на различие.</p></section>{current}</div>
 <div className={styles.kpis}><Kpi label="Запуски: подтверждены / кандидаты" value={c.verified+" / "+c.candidates} note={c.unverified+" кандидатов не подтверждены"} /><Kpi label="Интервал запусков" value={stat(d.cadenceHours,x=>x===null?"—":displayAmount(x,1)+" ч")} note={statNote(d.cadenceHours)} /><Kpi label="Активны после 24 ч" value={activeCoverage.value} note={activeCoverage.note}/><Kpi label="Повторные покупатели" value={d.recurringCoveredLaunches?d.recurringBuyers.length:"—"} note={d.recurringCoveredLaunches+" запусков с покрытием"} /></div>
 <section className={styles.panel}><div className={styles.panelHead}><div><h2>Поведение в разных исходах</h2><p className={styles.sub}>Фиксированный горизонт +24 ч; без оценки плохо/хорошо.</p></div><Badge>{c.known24h}/{c.mature24h} зрелых исходов известны</Badge></div>
 {compare.length===0?<p className={styles.empty}>Нет сопоставимых когорт.</p>:<div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Признак</th>{compare.map(b=><th key={b.key}>{cohort[b.key]}<span className={styles.micro}>{b.total} запусков</span></th>)}<th>Метод</th></tr></thead><tbody>
 <tr><td>Продажа DEV ≤15 мин</td>{compare.map(b=><td key={b.key}><b>{rate(b.earlySell,b.total)}</b><span className={styles.micro}>{rateNote(b.earlySell,b.total)}</span></td>)}<td>Проверенные первые 15 мин</td></tr>
 <tr><td>Первая наблюдаемая продажа</td>{compare.map(b=><td key={b.key}>{stat(b.firstSellMinutes,x=>x===null?"—":displayAmount(x,1)+" мин")}<span className={styles.micro}>{statNote(b.firstSellMinutes)}</span></td>)}<td>Из доступной истории сделок</td></tr>
 <tr><td>Начальная ликвидность</td>{compare.map(b=><td key={b.key}>{stat(b.initialLiquidityUsd,usd)}<span className={styles.micro}>{statNote(b.initialLiquidityUsd)}</span></td>)}<td>V3 · USD снимки; SOL отдельно требует доказательства</td></tr>
 <tr><td>Повторные покупатели</td>{compare.map(b=><td key={b.key}>{rate(b.recurringBuyer,b.total)}<span className={styles.micro}>{rateNote(b.recurringBuyer,b.total)}</span></td>)}<td>Совпадение адреса ≠ общий владелец</td></tr>
 <tr><td>Миграция</td>{compare.map(b=><td key={b.key}>{rate(b.migrated,b.total)}<span className={styles.micro}>{rateNote(b.migrated,b.total)}</span></td>)}<td>Только известные статусы</td></tr>
 </tbody></table></div>}<p className={styles.note}>{Math.max(0,c.verified-c.known24h)} подтверждённых запусков без известного +24 ч исхода не считаем «провальными». Медианы для n&lt;5 скрыты.</p></section>
 <div className={styles.three}><section className={styles.panel}><h2>Происхождение средств</h2>{d.funding.length===0?<p className={styles.sub}>Нет подтверждённых переводов до создания в доступном архиве.</p>:d.funding.slice(0,5).map(f=><div key={f.signature+f.mint} className={styles.separator}><span className={styles.mono}>{shortAddress(f.from)} → {shortAddress(f.to)}</span><p>{displayAmount(f.amountSol)} SOL · {displayTimeMs(f.atMs)}</p><p className={styles.tiny}>Mint {shortAddress(f.mint)} · <EvidenceLink reference={f.signature}/></p></div>)}<p className={styles.sub}>Перевод не доказывает общего владельца или все источники капитала.</p></section>
 <section className={styles.panel}><h2>Повторные покупатели</h2>{d.recurringBuyers.length===0?<p className={styles.sub}>Нет подтверждённых повторных покупателей в покрытом архиве.</p>:d.recurringBuyers.slice(0,8).map(w=><div key={w.wallet} className={styles.separator+" "+styles.split}><a href={"https://solscan.io/account/"+w.wallet} target="_blank" rel="noopener noreferrer" title={w.wallet}>{shortAddress(w.wallet)}</a><b>{w.launches} запусков</b></div>)}<p className={styles.sub}>Охват: {d.recurringCoveredLaunches} запусков. Это не доказанные бандлы.</p></section>
 <section className={styles.panel}><h2>Рыночный контекст</h2><div className={styles.separator+" "+styles.split}><span>Объём до старта</span><Badge tone={c.market==="available"?"good":"warn"}>{c.market==="available"?"Есть наблюдения":"Неизвестно"}</Badge></div><div className={styles.separator+" "+styles.split}><span>Нарративы с источником</span><b>{c.labeled}/{c.verified}</b></div><p className={styles.note}>Не использовать объём дня после запуска как более ранний фактор. Нужны данные, наблюдавшиеся до сравниваемого события.</p></section></div>
 <Cases d={d} selected={caseMint} onSelect={setCaseMint}/>
 </section>}
 {subTab==="history"&&<section role="tabpanel" id="dev-panel-history" aria-labelledby="dev-history" className={styles.section}>
 <div className={styles.kpis}><Kpi label="Подтверждённые запуски" value={c.verified+" / "+c.candidates} note={c.unverified+" не подтверждены"} /><Kpi label="Известные исходы +24 ч" value={c.known24h+" / "+c.mature24h} note="Среди зрелых окон" /><Kpi label="Рост через 24 ч" value={d.baseline.known24h?d.baseline.up+" / "+d.baseline.known24h:"—"} note="Рост ≥20% за 24 ч; не PnL" /><Kpi label="Медиана +24 ч" value={pct(groupValue(d.baseline))} note={statNote(d.baseline.returns24h)} /></div>
 <div className={styles.two}><section className={styles.panel}><div className={styles.panelHead}><div><h2>Какие нарративы росли</h2><p className={styles.sub}>Результаты через 24 ч. Неустановленная тема отдельно.</p></div><Badge tone={c.narratives==="available"?"good":"warn"}>{c.narratives==="available"?"Сохранённые метки":"Темы не подтверждены"}</Badge></div>{d.narratives.length?<GroupTable groups={d.narratives}/>:<p className={styles.empty}>Нет сопоставимых тем с известными исходами.</p>}<p className={styles.note}>Метка сообщения с точным mint — не доказательство причины роста. Сравнение только одинаковых горизонтов и наблюдавшихся до события меток.</p></section>
 <section className={styles.panel}><div className={styles.panelHead}><div><h2>День недели × время запуска</h2><p className={styles.sub}>UTC · медиана +24 ч, n = известных результатов</p></div><Badge>n ≥5 для медианы</Badge></div><Heatmap bins={d.timeBins}/><p className={styles.note}>Малые ячейки показывают только число доступных исходов. Это не рейтинг «лучшего времени» или прогноз.</p></section></div>
 <Launches launches={d.launches} onSelect={setCaseMint} selected={caseMint}/><Cases d={d} selected={caseMint} onSelect={setCaseMint}/>
 </section>}
 <section className={styles.panel}><div className={styles.panelHead}><div><h2>Достоверность: источники и пересмотр</h2><p className={styles.sub}>Админ-каталог: 36 wallet/creator, 34 token. Ядро 129: 6 chain и 14 cross-source с chain. Не число реально полученных полей.</p></div></div><div className={styles.three}><div className={styles.highlight}><Badge>Есть в коде</Badge><h3>DEV V2/V3, V3.4/V3.5</h3><ul className={styles.fieldList}><li>История, интервалы, ATH и миграция</li><li>Покрытие и фиксированные исходы</li><li>Повторные участники и доказательства</li></ul></div><div className={styles.highlight}><Badge>Рассчитано из архива</Badge><h3>Когорты и время</h3><ul className={styles.fieldList}><li>Ранняя продажа и время до неё при покрытии</li><li>Нарративы и временные группы</li><li>Доля известных исходов</li></ul></div><div className={styles.highlight}><Badge tone="warn">Нужны доказательства</Badge><h3>Полнота позиции</h3><ul className={styles.fieldList}><li>Глобальная прибыль и полный остаток</li><li>Рыночный режим и капитал DEV</li><li>Причинность движения цены</li></ul></div></div><p className={styles.note} style={{marginTop:8}}>Пересчитать вывод при появлении подтверждённого создания, переводов, ранней истории, сопоставимых цен/ликвидности или новых зрелых исходов.</p>
 <details className={styles.details} style={{marginTop:8}}><summary>Ограничения источника и методика</summary><div className={styles.detailsBody}>{d.limits.length?d.limits.map((x,i)=><p key={i} className={styles.sub}>{x}</p>):<p className={styles.sub}>Дополнительных сведений о покрытии нет.</p>}</div></details></section>
 </div>;
}
