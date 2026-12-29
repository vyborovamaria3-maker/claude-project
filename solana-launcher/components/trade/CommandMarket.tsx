import {marketCells, type MarketFields} from "@/lib/trade/command-center-market";
import styles from "../../app/trade/analysis/command-center.module.css";

export default function CommandMarket({ mint, info, loading }: {mint:string;info:MarketFields;loading:boolean}) {
  const metrics = marketCells(info,Date.now());
  const name=typeof info.name==="string" && info.name !== "Unknown Token" ? info.name : null;
  const symbol=typeof info.symbol==="string" ? info.symbol : "";
  return <section className={styles.market} aria-label="Рыночный снимок" data-tag="trade.analysis.market-kpi">
    <div className={styles.asset}><span className={styles.eyebrow}>Рынок токена</span>
      <strong>{name || "Токен Solana"} {symbol && <small>{symbol}</small>}</strong>
      <code title={mint}>{mint.slice(0,7)}…{mint.slice(-6)}</code>
    </div>
    {metrics.length ? <dl className={styles.kpis}>{metrics.map(m=><div key={m.label} title={m.title}><dt>{m.label}</dt><dd>{m.value}</dd></div>)}</dl> :
      <p role="status" className={styles.noMarket}>{loading?"Получаем рыночный снимок…":"Цена и рыночные показатели пока недоступны."}</p>}
  </section>;
}
