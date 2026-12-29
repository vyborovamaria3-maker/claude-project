"use client";
import {useEffect,useId,useMemo,useRef,useState,type ReactNode} from "react";
import {Activity,ArrowDown,ArrowRight,ArrowUp,ChartCandlestick,Check,ChevronDown,ChevronUp,History,Layers,RotateCcw,Send,SlidersHorizontal,Users} from "lucide-react";
import {BLOCKS,STORAGE_KEY,changeLayout,defaultLayout,parseLayout,readLayout,writeLayout,type Block,type Change,type Layout} from "@/lib/trade/command-center-layout";
import {deeper,type ReadLine,type Synthesis} from "@/lib/trade/command-center-synthesis";
import {analysisReport,type Dossier} from "@/lib/trade/command-center-report";
import type {MarketFields} from "@/lib/trade/command-center-market";
import type {Finding} from "@/lib/trade/command-center-insights";
import {overviewModel,type Card,type Evidence,type SourceId} from "@/lib/trade/command-center-model";
import type {SourceSnapshot} from "@/lib/trade/unified-source-coordinator";
import type {UnifiedValues} from "@/lib/trade/unified-source-loaders";
import type {AnalysisTab} from "@/lib/trade/unified-analysis-state";
import type {AnalysisData} from "./page";
import styles from "./command-center.module.css";

const NAMES: Record<Block,string> = {chart:"График цены",blockchain:"Блокчейн",twitter:"X / Twitter",telegram:"Telegram",kols:"FOMO / Smart Money",timeline:"Лента событий"};
const KICKER: Record<Block,string> = {chart:"MARKET CHART",blockchain:"ON-CHAIN",twitter:"SOCIAL ARCHIVE",telegram:"PUBLIC CHANNELS",kols:"KOL INTELLIGENCE",timeline:"EVIDENCE"};
const ICONS={chart:ChartCandlestick,blockchain:Layers,twitter:Activity,telegram:Send,kols:Users,timeline:History};
const stamp = (n: number) => new Date(n).toLocaleString("ru-RU",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});
const getStorage = () => {try{return window.localStorage;}catch{return null;}};
function useLayout() {
  const [layout,setLayout]=useState<Layout|null>(null);
  const ref=useRef<Layout|null>(null);
  useEffect(()=>{
    const apply=(value:Layout)=>{ref.current=value;setLayout(value);};
    apply(readLayout(getStorage()));
    const sync=(e:StorageEvent)=>{if(e.storageArea===getStorage() && (e.key===STORAGE_KEY || e.key===null))apply(parseLayout(e.newValue));};
    window.addEventListener("storage",sync);return()=>window.removeEventListener("storage",sync);
  },[]);
  const update=(action:Change)=>{
    if(!ref.current)return;
    const next=changeLayout(ref.current,action);
    ref.current=next;setLayout(next);writeLayout(getStorage(),next);
  };
  return {layout,update};
}

