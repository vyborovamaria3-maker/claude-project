import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { parseTokenId } from "@claude-project/contracts";
import { walletHtml } from "./wallet-html.mjs";
import { readWalletEvidence } from "./wallet-evidence.mjs";
import { attachWalletLabels } from "./wallet-labels.mjs";

export function parseWalletArgs(args) {
  const {values,tokens} = parseArgs({args,tokens:true,options:{
    "chain-full":{type:"string"}, mint:{type:"string"}, limit:{type:"string"},
    "resolve-wallet-labels":{type:"boolean"}, "wallet-label-limit":{type:"string"},
    json:{type:"boolean"}, html:{type:"boolean"}, help:{type:"boolean"},
  }});
  if (values.help) return {help:true};
  if (new Set(tokens.map(t=>t.name)).size !== tokens.length) throw new Error("duplicate_option");
  if (values.json && values.html) throw new TypeError("choose_one_format");
  const value = values.mint ?? "";
  const parsed = parseTokenId(value.startsWith("solana:") ? value : "solana:"+value);
  if (!parsed) throw new TypeError("invalid_mint");
  if (values.limit!==undefined && !/^(?:[1-9]\d?|100)$/.test(values.limit)) throw new RangeError("invalid_limit");
  if (values["chain-full"]==="") throw new TypeError("invalid_launch_file");
  if (values["wallet-label-limit"]!==undefined &&
      !/^(?:[1-9]\d?|100)$/.test(values["wallet-label-limit"])) throw new RangeError("invalid_wallet_label_limit");
  if (values["wallet-label-limit"]!==undefined && !values["resolve-wallet-labels"])
    throw new TypeError("wallet_label_limit_requires_resolution");
  return {chainFullPath:values["chain-full"],mint:parsed.mint,limit:Number(values.limit??20),
    resolveWalletLabels:values["resolve-wallet-labels"]??false,
    walletLabelLimit:Number(values["wallet-label-limit"]??100),
    json:values.json??false,html:values.html??false};
}

export function localWalletReport(options,env=process.env) {
  if (!env.SOLANA_TRADE_DB_PATH?.trim()) throw new Error("missing_trade_db_path");
  const chainFull=options.chainFullPath ? JSON.parse(readFileSync(options.chainFullPath,"utf8")) : undefined;
  const db = new Database(env.SOLANA_TRADE_DB_PATH,{readonly:true,fileMustExist:true,timeout:5000});
  try {
    db.pragma("query_only = ON");
    return db.transaction(()=>readWalletEvidence(db,options.mint,{limit:options.limit,chainFull}))();
  } finally { db.close(); }
}

