import { parseArgs } from "node:util";
import pg from "pg";
import { postgresSourcePoolOptions } from "./etl-connections.mjs";
import { policy } from "../dist/source-ranking.js";
import { sourceReport } from "./source-ranking-report.mjs";

async function main() {
  const {values} = parseArgs({options:{
    platform:{type:"string",default:"both"}, json:{type:"boolean"}, help:{type:"boolean"},
  }});
  if (values.help) {
    console.log("sources:rank [--platform tg|x|both] [--json] | TG_SOURCE_DATABASE_URL for market data, X_SOURCE_DATABASE_URL for X");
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
    const tg = await reader("tg");
    if (values.platform !== "x") reports.push(await sourceReport("tg",tg,tg,now));
    if (values.platform !== "tg") reports.push(await sourceReport("x",await reader("x"),tg,now));
    for (const client of clients) await client.query("COMMIT");
    if (values.json) {
      console.log(JSON.stringify({asOf:new Date(now),policy,
        interpretation:"current_stored_sample_unvalidated_descriptive_only",reports}, null, 2));
      return;
    }
    console.log("За 30 дней · изменение цены за 24 ч · исследовательская оценка по сохранённым данным");
    const pct = n => n === null ? "—" : n.toFixed(1)+"%";
    for (const report of reports) {
      console.log(report.platform.toUpperCase(), "· общий рейтинг",report.ranked,"из",report.total,
        "· рыночный рейтинг",report.marketRanked);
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
    console.log("Аудитория/прокси — оценка вовлечённости и стабильности охвата, не проверка реальных подписчиков и не оценка их количества. Достоверность отражает качество выборки, а не вероятность.");
  } finally {
    for (const client of clients) client.release(true);
    await Promise.all(pools.map(p=>p.end()));
  }
}
main().catch(error=>{
  const known = ["ranking_limit_exceeded","invalid_platform","market_batch_incomplete"];
  console.error("sources:rank", known.includes(error.message) ? error.message :
    "Не удалось получить отчёт. Проверьте аргументы, настройки баз, версии схем и доступ на чтение.");
  process.exitCode = 1;
});