function SourceBody({id,card,finding,readout,onTab,hasMint}:{id:SourceId;card:Card;finding:Finding;readout:ReadLine[];hasMint:boolean;onTab:(t:AnalysisTab)=>void}) {
  return <div className={styles.sourceBody}>
    <p className={styles.finding}>{card.state==="Загрузка"&&!finding.evidence.length?"Проверяем источник…":finding.headline}</p>
    {finding.evidence.length>0&&<ul className={styles.proofList} aria-label="На чём основан вывод">{finding.evidence.map((e,i)=><li key={i}>{e.href?<a href={e.href} rel="noreferrer noopener" target="_blank">{e.text} ↗</a>:e.text}</li>)}</ul>}
    {!!readout.length&&<dl className={styles.readout} aria-label="Разбор сигналов">{readout.slice(0,2).map(r=><div key={r.label}><dt>{r.label}</dt><dd>{r.text}</dd></div>)}</dl>}
    {readout.length>2&&<details className={styles.more}><summary>Ещё основания ({readout.length-2})</summary><dl className={styles.readout}>{readout.slice(2).map(r=><div key={r.label}><dt>{r.label}</dt><dd>{r.text}</dd></div>)}</dl></details>}
    <p className={styles.caveat}>{finding.limit}</p>
    <small className={styles.scope}>{finding.scope}</small>
    <div className={styles.foot}>
      <small>{card.checkedAt ? <>{card.cached?"Кэш":"Проверка"} · <time dateTime={new Date(card.checkedAt).toISOString()}>{stamp(card.checkedAt)}</time></> : "Нет отметки времени"}</small>
      <button type="button" className={styles.detail} disabled={!hasMint} onClick={()=>onTab(id)} aria-label={"Подробнее: "+NAMES[id]}>Подробнее <ArrowRight size={13} aria-hidden="true"/></button>
    </div>
  </div>;
}
function Timeline({events}:{events:Evidence[]}) {
  if(!events.length)return <p className={styles.empty}>Пока нет подтверждённых событий с датой и ссылкой. Это не означает, что активности не было.</p>;
  return <ol className={styles.feed}>{events.map(e=><li key={e.id}>
    <time dateTime={new Date(e.at).toISOString()}>{stamp(e.at)}</time>
    <span className={styles.feedKind}>{NAMES[e.source]}</span>
    <a href={e.href} rel="noreferrer noopener" target="_blank">{e.label} ↗</a>
  </li>)}</ol>;
}
const synthesisLabels:Record<Synthesis["state"],string>={empty:"Недостаточно данных",limited:"Частичная картина",attention:"Есть внимание",mixed:"Сигналы расходятся",buy_observed:"Наблюдаемые покупки",sell_observed:"Наблюдаемые продажи",activity:"Активность подтверждена"};
function SynthesisPanel({result,social,dossier}:{result:Synthesis;social:string;dossier:Dossier}) {
  return <section className={styles.synthesis} aria-label="Общий вывод по источникам" data-tag="trade.analysis.evidence-synthesis">
    <div className={styles.synthHead}><span className={styles.eyebrow}>Общий вывод</span><span className={styles.badge} data-tone={result.state==="mixed"?"warn":"neutral"}>{synthesisLabels[result.state]}</span></div>
    <h3>{result.title}</h3>
    <dl className={styles.readout}><div><dt>Основание</dt><dd>{result.support}</dd></div><div><dt>Противовес</dt><dd>{result.counter}</dd></div></dl>
    <p className={styles.dossierScope}>{dossier.coverage}. Охват частичный; полной истории и общей репутации нет.</p>
    <div className={styles.dossierGrid} aria-label="Аналитическое досье по токену">
      {dossier.sections.map(section=><details className={styles.dossierSection} key={section.title}><summary><span>{section.title}</span><small>{section.lead}</small></summary>
        <dl className={styles.dossierRows}>{section.rows.map((r,i)=><div key={i}><dt>{r.href?<a href={r.href} target="_blank" rel="noopener noreferrer">{r.label} ↗</a>:r.label}</dt><dd>{r.text}</dd></div>)}</dl>
        <p>{section.scope}</p></details>)}
    </div>
    <details className={styles.more}><summary>Что проверить дальше · условия изменения вывода</summary><p>{result.next}</p>{social&&!result.support.includes(social)&&<p>{social}</p>}
      <dl className={styles.readout}>{dossier.scenarios.map(r=><div key={r.label}><dt>{r.label}</dt><dd>{r.text}</dd></div>)}</dl>
    </details>
  </section>;
}
type Props = {marketData?:MarketFields|null;mint:string;overview:boolean;data:AnalysisData|null;sources:SourceSnapshot<UnifiedValues>;loading:boolean;failed:boolean;market:ReactNode;chart:ReactNode;onTab:(t:AnalysisTab)=>void};
export default function AnalysisCommandCenter({mint,overview,data,sources,loading,failed,market,marketData=null,chart,onTab}:Props) {
  const {layout,update}=useLayout(), [settings,setSettings]=useState(false),[notice,setNotice]=useState("");
  const uid=useId(), optionsId=uid+"-layout", actual=layout??defaultLayout();
  const model=useMemo(()=>overview ? overviewModel(mint,data,sources,loading,failed):null,[overview,mint,data,sources,loading,failed]);
  const deep=useMemo(()=>overview?deeper(mint,data,sources,marketData):null,[overview,mint,data,sources,marketData]);
  const dossier=useMemo(()=>deep?analysisReport(mint,data,sources,deep.summary):null,[deep,mint,data,sources]);
  const ids=overview?actual.order.filter(id=>!actual.hidden.includes(id)):["chart"] as Block[];
  return <div className={overview?styles.shell:styles.legacy} data-tag={overview?"trade.analysis.command-center":"trade.analysis.market"}>
    {overview && <header className={styles.heading}>
      <div><span className={styles.eyebrow}>Trade / Обзор</span><h2>Command Center</h2></div>
      <button type="button" id={uid+"-root"} aria-expanded={settings} aria-controls={optionsId} disabled={!layout} className={styles.settingsButton} onClick={()=>setSettings(v=>!v)}><SlidersHorizontal size={15} aria-hidden="true"/> Настроить блоки</button>
    </header>}
    {overview && <div id={optionsId} hidden={!settings} className={styles.settings}>
      <div className={styles.settingsHead}><strong>Настройка обзора</strong><small>Порядок и видимость сохраняются в этом браузере.</small></div>
      <ul>{actual.order.map((id,i)=><li key={id}>
        <label><input type="checkbox" checked={!actual.hidden.includes(id)} onChange={()=>update({type:"hide",id})}/> {NAMES[id]}</label>
        <div>{([-1,1] as const).map(by=><button type="button" key={by} disabled={i+by<0||i+by>=BLOCKS.length}
          aria-label={NAMES[id]+(by===-1?": переместить выше":": переместить ниже")} onClick={()=>{update({type:"move",id,by});setNotice(NAMES[id]+": позиция "+(i+by+1)+" из "+BLOCKS.length);}}>
          {by===-1?<ArrowUp size={14} aria-hidden="true"/>:<ArrowDown size={14} aria-hidden="true"/>}</button>)}</div>
      </li>)}</ul>
      <div className={styles.settingsFoot}><button type="button" onClick={()=>{update({type:"reset"});setNotice("Исходный вид восстановлен");}}><RotateCcw size={14}/> Сбросить</button>
      <button type="button" onClick={()=>{setSettings(false);document.getElementById(uid+"-root")?.focus();}}><Check size={14}/> Готово</button></div>
    </div>}
    <div key="market" className={styles.marketWrap}>{market}</div>
    {overview&&deep&&dossier&&!!mint&&<SynthesisPanel result={deep.summary} social={deep.socialComparison} dossier={dossier}/>}
    <div key="blocks" className={overview?styles.grid:styles.legacyChart} data-tag={overview?"trade.analysis.command-grid":undefined}>
      {ids.map(id=>{
        const isChart=id==="chart", isFeed=id==="timeline";
        const card=!isChart&&!isFeed ? model?.cards[id] : undefined;
        const collapsed=overview && actual.collapsed.includes(id), Icon=ICONS[id], bodyId=uid+"-"+id;
        // Never mount the live chart before preferences hydrate or while hidden/collapsed.
        const show=!collapsed && (!overview || (!!layout || !isChart));
        return <section key={id} className={overview?styles.panel:undefined} data-block={id} data-wide={isChart||isFeed?"true":undefined} aria-label={NAMES[id]}>
          {overview && <header className={styles.cardHead}><div className={styles.label}><span className={styles.icon}><Icon size={18} aria-hidden="true"/></span>
            <div><small>{KICKER[id]}</small><h3>{NAMES[id]}</h3></div></div>
            <div className={styles.controls}>{card && <span className={styles.badge} data-tone={card.tone}>{card.state}</span>}
              {isFeed && <span className={styles.badge}>{model?.events.length ? model.events.length+" в ленте" : "До 8 событий"}</span>}
              <button type="button" aria-controls={bodyId} aria-expanded={!collapsed} aria-label={(collapsed?"Развернуть: ":"Свернуть: ")+NAMES[id]} title={collapsed?"Развернуть":"Свернуть"}
                onClick={()=>update({type:"collapse",id})}>{collapsed?<ChevronDown size={16} aria-hidden="true"/>:<ChevronUp size={16} aria-hidden="true"/>}</button>
            </div></header>}
          <div id={bodyId} hidden={collapsed}>{show && (isChart?chart:isFeed?<Timeline events={model?.events??[]}/>:card&&model&&deep?<SourceBody id={id as SourceId} card={card} finding={model.findings[id as SourceId]} readout={deep.notes[id as SourceId]} hasMint={!!mint} onTab={onTab}/>:null)}</div>
        </section>;
      })}
      {overview && !ids.length && <p className={styles.empty}>Все блоки скрыты. Откройте настройки, чтобы вернуть нужные.</p>}
    </div>
    {overview && <span aria-live="polite" className={styles.sr}>{notice}</span>}
  </div>;
}