function printReport(r) {
  const {creator,window,observed,coverage}=r;
  const dates = t => t===null ? "—" : new Date(t*1000).toISOString();
  const anchor = {stored_creation:"время создания из базы",first_observed_buy:"первая видимая покупка",missing:"нет данных"};
  console.log(r.tokenId);
  const sm=r.smartMoney;
  console.log("Smart Money · доля ранних покупок без выявленных связей —",
    sm.score===null?"нет оценки ("+sm.status+")":sm.score.toFixed(2)+"%",
    "· проверено",sm.evaluatedCount,"· прошли отбор",sm.qualifiedCount,"· исключены по связям",sm.linkedCount);
  console.log("От 3 закрытых наблюдений у того же создателя, до комиссий. История может быть неполной.");
  console.log("Создатель по базе —",creator.address ?? (creator.status==="conflict" ? "противоречивые данные" : "неизвестен"));
  console.log("Начало окна —",dates(window.start),anchor[window.anchor]);
  console.log("Продажи создателя за первые 24 ч, токенов —",creator.observedSales?.tokens ?? "нет наблюдений");
  console.log("Покупатели за 5 мин —", observed.buyerCount, "· доля пяти крупнейших в объёме покупок —",
    observed.topFiveBuySharePct===null ? "—" : observed.topFiveBuySharePct.toFixed(2)+"%");
  console.log("К проверке —",observed.reviewCount,"· групп с общим отправителем SOL —",observed.fundingGroupCount);
  console.log("Проверено прежних запусков —",creator.priorLaunchesExamined,
    "· повторных покупателей —",observed.repeatBuyerCount);
  if (observed.reviewBuySharePct!==null) console.log("Доля покупок у адресов к проверке —",
    observed.reviewBuySharePct.toFixed(2)+"%","· позже продавали —",observed.reviewWithLaterSales);
  console.log("Актуальные данные по кошелькам в выборке —",coverage.buyerProjectionsCurrent,"из",observed.buyerProfiles);
  if (window.launchTimeConflict) console.log("Покупка предшествует указанному времени запуска. Использована первая видимая покупка.");
  if (window.followElapsed===false) console.log("24 часа с начала окна ещё не прошли.");
  if (!r.sources.forensicSchemaPresent) console.log("История переводов недоступна.");
  const {snipers,bundles,roundTrips,selling,history,ambiguousSignatures}=r.patterns;
  const percent=x=>x==null ? "—" : x.toFixed(2)+"%";
  const k=r.concentration;
  console.log("Концентрация покупок · топ-1 —",percent(k.topOneBuySharePct),"· топ-10 —",percent(k.topTenBuySharePct),
    "· HHI (0–1) —",k.buyHhi?.toFixed(4) ?? "—","· эффективное число адресов —",k.effectiveBuyingAddresses?.toFixed(2) ?? "—");
  console.log("Доля покупок создателя —",percent(k.creatorBuySharePct),
    "· прямые получатели —",percent(k.directCreatorRecipientBuySharePct),
    "· узкие общие отправители —",percent(k.narrowSenderRecipientBuySharePct));
  console.log("Объединение без повторов —",k.linkedRecipientCount,"адресов ·",percent(k.linkedRecipientBuySharePct),
    "· пересечение категорий —",k.directAndNarrowOverlap ?? "—",
    "· получателей от широких отправителей —",k.broadSenderRecipients);
  if (r.fundingGroups.length) console.table(r.fundingGroups.map(g=>({
    "Отправитель SOL":g.sender,"Получателей":g.recipientCount,"Доля покупок":percent(g.observedBuySharePct),
    "Повторных покупателей":g.repeatRecipientCount,
    "Доля повторных покупок":percent(g.repeatRecipientBuySharePct),
    "Прежних запусков":g.repeatPriorLaunchCount,"Широкий охват":g.broad?"да":"—",
  })));
  console.log("Доли покупок не отражают балансы, долю эмиссии, вложенный капитал или общий контроль.");
  const rh=r.repeatHistory;
  console.log("Повторные ранние покупатели —",rh.repeatBuyerCount,"· их доля текущих покупок —",
    percent(rh.repeatBuyerCurrentBuySharePct),"· на 2+ прошлых запусках —",rh.multiLaunchBuyerCount,
    "· их доля —",percent(rh.multiLaunchBuyerCurrentBuySharePct));
  console.log("Исторические когорты —",r.sources.priorLaunchesQueryable?"сравнимы по доступной локальной базе":"сравнение недоступно",
    "· запусков проверено —",rh.priorLaunchesExamined,"· превышен лимит —",rh.priorLaunchesOverLimit,
    "· неполных ранних окон —",rh.priorLaunchesIncompleteEarlyWindow);
  if (rh.cohorts.length) console.table(rh.cohorts.map(g=>({
    "Прошлый mint":g.mint,"Дата":g.created===null?"—":new Date(g.created*1000).toISOString(),
    "Повторных адресов":g.repeatBuyerCount,"Покупок сейчас":g.currentBuyTokens,
    "Доля текущих покупок, %":g.currentBuySharePct?.toFixed(2)??"—",
    "Примеры адресов":g.members.map(m=>m.wallet).join(", "),
  })));
  if (!r.sources.priorLaunchesQueryable) console.log("Нулевые показатели повторов не означают, что повторяющихся адресов нет: история недоступна.");
  const fg=r.fundingGraph;
  console.log("Граф переводов SOL —",fg.status,"· проекции кошельков —",percent(fg.currentWalletProjectionPct),
    "· отслеживается покупателей —",fg.trackedBuyerCount,"из",fg.candidateBuyerCount);
  console.log("Внутренние переводы —",fg.internalTransferCount,"·",fg.internalObservedSol.toFixed(4),"SOL",
    "· внешнее финансирование —",fg.externalFundingTransferCount,"переводов от",fg.externalFunderCount,
    "отправителей ·",fg.externalObservedSol.toFixed(4),"SOL");
  console.log("Направленные циклы —",fg.cycle2Count,"двухадресных ·",fg.cycle3Count,"трёхадресных",
    "· циклы не доказывают возврат тех же монет или общий контроль.");
  if (fg.edges.length) console.table(fg.edges.map(e=>({
    "Откуда":e.from,"Куда":e.to,"Переводов":e.transferCount,
    "Наблюдаемый объём SOL":e.observedSol.toFixed(4),
  })));
  if (fg.cycles.length) console.table(fg.cycles.map(c=>({
    "Цикл":c.wallets.join(" → "),"Секунд":c.spanSeconds,
    "Объём по рёбрам, SOL":c.observedSolOnEdges.toFixed(4),
  })));
  console.log("Маршруты SOL · три перевода",fg.threeHopPathCount,
    "· четыре–шесть",fg.multiHopPathCount);
  if(fg.threeHopPathsTruncated || fg.multiHopPathsTruncated)
    console.log("Достигнут предел поиска. Часть маршрутов могла не попасть в отчёт.");
  if(fg.threeHopPaths.length) console.table(fg.threeHopPaths.map(p=>({
    "Источник":p.root,"Через":p.wallets.slice(1,-1).join(" → "),"Получатель":p.recipient,
    "Длительность, с":p.lastAt-p.sourceAt,
  })));
  const cross=r.crossLaunchFunding;
  console.log("Повторные источники цепочек из трёх переводов —",cross.recurrentThreeHopRootCount,
    "· запусков с ограниченным поиском —",cross.threeHopPathsTruncatedLaunchCount);
  if(cross.recurrentThreeHopRoots.length) console.table(cross.recurrentThreeHopRoots.map(r=>({
    "Источник":r.root,"Запусков":r.launchCount,"Маршрутов":r.pathCount,
    "Среди текущих":r.presentInCurrentLaunch?"да":"нет",
  })));
  console.log("Финансирование между запусками —",cross.status,
    "· покрытие истории —",percent(cross.fundingEvidenceCoveragePct),
    "· покрытие проекциями кошельков —",percent(cross.walletProjectionCoveragePct));
  console.log("Повторные источники —",cross.recurrentFundingSourceCount,
    "· повторные корни цепочек —",cross.recurrentRelayRootCount,
    "· источники финансирования создателя —",cross.recurrentCreatorFunderCount,
    "· усечённых запусков —",cross.truncatedLaunchCount,
    "· ограниченных relay-выборок —",cross.relayPathsTruncatedLaunchCount,
    "· ограниченных multi-hop выборок —",cross.multiHopPathsTruncatedLaunchCount);
  if(cross.recurrentFunders.length)console.table(cross.recurrentFunders.map(f=>({
    "Источник":f.sender,"Запусков":f.launchCount,"Разных получателей":f.uniqueRecipientCount,
    "Есть в текущем":f.presentInCurrentLaunch?"да":"нет",
    "Объём переводов SOL":f.observedSolAcrossLaunches.toFixed(4),
  })));
  if(cross.recurrentRelayRoots.length)console.table(cross.recurrentRelayRoots.map(f=>({
    "Корень":f.root,"Запусков":f.launchCount,"Цепочек":f.pathCount,
    "Промежуточных кошельков":f.viaWalletCount,"Покупателей":f.recipientWalletCount,
  })));
  if(cross.recurrentMultiHopRoots.length)console.table(cross.recurrentMultiHopRoots.map(f=>({
    "Корень":f.root,"Запусков":f.launchCount,"Маршрутов":f.pathCount,
    "Максимум переводов":f.maxHopCount,"Промежуточных покупателей":f.intermediateWalletCount,
    "Получателей":f.recipientWalletCount,
  })));
  if(cross.recurrentMultiHopRoots.length)console.table(cross.recurrentMultiHopRoots.flatMap(f=>
    f.launches.flatMap(l=>l.examples.map(e=>({
      "Корень":f.root,"Mint":l.mint,"Переводов":e.hopCount,
      "Маршрут":e.wallets.join(" → "),
    }))).slice(0,20)));
  if(cross.recurrentCreatorFunders.length)console.table(cross.recurrentCreatorFunders.map(f=>({
    "Источник":f.sender,"Запусков":f.launchCount,
    "Наблюдаемый объём SOL":f.observedSolAcrossLaunches.toFixed(4),
  })));





  const crossDev=r.crossDeveloperFunding;
  console.log("Финансирование между разработчиками —",crossDev.status,
    "· другие разработчики —",crossDev.otherDeveloperCount,
    "· общие источники —",crossDev.sharedFundingSourceCount,
    "· связи с текущим —",crossDev.currentDeveloperConnectedCreatorCount,
    "· покрытие истории —",percent(crossDev.fundingEvidenceCoveragePct));
  console.log("Усечённых запусков —",crossDev.truncatedLaunchCount,
    "· список запусков усечён —",crossDev.launchesTruncated?"да":"нет",
    "· запусков без funding evidence —",crossDev.launchesFundingUnavailable);
  if(crossDev.currentDeveloperSharedSources.length)console.table(crossDev.currentDeveloperSharedSources.map(row=>({
    "Общий источник":row.root,"Разработчиков":row.creatorCount,"Запусков":row.launchCount,
    "Прямое финансирование":row.directCreatorCount,"Relay":row.relayCreatorCount,
    "Три шага":row.threeHopCreatorCount,"4–6 шагов":row.multiHopCreatorCount,
  })));
  if(crossDev.currentDeveloperCreatorPairs.length)console.table(crossDev.currentDeveloperCreatorPairs.map(pair=>({
    "Разработчик A":pair.creatorA,"Разработчик B":pair.creatorB,
    "Общих источников":pair.sharedRootCount,"Прямых":pair.sharedDirectSourceCount,
    "Relay":pair.sharedRelayRootCount,"Три шага":pair.sharedThreeHopRootCount,
    "Multi-hop":pair.sharedMultiHopRootCount,
  })));
  if(r.walletLabels){
    const labels=r.walletLabels;
    console.log("Метки адресов-источников —",labels.status,
      "· адресов в выборке —",labels.targetAddressCount,
      "· с метками —",labels.labeledAddressCount,
      "· бирж —",labels.centralizedExchangeAddressCount,
      "· протоколов/инфраструктуры —",labels.protocolInfrastructureAddressCount,
      "· риск-меток —",labels.riskTaggedAddressCount);
    if(labels.requestsMade)console.log("Helius identity batch —",labels.requestsMade,
      "запрос · расчётная стоимость —",labels.estimatedCredits,"кредитов · получено —",labels.retrievedAt,
      "· без ответа —",labels.providerAddressesNotReturned,
      "· не вошло в лимит —",labels.addressesNotQueriedDueToLimit);
    if(labels.providerErrorCode)console.log("Метки Helius не получены —",labels.providerErrorCode);
    const cross=labels.crossDeveloperAssessment;
    if(cross?.totalSharedRootCount)console.log("Общие корни между разработчиками —",cross.totalSharedRootCount,
      "· в отчёте показано —",cross.displayedSharedRootCount,
      "· с меткой биржи/инфраструктуры среди показанных —",cross.serviceOrInfrastructureLabelCount,
      "· без классификации среди показанных —",cross.unclassifiedRootCount,
      "· с риск-меткой среди показанных —",cross.riskTaggedLabelCount);
    const labelled=labels.addresses.filter(row=>row.status==="labeled");
    if(labelled.length)console.table(labelled.map(row=>({
      "Адрес":row.address,"Название":row.labels[0]?.name??"—",
      "Категория":row.labels[0]?.category??row.labels[0]?.type??"—",
      "Классификация":row.classification,
      "Источник":row.labels[0]?.source,
    })));
  }
  console.log("Покупатели за первые 5 с —",snipers.fastBuyerCount ?? "—",
    "· в слот запуска или следующий —",snipers.observedCount ?? "нет данных");
  if (snipers.conflict) console.log("В базе есть сделки до заявленного слота запуска.");
  console.log("Группы входа в одном слоте —",bundles.sameSlotGroups ?? "—",
    "· с общим отправителем SOL —",bundles.groupsWithCommonSender ?? "—");
  console.log("Повторные быстрые циклы —",roundTrips.walletCount,"кошельков · доля видимого оборота —",
    percent(roundTrips.observedTurnoverPct));
  console.log("Пик за 30 с —",selling.mostSellers,"продавцов · максимальная доля при 3+ продавцах —",
    percent(selling.peak?.earlyBuySharePct));
  console.log("Порог массовых продаж —",selling.burstObserved===null ? "мало данных" :
    selling.burstObserved ? "достигнут" : "не зафиксирован в выборке");
  console.log("На прошлых запусках —",history.bursts,"из",history.evaluated,
    "· наблюдаемая частота —",percent(history.observedRate===null ? null : history.observedRate*100));
  if (ambiguousSignatures) console.log("Неоднозначных транзакций исключено из анализа синхронности —",ambiguousSignatures);
  console.log("Совпадения во времени и повторные сделки требуют проверки. Вероятность будущей распродажи не рассчитана.");
  const labels={creator_transfer_before_buy:"перевод от создателя",common_sol_sender:"общий отправитель SOL",repeat_early_buyer:"покупал раньше"};
  console.table(r.buyers.map(b=>({
    "Кошелёк":b.wallet,"Секунды":b.delaySeconds,"Доля покупок, %":b.observedBuySharePct.toFixed(2),
    "Продано, токенов":b.laterSales?.tokens ?? "—","Прошлые запуски":b.priorMints.length,
    "Связи":b.evidence.map(e=>labels[e]).join(", ")||"—","Проверить":b.review?"да":"—",
  })));
  if (r.buyersTruncated) console.log("Показано профилей —",r.buyers.length,"из",observed.buyerProfiles);
  console.log("История может быть неполной. Связи не доказывают общее владение или инсайдерство. Подписи транзакций доступны в --json.");
}

