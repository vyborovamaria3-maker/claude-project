  if(cross.recurrentRelayRoots.length)console.table(cross.recurrentRelayRoots.map(f=>({
    "Корень":f.root,"Запусков":f.launchCount,"Цепочек":f.pathCount,
    "Промежуточных кошельков":f.viaWalletCount,"Покупателей":f.recipientWalletCount,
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

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const options = parseWalletArgs(process.argv.slice(2));
    if (options.help) console.log("wallet:report --mint <Solana address> [--limit 1..100] [--chain-full file.json] [--json | --html]   SOLANA_TRADE_DB_PATH");
    else {
      const report=localWalletReport(options);
      if (options.json) console.log(JSON.stringify(report,null,2));
      else if (options.html) console.log(walletHtml(report));
      else printReport(report);
    }
  } catch (error) {
    const known=["launch_mint_mismatch","invalid_launch_file","choose_one_format","invalid_mint","invalid_limit","duplicate_option","missing_trade_db_path","trade_schema_unavailable","wallet_evidence_limit"];
    console.error("wallet:report",known.includes(error.message)?error.message:"Проверьте аргументы, доступ и версию базы SQLite.");
    process.exitCode=1;
  }
}
