"use client";
import {useCallback,useEffect,useMemo,useRef,useState,type KeyboardEvent,type ReactNode} from "react";
import type { AnalysisData } from "./page";
import type { UnifiedKolResponse } from "@/lib/trade/unified-source-loaders";
import {buildWalletEvidence,coBuyCount,displayAmount,displaySigned,displayTimeMs,quoteLabel,shortAddress,validAddress,walletBalance,walletEstimatedPnl,type WalletEvidence,type WalletProfile,type QuoteFlow} from "@/lib/trade/blockchain-profile-model";
import {readDevDossier} from "@/lib/trade/dev-dossier-ui";
import DevDossierPanel,{Badge,EvidenceLink,Kpi,type DossierState} from "./DevDossierPanel";
import styles from "./blockchain-workspace.module.css";

type SubTab="profiles"|"dev"|"holders"|"trades"|"method";
const NAV: {id:SubTab;label:string}[]=[{id:"profiles",label:"Профили кошельков"},{id:"dev",label:"DEV · досье"},{id:"holders",label:"Держатели и связи"},{id:"trades",label:"Транзакции"},{id:"method",label:"Данные и методика"}];
type ProfileFilter="all"|"kol"|"dev"|"smart"|"buys"|"sells";
const FILTERS:{id:ProfileFilter;label:string}[]=[{id:"all",label:"Выделенные"},{id:"kol",label:"KOL / Инфлюенсеры"},{id:"dev",label:"DEV"},{id:"smart",label:"Smart Money"},{id:"buys",label:"Покупатели"},{id:"sells",label:"Продавцы"}];
function fits(p:WalletProfile,f:ProfileFilter){return f==="all"||f==="kol"&&p.kol||f==="dev"&&p.creator!==null||f==="smart"&&p.smart||f==="buys"&&p.buys>0||f==="sells"&&p.sells>0;}
const color=(n:number)=>n>0?styles.up:n<0?styles.down:styles.sub;
const seconds=(v:number)=>displayTimeMs(v*1000);
function role(p:WalletProfile){
 return p.creator==="verified"?"Создатель токена":p.creator?"Кандидат DEV":p.kol?"Профиль KOL":p.smart?"Smart Money":"Участник сделок";
}
function why(p:WalletProfile){
 if(p.creator==="verified")return "Роль создателя подтверждена источником.";
 if(p.creator)return "Кандидат DEV; создание токена не доказано.";
 if(p.kol||p.smart)return "Метка GMGN + наблюдаемая активность. Репутация не доказана.";
 if(p.buys&&p.sells)return "Найдены покупки и продажи в выборке.";
 if(p.buys>1)return "Наблюдались повторные покупки.";
 if(p.sells>1)return "Наблюдались повторные продажи.";
 return "Отдельная наблюдаемая операция.";
}
function QuoteRows({quotes}:{quotes:QuoteFlow[]}){
 return <>{quotes.map(q=><div className={styles.tiny} key={q.quoteMint} title={q.quoteMint}>{quoteLabel(q.quoteMint)}: куплено {displayAmount(q.purchases)} · продано {displayAmount(q.sales)}</div>)}</>;
}
function RoleBadges({p}:{p:WalletProfile}){
 return <div className={styles.row}>
 {p.creator&&<Badge tone={p.creator==="verified"?"good":"warn"}>{p.creator==="verified"?"DEV · подтверждён":"DEV · не подтверждён"}</Badge>}
 {p.kol&&<Badge tone="warn">KOL · GMGN{p.providerStale?" (устар./частично)":""}</Badge>}
 {p.smart&&<Badge tone="warn">Smart Money · GMGN{p.providerStale?" (устар./частично)":""}</Badge>}
 {!p.creator&&!p.kol&&!p.smart&&<Badge>Роль не установлена</Badge>}
 </div>;
}
function ReceiptList({p}:{p:WalletProfile}){
 const [expanded,setExpanded]=useState(false);
 const sorted=useMemo(()=>[...p.trades].reverse(),[p.trades]);
 return <><div className={styles.split}><h3>Доказательства сделок</h3><Badge>{p.trades.length} записей</Badge></div><div className={styles.receiptList}>{sorted.slice(0,expanded?Math.min(sorted.length,200):8).map(t=><div className={styles.receipt} key={t.signature}>
 <b className={t.side==="buy"?styles.up:styles.down}>{t.side==="buy"?"BUY":"SELL"}</b><div title={(t.baseRaw??"")+" / "+(t.quoteRaw??"")}><div>{displayAmount(t.baseAmount)} ток. · {displayAmount(t.quoteAmount)} {quoteLabel(t.quoteMint)}</div><span className={styles.tiny}>{seconds(t.timestamp)}{t.slot!==null?" · slot "+t.slot:""} · {t.evidence==="pump_settlement"?"Pump settlement":"Legacy выборка"}</span><div className={styles.tiny}>Цена {displayAmount(t.priceInQuote,12)} {quoteLabel(t.quoteMint)}/ток.</div></div><EvidenceLink reference={t.signature}/></div>)}</div>
 {sorted.length>8&&<button type="button" className={styles.button} aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>{expanded?"Свернуть":"Показать ещё (до 200)"}</button>}
 {expanded&&sorted.length>200&&<p className={styles.tiny}>Показано 200 записей из наблюдаемой выборки.</p>}</>;
}
function Dossier({p}:{p:WalletProfile}){
 const pnl=walletEstimatedPnl(p.wallet),balance=walletBalance(p.wallet),proximity=coBuyCount(p.wallet);
 return <section className={styles.panel} data-tag="trade.analysis.wallet-dossier">
 <div className={styles.panelHead}><div><div className={styles.headline}>ДОСЬЕ УЧАСТНИКА</div><h2>{role(p)}</h2><a className={styles.mono} href={"https://solscan.io/account/"+p.address} target="_blank" rel="noopener noreferrer" title={p.address}>{p.address}</a></div></div>
 <RoleBadges p={p}/>
 {p.providerUsername&&<p className={styles.sub} style={{marginTop:8}}>X: <a href={"https://x.com/"+p.providerUsername} target="_blank" rel="noopener noreferrer">@{p.providerUsername}</a> · метка GMGN, связь профиля и контроля кошелька не доказана.</p>}
 {p.conflictingNames&&<p className={styles.note}>У провайдера противоречивые имена X. Личность не установлена.</p>}
 {p.creator==="verified"&&<p className={styles.sub}>Основание DEV: <EvidenceLink reference={p.creatorReference}/></p>}
 <div className={styles.heroDelta}><p className={styles.sub}>Δ токенов в наблюдаемых свопах</p><strong className={color(p.tokenDelta)}>{displaySigned(p.tokenDelta)} ток.</strong><p>{p.buys} BUY / {p.sells} SELL</p><QuoteRows quotes={p.quotes}/></div>
 <dl className={styles.dossierFacts}>
 <div className={styles.fact}><dt>Оценка PnL · FIFO</dt><dd>{pnl?displaySigned(pnl.sol)+" SOL ("+displaySigned(pnl.percent,2)+"%)":"Не рассчитан / неполная история"}</dd></div>
 <div className={styles.fact}><dt>Подтверждённый SOL-баланс</dt><dd>{balance===null?"Неизвестен":displayAmount(balance)+" SOL"}</dd></div>
 <div className={styles.fact}><dt>Первая наблюдаемая сделка</dt><dd>{seconds(p.firstAt)}</dd></div>
 <div className={styles.fact}><dt>Последняя наблюдаемая сделка</dt><dd>{seconds(p.lastAt)}</dd></div>
 <div className={styles.fact}><dt>Возраст кошелька в сети</dt><dd>{p.wallet?.freshnessVerified===true&&typeof p.wallet.firstSeenGlobal==="number"?seconds(p.wallet.firstSeenGlobal):"Не проверен"}</dd></div>
 <div className={styles.fact}><dt>Репутация / полная история</dt><dd>Не подтверждены</dd></div>
 </dl>
 {proximity!==null&&proximity>0&&<p className={styles.note}>Близкие покупки (30 с): {proximity}. Это не связь финансирования или общего владельца.</p>}
 {p.wallet?.isWashTrader&&<div className={styles.note}>Эвристический сигнал wash-паттерна, не доказанное нарушение. {(p.wallet.washReasons??[]).slice(0,5).join("; ")}</div>}
 <ReceiptList key={p.address} p={p}/>
 <p className={styles.tiny} style={{marginTop:8}}>Δ токенов не является остатком. Даже доступный token-local FIFO с переоценкой не доказывает глобальную реализованную прибыль.</p></section>;
}
function ParticipantsTable({profiles,selected,onSelect}:{profiles:WalletProfile[];selected:string|null;onSelect:(k:string)=>void}){
 const [query,setQuery]=useState(""),[quote,setQuote]=useState("all"),[page,setPage]=useState(0);
 const uniqueQuotes=useMemo(()=>[...new Set(profiles.flatMap(p=>p.quotes.map(q=>q.quoteMint)))],[profiles]);
 const filtered=useMemo(()=>profiles.filter(p=>(!query||p.address.includes(query.trim()))&&(quote==="all"||p.quotes.some(q=>q.quoteMint===quote))).sort((a,b)=>Math.abs(b.tokenDelta)-Math.abs(a.tokenDelta)),[profiles,quote,query]);
 const pages=Math.max(1,Math.ceil(filtered.length/50)),safePage=Math.min(page,pages-1);
 return <details className={styles.details} data-tag="trade.analysis.wallet-table"><summary><span>Все участники: таблица {profiles.length} кошельков<span className={styles.tiny} style={{display:"block",fontWeight:400}}>Полная наблюдаемая выборка · без нового запроса</span></span></summary>
 <div className={styles.detailsBody}><div className={styles.toolbar}><label>Адрес <input aria-label="Поиск по адресу кошелька" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}} placeholder="Часть адреса"/></label><label>Котировка <select aria-label="Котировка кошелька" value={quote} onChange={e=>{setQuote(e.target.value);setPage(0);}}><option value="all">Все валюты</option>{uniqueQuotes.map(q=><option key={q} value={q}>{quoteLabel(q)}</option>)}</select></label><Badge>{filtered.length} совпадений</Badge></div>
 <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Адрес</th><th>BUY / SELL</th><th>Δ токенов</th><th>Котировки</th><th>Оценка PnL</th><th>Наблюдение</th></tr></thead><tbody>
 {filtered.slice(safePage*50,(safePage+1)*50).map(p=>{const pnl=walletEstimatedPnl(p.wallet);return <tr key={p.address} data-selected={selected===p.address}><td><button type="button" title={p.address} onClick={()=>onSelect(p.address)}>{shortAddress(p.address)}</button><span className={styles.micro}>{seconds(p.firstAt)} – {seconds(p.lastAt)}</span></td><td>{p.buys} / {p.sells}</td><td className={color(p.tokenDelta)}>{displaySigned(p.tokenDelta)}</td><td><QuoteRows quotes={p.quotes}/></td><td>{pnl?displaySigned(pnl.sol)+" SOL (оценка)":"—"}</td><td>{role(p)}<span className={styles.micro}>{p.trades.length} записей</span></td></tr>;})}
 </tbody></table></div>{filtered.length===0&&<p className={styles.empty}>Нет участников по выбранному фильтру в выборке.</p>}
 {pages>1&&<div className={styles.toolbar}><button type="button" onClick={()=>setPage(Math.max(0,safePage-1))} disabled={safePage===0}>Назад</button><span>{safePage+1} / {pages}</span><button type="button" disabled={safePage>=pages-1} onClick={()=>setPage(safePage+1)}>Далее</button></div>}</div></details>;
}
function ProfilePanel({evidence}:{evidence:WalletEvidence}){
 const [filter,setFilter]=useState<ProfileFilter>("all"),[selected,setSelected]=useState<string|null>(null),[more,setMore]=useState(false);
 const filtered=evidence.profiles.filter(p=>fits(p,filter)),p=evidence.profiles.find(p=>p.address===selected)??filtered[0]??null;
 const visible=filtered.slice(0,more?12:3);
 const select=(address:string)=>{setSelected(address);};
 return <div className={styles.section}>
 <div className={styles.profileGrid}><section className={styles.panel+" "+styles.profileList}>
 <div className={styles.panelHead}><div><h2>Кто стоит за сделками</h2><p className={styles.sub}>Важные участники и доказательства, а не только список адресов</p></div><Badge>{visible.length} / {filtered.length}</Badge></div>
 <div className={styles.filters}>{FILTERS.map(f=><button type="button" key={f.id} aria-pressed={filter===f.id} onClick={()=>{setFilter(f.id);setSelected(null);setMore(false);}}>{f.label}</button>)}</div>
 {visible.length===0?<p className={styles.empty} style={{margin:12}}>Нет наблюдаемых участников в этой выборке. Это не отсутствие активности на рынке.</p>:visible.map(w=><button type="button" key={w.address} className={styles.profileButton} aria-pressed={p?.address===w.address} onClick={()=>select(w.address)} data-tag="trade.analysis.wallet-profile"><div className={styles.profileIdentity}><span className={styles.avatar}>{w.creator?"D":w.kol?"K":w.smart?"S":"W"}</span><div className={styles.meta}><h3>{role(w)}</h3><span className={styles.mono} title={w.address}>{shortAddress(w.address)}{w.providerUsername?" · @"+w.providerUsername:""}</span><RoleBadges p={w}/>{w.providerUsername&&<span className={styles.tiny}>X по данным GMGN; не доказательство владения</span>}</div></div><div className={styles.meta}><span className={styles.tiny}>ДВИЖЕНИЕ В ВЫБОРКЕ</span><span className={styles.delta+" "+color(w.tokenDelta)}>{displaySigned(w.tokenDelta)} ток.</span><span>{w.buys} BUY / {w.sells} SELL</span><QuoteRows quotes={w.quotes}/><span className={styles.tiny}>{seconds(w.firstAt)} → {seconds(w.lastAt)}</span></div><div className={styles.meta}><span className={styles.tiny}>ПОЧЕМУ ВЫДЕЛЕН</span><span>{why(w)}</span><span className={styles.accent}>{w.trades.length} записей · открыть ›</span></div></button>)}
 <div className={styles.footer}>{filtered.length>3&&<button type="button" className={styles.button} aria-expanded={more} onClick={()=>setMore(v=>!v)}>{more?"Свернуть профили":"Ещё профили (до 12)"}</button>}<p>Приоритет — подтверждённая роль, метка источника или значимая наблюдаемая активность. Остатки и полная репутация не выводятся из частичных сделок.</p></div></section>
 {p?<Dossier key={p.address} p={p}/>:<section className={styles.panel}><h2>Досье участника</h2><p className={styles.empty}>Нет адреса с наблюдаемыми сделками.</p></section>}</div>
 <ParticipantsTable profiles={evidence.profiles} selected={p?.address??null} onSelect={select}/></div>;
}
function CurrentDev({profile,creator}:{profile?:WalletProfile;creator?:NonNullable<DossierState["data"]>["creator"]}){
 const firstSell=creator?.evidence==="verified"&&typeof creator.createdAtMs==="number"?profile?.trades.find(t=>t.side==="sell"&&t.timestamp*1000>=creator.createdAtMs!):undefined;
 const minutes=firstSell&&typeof creator?.createdAtMs==="number"?(firstSell.timestamp*1000-creator.createdAtMs)/60000:null;
 return <section className={styles.panel}><div className={styles.headline}>ТЕКУЩИЙ ТОКЕН · DEV</div>{!profile?<><h2>Позиция не установлена</h2><p className={styles.sub}>Нет подтверждённого создателя с наблюдаемыми сделками в выборке. Это не значит, что DEV не торговал.</p></>:<>
 <div className={styles.heroDelta}><strong className={color(profile.tokenDelta)}>{displaySigned(profile.tokenDelta)} ток.</strong><p>{profile.buys} BUY / {profile.sells} SELL</p><QuoteRows quotes={profile.quotes}/></div>
 <p className={styles.sub}>Первая / последняя наблюдаемая сделка: {seconds(profile.firstAt)} / {seconds(profile.lastAt)}. Первая наблюдаемая продажа после подтверждённого создания: {minutes!==null?displayAmount(minutes,1)+" мин":"—"}. Это не обязательно первая продажа в истории. Фактический остаток, полный выход и прибыль неизвестны.</p></>}</section>;
}
export default function BlockchainWorkspace({mint,data,kol,loading,failed,holders,methods,results}:{mint:string;data:AnalysisData|null;kol:UnifiedKolResponse|null;loading:boolean;failed:boolean;holders:ReactNode;methods:ReactNode;results:ReactNode}){
 const [active,setActive]=useState<SubTab>("profiles");
 const [dossier,setDossier]=useState<DossierState>({phase:"idle",data:null});
 const pending=useRef<AbortController|null>(null),cache=useRef<NonNullable<DossierState["data"]>|null>(null);
 // The workspace is keyed by mint in UnifiedAnalysisPanels. Abandon a previous request
 // on unmount, and guard against response races. No request on initial mount/main Analyze.
 useEffect(()=>()=>{pending.current?.abort();pending.current=null;},[]);
 const read=useCallback(async()=>{
   if(!validAddress(mint)||pending.current)return;
   const ctrl=new AbortController();pending.current=ctrl;setDossier({phase:"loading",data:cache.current});
   try{const value=await readDevDossier(mint,ctrl.signal);if(!ctrl.signal.aborted&&pending.current===ctrl){cache.current=value;setDossier({phase:"ready",data:value});}}
   catch(e){if(!ctrl.signal.aborted&&pending.current===ctrl)setDossier({phase:cache.current?"ready":"error",data:cache.current,error:e instanceof Error?e.message:"archive_unavailable"});}
   finally{if(pending.current===ctrl)pending.current=null;}
 },[mint]);
 function selectView(tab:SubTab){setActive(tab);if(tab==="dev"&&dossier.phase==="idle")void read();}
 function tabKey(e:KeyboardEvent<HTMLButtonElement>,i:number){if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;e.preventDefault();const n=e.key==="Home"?0:e.key==="End"?NAV.length-1:(i+(e.key==="ArrowRight"?1:-1)+NAV.length)%NAV.length;selectView(NAV[n].id);e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('[data-tab='+NAV[n].id+']')?.focus();}
 const evidence=useMemo(()=>buildWalletEvidence(data,kol,dossier.data?.creator),[data,kol,dossier.data]);
 const coverage=data?.previewCoverage, stateText=loading?"Загрузка…":failed?"Последний запрос не завершён":data?"Получена выборка":"Запустите общий анализ";
 const currentCreator=evidence.profiles.find(p=>p.creator==="verified");
 const buys=evidence.profiles.reduce((n,r)=>n+r.buys,0),sells=evidence.profiles.reduce((n,r)=>n+r.sells,0);
 return <div className={styles.shell} data-tag="trade.analysis.tab.blockchain"><section className={styles.panel+" "+styles.coverage}><div className={styles.split}><div className={styles.row}><h2>Границы выборки</h2><Badge tone="warn">{stateText}</Badge><Badge>{coverage?"Helius · частичный охват":"Архив / legacy"}</Badge></div><span className={styles.tiny}>{data&&seconds(data.fetchedAt/1000)}</span></div>
 {coverage?<><div className={styles.coverageMeter} aria-label="Доля подтверждённых свопов в прочитанных записях"><span style={{width:Math.max(0,Math.min(100,coverage.recordsRead>0?100*evidence.swapCount/coverage.recordsRead:0))+"%"}}/></div><div className={styles.split}><span><b>{coverage.recordsRead}</b> записей адреса → <b className={styles.up}>{evidence.swapCount}</b> {evidence.proofMode==="settlement"?"подтверждённых свопов":"наблюдаемых SOL-сделок (legacy)"}</span><Badge tone="warn">{coverage.hasMore?"Есть следующая страница":"Другие площадки не исключены"}</Badge></div><p className={styles.tiny}>{coverage.sampleStart!==null?seconds(coverage.sampleStart):"—"} — {coverage.sampleEnd!==null?seconds(coverage.sampleEnd):"—"} · {coverage.unsupportedRows} без доказательства этим декодером · {coverage.malformedRows} некорректных записей · {coverage.cacheState==="hit"?"кэш":coverage.cacheState==="joined"?"совместный запрос":"снимок"}</p></>:<p className={styles.sub}>{data?"Наблюдаемая история SOL-операций. Источники и все площадки не обязательно покрыты; оценки legacy не равны подтверждённому settlement.":"Получите данные общей кнопкой «Анализировать»."}</p>}
 <p className={styles.sub}>Охват рынка неизвестен. Показаны только наблюдаемые сделки; {evidence.dropped>0?evidence.dropped+" повторных/некорректных/конфликтующих записей исключено. ":""}{" "}Не является расчётом доходности или глобального остатка.</p></section>
 <div className={styles.kpis}><Kpi label="Участники выборки" value={data?evidence.profiles.length:"—"} note={data?evidence.swapCount+" валидных отображаемых операций":"Нет данных"}/><Kpi label="Покупки / продажи" value={data?<><span className={styles.up}>{buys}</span> / <span className={styles.down}>{sells}</span></>:"—"} note="В наблюдаемых операциях"/>{evidence.quotes.slice(0,8).map(q=><Kpi key={q.quoteMint} label={"Покупки − продажи ("+quoteLabel(q.quoteMint)+")"} value={<span className={color(q.purchases-q.sales)}>{displaySigned(q.purchases-q.sales)} {quoteLabel(q.quoteMint)}</span>} note="В этой котировке; не PnL"/>)}</div>
 {evidence.quotes.length>8&&<details className={styles.details}><summary>Другие котировки</summary><div className={styles.detailsBody}><QuoteRows quotes={evidence.quotes.slice(8)}/></div></details>}
 <nav className={styles.tabs} role="tablist" aria-label="Подразделы блокчейна">{NAV.map((t,i)=><button type="button" id={"chain-tab-"+t.id} role="tab" data-tab={t.id} key={t.id} aria-selected={active===t.id} aria-controls={"chain-panel-"+t.id} tabIndex={active===t.id?0:-1} onClick={()=>selectView(t.id)} onKeyDown={e=>tabKey(e,i)}>{t.label}</button>)}</nav>
 <section role="tabpanel" id={"chain-panel-"+active} aria-labelledby={"chain-tab-"+active} className={styles.section}>
 {active==="profiles"&&<ProfilePanel evidence={evidence}/>}
 {active==="dev"&&<DevDossierPanel state={dossier} onRead={()=>void read()} current={<CurrentDev profile={currentCreator} creator={dossier.data?.creator}/>}/>}
 {active==="holders"&&<>{holders}<section className={styles.panel}><h2>DEV и возможные связи</h2><p className={styles.sub}>DEV-роль только по отдельному доказательству из досье. Временная близость и похожие размеры не доказывают владение или атомарный bundle.</p>{data?.bundles?.length?data.bundles.slice(0,12).map(b=><div key={b.id} className={styles.separator}><Badge tone="warn">Эвристическая группа</Badge> {b.size} адресов · {displayAmount(b.totalVolumeSol)} SOL<br/><span className={styles.tiny}>{b.wallets.slice(0,6).map(shortAddress).join(" · ")}</span></div>):<p className={styles.empty}>Нет данных для определения групп; это не подтверждает их отсутствие.</p>}</section></>}
 {active==="trades"&&<div data-tag="trade.analysis.chain-details">{results??<p className={styles.empty}>Нет подтверждённой выборки для просмотра транзакций.</p>}</div>}
 {active==="method"&&<>{methods}</>}
 </section></div>;
}
