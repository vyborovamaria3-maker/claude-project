import {socialSnapshots} from "./unified-rating.mjs";
import {appendFileSync,readFileSync} from "node:fs";
import {indexCreatorSales} from "./source-timing.mjs";
import { parseArgs } from "node:util";
import pg from "pg";
import { postgresSourcePoolOptions } from "./etl-connections.mjs";
import { policy } from "../dist/source-ranking.js";
import { sourceReport } from "./source-ranking-report.mjs";

async function main() {
  const {values} = parseArgs({options:{
    "signal-archive":{type:"string"},
    "wallet-report":{type:"string",multiple:true},
    platform:{type:"string",default:"both"}, json:{type:"boolean"}, help:{type:"boolean"},
  }});
  if (values.help) {
    console.log("sources:rank [--platform tg|x|both] [--json] [--signal-archive file.ndjson] [--wallet-report file.json] | TG_SOURCE_DATABASE_URL for market data, X_SOURCE_DATABASE_URL for X");
    return;
  }
  if (!["both","tg","x"].includes(values.platform)) throw new TypeError("invalid_platform");
  const pools = [], clients = [];
  async function reader(platform) {
    const pool = new pg.Pool(postgresSourcePoolOptions(platform,false));
    pools.push(pool);
    const client = await pool.connect();
    clients.push(client);
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    return client;
  }
  try {
    const now = Date.now(), reports = [];
    const archive=values["signal-archive"];
    const wallets=values["wallet-report"]??[];
    const sales=indexCreatorSales(wallets.map(file=>JSON.parse(readFileSync(file,"utf8"))),now);
    const tg = await reader("tg");
    if (values.platform !== "x") reports.push(await sourceReport("tg",tg,tg,now,sales,!!archive));
    if (values.platform !== "tg") reports.push(await sourceReport("x",await reader("x"),tg,now,sales,!!archive));
    for (const client of clients) await client.query("COMMIT");
    if(archive){
      const capturedAt=Date.now();
      const snapshots=socialSnapshots(reports,now,capturedAt);
      if(snapshots.length)appendFileSync(archive,snapshots.map(r=>JSON.stringify(r)+"\n").join(""),{mode:0o600});
      for(const report of reports)delete report.recentMentions;
      console.error("Сохранено наблюдений за источниками —",snapshots.length);
    }
    if (values.json) {
      console.log(JSON.stringify({asOf:new Date(now),policy,walletReports:wallets.length,walletReportsWithFirstSale:sales.size,
        interpretation:"current_stored_sample_unvalidated_descriptive_only",reports}, null, 2));
      return;
    }
    console.log("За 30 дней · изменение цены за 24 ч · исследовательская оценка по сохранённым данным");
    const pct = n => n === null ? "—" : n.toFixed(1)+"%";
    const fraction=(n,total)=>total?n+"/"+total:"—";
    for (const report of reports) {
      console.log(report.platform.toUpperCase(), "· общий рейтинг",report.ranked,"из",report.total,
        "· рыночный рейтинг",report.marketRanked);
      console.log("Первые упоминания · место по времени публикации есть у",report.timingRanked,"из",report.total);
      console.table([...report.sources].sort((a,b)=>(a.timing.rank??Infinity)-(b.timing.rank??Infinity))
        .map(({source,label,timing:t})=>({
          "Источник":label??source,"ID":source,"Место":t.rank??"—","Балл":t.score??"—",
          "Пар":fraction(t.paired,t.after1h.matured),
          "Рост 15 мин":pct(t.after15m.meanReturnPct),"Рост 1 ч":pct(t.after1h.meanReturnPct),
          "Рост 24 ч":pct(t.after24h.meanReturnPct),
          "Win 15 мин":pct(t.after15m.winRate===null?null:100*t.after15m.winRate),
          "Win 1 ч":pct(t.after1h.winRate===null?null:100*t.after1h.winRate),
          "Win 24 ч":pct(t.after24h.winRate===null?null:100*t.after24h.winRate),
          "После роста ≥50%":fraction(t.priorSurges,t.priorEvaluated),
          "Затем падение ≥30%":fraction(t.reversals,t.surgesWithExit),
          "Совпадения продаж":sales.size?t.saleMatches:"—",
        })));
      console.table(report.sources.map(s => ({
        "Место":s.rank ?? "—", "Источник":s.source, "Название":s.label ?? "—", "Балл":s.score ?? "—",
        "Место по рынку":s.marketRank ?? "—", "Балл по рынку":s.marketScore ?? "—",
        "Оценено":s.evaluated+"/"+s.matured, "Медиана":pct(s.medianReturnPct),
        "Потери ≥50%":s.severeLossRate===null ? "—" : pct(s.severeLossRate*100),
        "Ликвидность USD":s.medianLiquidityUsd?.toFixed(0) ?? "—",
        "Отставание, мин":s.medianDelayMinutes?.toFixed(1) ?? "—",
        "Аудитория/прокси":s.audience?.score?.toFixed(1) ?? "—",
        "Метод":s.audience?.method ?? "—",
        "Выборка":s.audience ? s.audience.usable+"/"+s.audience.sampled : "—",
        "Органика ≈":s.audience?.organicFollowersEstimate ?? "—",
        "Покрытие":s.audience ? pct(s.audience.coverage*100) : "—",
        "Медиана просмотров":s.audience?.medianViews?.toFixed(0) ?? "—",
        "MAD просмотров":s.audience?.madViews?.toFixed(0) ?? "—",
        "Пик/медиана":s.audience?.reachSpikeRatio?.toFixed(2) ?? "—",
        "Возраст наблюдения, мин":s.audience?.observationAgeMinutes?.toFixed(0) ?? "—",
        "Возраст аккаунта, дн":s.audience?.accountAgeDays?.toFixed(0) ?? "—",
        "Пересылки/просмотры":s.audience?.medianForwardRate==null ? "—" : pct(s.audience.medianForwardRate*100),
        "Ответы/просмотры":s.audience?.medianReplyRate==null ? "—" : pct(s.audience.medianReplyRate*100),
        "Достоверность выборки":s.audience?.confidence ?? "—",
        "Флаги":s.audience?.flags?.join(", ") ?? "—",
        "Ограничения":s.blockers.join(", "),
      })));
    }
    if(sales.size)console.log("Совпадения учитывают первую наблюдаемую продажу создателя за час после поста. Связь с автором не установлена.");
    console.log("Органика X — расчёт по качеству вовлечённости без проверки отдельных подписчиков. Диапазон доступен в JSON.");
  } finally {
    for (const client of clients) client.release(true);
    await Promise.all(pools.map(p=>p.end()));
  }
}
main().catch(error=>{
  const known = ["ranking_limit_exceeded","invalid_platform","market_batch_incomplete","invalid_wallet_report"];
  console.error("sources:rank", known.includes(error.message) ? error.message :
    "Не удалось получить отчёт. Проверьте аргументы, настройки баз, версии схем и доступ на чтение.");
  process.exitCode = 1;
});