async function runCli() {
  try {
    const options = parseWalletArgs(process.argv.slice(2));
    if (options.help) console.log("wallet:report --mint <Solana address> [--limit 1..100] [--chain-full file.json] [--json | --html] [--resolve-wallet-labels [--wallet-label-limit 1..100]]   SOLANA_TRADE_DB_PATH; Helius identity is opt-in and costs 100 credits per batch request.");
    else {
      let report=localWalletReport(options);
      report=await attachWalletLabels(report,{
        resolve:options.resolveWalletLabels,
        apiKey:process.env.HELIUS_WALLET_API_KEY || process.env.HELIUS_API_KEY,
        limit:options.walletLabelLimit,
      });
      if (options.json) console.log(JSON.stringify(report,null,2));
      else if (options.html) console.log(walletHtml(report));
      else printReport(report);
    }
  } catch (error) {
    const known=["launch_mint_mismatch","invalid_launch_file","choose_one_format","invalid_mint","invalid_limit",
      "invalid_wallet_label_limit","wallet_label_limit_requires_resolution","duplicate_option",
      "missing_trade_db_path","trade_schema_unavailable","wallet_evidence_limit","missing_helius_wallet_api_key",
      "invalid_wallet_label_clock","invalid_wallet_label_timeout"];
    console.error("wallet:report",known.includes(error.message)?error.message:"Проверьте аргументы, доступ и версию базы SQLite.");
    process.exitCode=1;
  }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await runCli();
