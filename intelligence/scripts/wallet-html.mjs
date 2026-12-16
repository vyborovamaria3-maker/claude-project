// Standalone, offline document. Only validated public identifiers and aggregates.
const escape = value => String(value).replace(/[&<>"']/g, c =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const short = addr => escape(addr.slice(0,6)+"…"+addr.slice(-5));
const fmt = n => n == null ? "—" : new Intl.NumberFormat("ru-RU",{maximumSignificantDigits:6}).format(n);
const pct = n => n == null ? "—" : fmt(n)+"%";
const utc = t => t == null ? "—" : new Date(t*1000).toISOString().replace("T"," ").slice(0,19)+" UTC";
const id = a => a ? "<code>"+escape(a)+"</code>" : "—";
const labelBadge = (address, labels) => {
  const row=labels?.addresses?.find(item=>item.address===address && item.status==="labeled");
  const label=row?.labels?.[0];
  if(!label)return "";
  const kind={
    centralized_exchange:"централизованная биржа",
    protocol_infrastructure:"протокол / инфраструктура",
    risk_tagged:"адрес с риск-меткой",
    named_entity:"именованная сущность",
  }[row.classification]??"внешняя метка";
  const name=label.name || label.category || label.type || "Без названия";
  const detail=[label.category,label.tags?.slice(0,3).join(", ")].filter(Boolean).join(" · ");
  return `<small class="wallet-label"><em>${escape(name)}</em> · ${escape(kind)}${detail?" · "+escape(detail):""}</small>`;
};
function walletLabelSection(labels) {
  if(!labels)return "";
  const status={
    not_requested:"Внешняя идентификация не запрашивалась.",
    no_targets:"В отчёте нет адресов-источников для маркировки.",
    no_provider_lookup_needed:"Все выбранные адреса уже покрыты локальным официальным реестром программ.",
    complete:"Пакетный запрос Helius выполнен для выбранных адресов.",
    partial:"Провайдер вернул не все запрошенные адреса.",
    provider_error:"Внешний провайдер не вернул пригодные метки.",
  }[labels.status]??"Статус маркировки неизвестен.";
  const rows=labels.addresses.filter(row=>row.status==="labeled").map(row=>{
    const label=row.labels[0]??{};
    const kind={
      centralized_exchange:"централизованная биржа",
      protocol_infrastructure:"протокол / инфраструктура",
      risk_tagged:"адрес с риск-меткой",
      named_entity:"именованная сущность",
    }[row.classification]??"внешняя метка";
    return `<details><summary>${escape(label.name||label.category||label.type||"Известная сущность")}
      <small>${escape(kind)} · ${escape(label.category||label.type||"")}</small></summary>
      <div class="body">${id(row.address)}
      <p>${escape((label.tags??[]).join(" · ")||"Теги не предоставлены")}</p>
      <small>Источник · ${escape(label.source)} · получено · ${escape(label.retrievedAt??"локальный реестр")}</small></div></details>`;
  }).join("");
  return `<h2>Происхождение адресов-источников</h2>
    <div class="grid">${metric("Адресов-источников",fmt(labels.targetAddressCount))}
      ${metric("С доступными метками",fmt(labels.labeledAddressCount))}
      ${metric("Биржевых адресов",fmt(labels.centralizedExchangeAddressCount))}
      ${metric("Протоколов / инфраструктуры",fmt(labels.protocolInfrastructureAddressCount))}
      ${metric("Адресов с риск-метками",fmt(labels.riskTaggedAddressCount))}
      ${metric("Не охвачено лимитом",fmt(labels.addressesNotQueriedDueToLimit))}
      ${labels.crossDeveloperAssessment?`<div><small>Общих корней всего</small><strong>${fmt(labels.crossDeveloperAssessment.totalSharedRootCount)}</strong></div>
      <div><small>С меткой биржи / инфраструктуры среди показанных</small><strong>${fmt(labels.crossDeveloperAssessment.serviceOrInfrastructureLabelCount)}</strong></div>
      <div><small>Без классификации среди показанных</small><strong>${fmt(labels.crossDeveloperAssessment.unclassifiedRootCount)}</strong></div>`:""}</div>
    <small>${status}
    ${labels.provider?"Провайдер · "+escape(labels.provider)+".":""}
    ${labels.requestsMade?"Запросов · "+fmt(labels.requestsMade)+" · расчётная стоимость · "+fmt(labels.estimatedCredits)+" кредитов · снимок · "+escape(labels.retrievedAt)+".":""}
    ${labels.providerErrorCode?"Код ошибки · "+escape(labels.providerErrorCode)+".":""}
    Метки провайдера — внешняя атрибуция, а не доказательство владельца или факта контроля. Биржевой или инфраструктурный адрес может обслуживать множество независимых пользователей.
    Отсутствие метки не означает, что адрес неизвестен, безопасен или не связан с сервисом.</small>
    ${rows||"<p>Для выбранных адресов нет доступных именных меток.</p>"}
  `;
}
const metric = (label,value) => "<div><small>"+label+"</small><strong>"+value+"</strong></div>";
const transfer = t => `<li>${utc(t.at)} · ${t.asset==="SOL"?"SOL":"токен"}
  <small>Отправитель</small>${id(t.from)}<small>Получатель</small>${id(t.to)}
  <small>Подпись транзакции</small>${id(t.signature)}</li>`;
const sale = s => s ? `<p>Продано токенов · ${fmt(s.tokens)}<br>Первая видимая продажа · ${utc(s.firstAt)}</p>${id(s.firstSignature)}`
  : "<p>В этом окне продажи не обнаружены либо нет данных.</p>";

function buyer(b) {
  const reasons=[];
  if (b.directTransferCount) reasons.push("перевод от создателя");
  if (b.sharedTransferCount) reasons.push("общий отправитель SOL");
  if (b.priorMints.length) reasons.push("повторные покупки на других запусках");
  return `<details><summary><span class="who">${short(b.wallet)}</span> · +${fmt(b.delaySeconds)} с
    <b>${pct(b.observedBuySharePct)}</b>
    <small>${b.review?'<em>К проверке</em> ':""}${reasons.join(" · ")||"Связи по доступным данным не установлены"}</small>
    <meter min="0" max="100" value="${escape(b.observedBuySharePct)}"></meter></summary>
    <div class="body"><small>Адрес</small>${id(b.wallet)}
    <p>Куплено токенов · ${fmt(b.earlyBuyTokens)}<br>Первая видимая покупка · ${utc(b.firstBuyAt)}</p>
    ${id(b.firstBuySignature)}${sale(b.laterSales)}
    ${b.walletProjectionCurrent?"":"<p>Актуальный разбор истории этого кошелька отсутствует.</p>"}
    ${b.priorMints.length ? "<h3>Ранее купленные токены</h3>"+b.priorMints.map(id).join("") : ""}
    ${b.directTransferCount ? "<h3>Прямые переводы · "+fmt(b.directTransferCount)+"</h3><ol>"+b.directTransfers.map(transfer).join("")+"</ol>" : ""}
    ${b.sharedTransferCount ? "<h3>Общие отправители · переводы к покупателю "+fmt(b.sharedTransferCount)+"</h3>" : ""}
    ${b.sharedSenders.map(s=>`<p>Получателей среди ранних покупателей · ${fmt(s.observedRecipients)}
      ${s.broad?" · широкий охват":""}</p><ol>${transfer(s.toCreator)}${transfer(s.toBuyer)}</ol>`).join("")}
    </div></details>`;
}

function concentration(c) {
  if (!c) return "";
  return `<h2>Концентрация наблюдаемых покупок</h2>
    <div class="grid">${metric("Доля крупнейшего адреса",pct(c.topOneBuySharePct))}
      ${metric("Доля десяти крупнейших",pct(c.topTenBuySharePct))}
      ${metric("Эффективное число адресов",fmt(c.effectiveBuyingAddresses))}
      ${metric("Доля покупок создателя",pct(c.creatorBuySharePct))}
      ${metric("Прямые получатели от создателя",pct(c.directCreatorRecipientBuySharePct))}
      ${metric("Получатели от узких общих отправителей",pct(c.narrowSenderRecipientBuySharePct))}
      ${metric("Объединённая доля без повторов",pct(c.linkedRecipientBuySharePct))}
      ${metric("Адресов в объединении",fmt(c.linkedRecipientCount))}</div>
    <small>HHI (0–1) · ${fmt(c.buyHhi)}. Пересечение двух категорий · ${fmt(c.directAndNarrowOverlap)}.
    Получателей от отправителей с 5+ адресами в выборке · ${fmt(c.broadSenderRecipients)}.
    Доли не измеряют балансы, эмиссию, вложенный капитал или общее владение.
    Прочерк означает отсутствие расчёта, а не доказанное отсутствие связей.</small>`;
}

function repeatHistory(h,sources={}) {
  if (!h) return "";
  const queryable=sources?.priorLaunchesQueryable===true;
  const status=!queryable
    ? "Сравнение недоступно: нет однозначного создателя, времени запуска или таблицы сделок."
    : h.priorLaunchesExamined===0
      ? "В доступной базе не найдено подходящих предыдущих запусков."
      : "Сравнение выполнено по доступным локальным данным; полнота истории не подтверждена.";
  const emptyCohorts=queryable
    ? "<p>Совпадающие ранние покупатели между доступными запусками не выявлены.</p>"
    : "<p>Когорты не оцениваются без доступной истории.</p>";
  const cohorts=h.cohorts.map(g=>`<details><summary>${short(g.mint)} · повторных адресов ${fmt(g.repeatBuyerCount)}
    <b>${pct(g.currentBuySharePct)}</b><small>Ранее наблюдались покупатели · ${fmt(g.priorBuyerCount)}
    · объём их покупок сейчас · ${fmt(g.currentBuyTokens)} токенов</small></summary>
    <div class="body"><small>Предыдущий запуск · ${utc(g.created)}</small>${id(g.mint)}
    ${g.members.map(m=>`<p>${id(m.wallet)} · сейчас куплено ${fmt(m.currentBuyTokens)} токенов
      · прежних запусков ${fmt(m.priorLaunchCount)}</p>`).join("")}
    ${g.members.length<g.repeatBuyerCount?"<small>Показана часть адресов; итоговый объём учитывает всю группу.</small>":""}
    </div></details>`).join("");
  return `<h2>Повторяющиеся группы покупателей</h2>
    <div class="grid">${metric("Повторных адресов",fmt(h.repeatBuyerCount))}
      ${metric("Их доля покупок сейчас",pct(h.repeatBuyerCurrentBuySharePct))}
      ${metric("Покупали на 2+ прошлых запусках",fmt(h.multiLaunchBuyerCount))}
      ${metric("Их доля покупок сейчас",pct(h.multiLaunchBuyerCurrentBuySharePct))}
      ${metric("Проверено прошлых запусков",fmt(h.priorLaunchesExamined))}
      ${metric("Исключено из-за лимита",fmt(h.priorLaunchesOverLimit))}
      ${metric("Неполных ранних окон",fmt(h.priorLaunchesIncompleteEarlyWindow))}</div>
    <small>${status} ${fmt(h.priorLaunchesWithObservedBuyers)} прошлых запусков содержат видимых ранних покупателей.
    Повторяемость не доказывает общий контроль кошельков или координацию.</small>
    ${cohorts||emptyCohorts}
  `;
}

function fundingGraph(g, walletLabels) {
  if (!g) return "";
  const status=!g.available
    ? "Проверенная история переводов недоступна."
    : g.status==="no_current_wallet_projections"
      ? "Нет актуальных проекций отслеживаемых кошельков; отсутствие переводов не подтверждено."
      : g.status==="no_observed_links"
        ? "В доступной выборке связи не обнаружены; полнота истории не подтверждена."
        : "Показаны переводы до первых покупок и между ранними покупателями.";
  const cycles=g.cycles.map(c=>`<details><summary>${c.length}-адресный цикл · ${fmt(c.spanSeconds)} с
    <small>Объём наблюдаемых переводов по рёбрам · ${fmt(c.observedSolOnEdges)} SOL</small></summary>
    <div class="body">${c.edges.map(e=>`<p>${id(e.from)} → ${id(e.to)}
      <small>Переводов · ${fmt(e.transferCount)} · объём · ${fmt(e.observedSol)} SOL · первый · ${utc(e.firstAt)}</small></p>`).join("")}
    </div></details>`).join("");
  const edges=g.edges.map(e=>`<details><summary>${short(e.from)} → ${short(e.to)}
    <small>${fmt(e.transferCount)} переводов · ${fmt(e.observedSol)} SOL</small></summary>
    <div class="body">${id(e.from)}${id(e.to)}<small>Первый перевод · ${utc(e.firstAt)} · последний · ${utc(e.lastAt)}</small></div>
    </details>`).join("");
  const pathsHtml=paths=>paths.slice(0,100).map(p=>`<details><summary>${short(p.root)} → ${short(p.recipient)}
    <small>${fmt(p.hopCount)} переводов · ${fmt(p.intermediateWalletCount)} промежуточных покупателей</small></summary>
    <div class="body">${labelBadge(p.root,walletLabels)}<p>${p.wallets.map(id).join(" → ")}</p>
    ${p.edges.map(e=>`<p>${id(e.from)} → ${id(e.to)}
      <small>Переводов · ${fmt(e.transferCount)} · наблюдаемый объём · ${fmt(e.observedSol)} SOL
      · первое наблюдение · ${utc(e.firstAt)} · последнее · ${utc(e.lastAt)}</small></p><small>Первая подходящая транзакция</small>${id(e.firstSignature)}`).join("")}
    </div></details>`).join("");
  const threeHops=pathsHtml(g.threeHopPaths),multiHops=pathsHtml(g.multiHopPaths);
  return `<h2>Граф переводов SOL</h2>
    <div class="grid">${metric("Переводов в выборке",fmt(g.observedInboundTransferCount))}
      ${metric("Внутренних переводов",fmt(g.internalTransferCount))}
      ${metric("Внешних отправителей",fmt(g.externalFunderCount))}
      ${metric("Покупателей с внешним финансированием",fmt(g.externallyFundedBuyerCount))}
      ${metric("Объём внешнего финансирования",fmt(g.externalObservedSol)+" SOL")}
      ${metric("Покрытие проекциями кошельков",pct(g.currentWalletProjectionPct))}
      ${metric("Двухадресных циклов",fmt(g.cycle2Count))}
      ${metric("Трёхадресных циклов",fmt(g.cycle3Count))}
      ${metric("Маршрутов из трёх переводов",fmt(g.threeHopPathCount))}
      ${metric("Маршрутов из 4–6 переводов",fmt(g.multiHopPathCount))}</div>
    <small>${status} Отслеживается ${fmt(g.trackedBuyerCount)} из ${fmt(g.candidateBuyerCount)} покупателей.
    ${g.trackedWalletsTruncated?"Граф ограничен первыми 100 покупателями по объёму; часть связей не включена.":""}
    ${g.relayPathsTruncated?"Вывод двухшаговых маршрутов достиг лимита; список цепочек усечён.":""}
    ${g.creatorFundersTruncated?"Список отправителей, финансировавших создателя, усечён.":""}
    Цикл — последовательность направленных переводов между адресами, а не доказательство возврата тех же монет.
    Сумма по рёбрам не является трассировкой капитала.</small>
    ${cycles?'<h3>Найденные циклы</h3>'+cycles:""}
    ${edges?'<h3>Внутренние направленные связи</h3>'+edges:""}
    ${threeHops?'<h3>Цепочки из трёх переводов</h3>'+threeHops:""}
    ${g.threeHopPathsTruncated?"<small>Поиск трёхшаговых цепочек ограничен. Итог неполный.</small>":""}
    ${multiHops?'<h3>Многошаговые маршруты (4–6 переводов)</h3>'+multiHops:""}
    ${g.multiHopPathCount>g.multiHopPaths.length?"<small>Показаны первые "+fmt(g.multiHopPaths.length)+" маршрутов из "+fmt(g.multiHopPathCount)+".</small>":""}
    ${g.multiHopPathsTruncated?"<small>Поиск многошаговых маршрутов достиг лимита расширений или результатов; покрытие неполное.</small>":""}
  `;
}

function crossLaunchFunding(x, walletLabels) {
  if (!x) return "";
  const status={
    history_unavailable:"История прошлых запусков недоступна для сопоставления.",
    no_prior_launches:"В доступной базе не найдено подходящих прошлых запусков.",
    current_funding_unavailable:"Текущая выборка переводов недоступна.",
    prior_funding_unavailable:"Для прошлых запусков нет пригодной истории переводов.",
    partial_recurrence_observed:"Повторяющиеся источники обнаружены, но покрытие истории или проекций неполное.",
    partial_coverage:"Покрытие неполное. Отсутствие повторяющихся источников не подтверждено.",
    recurrence_observed:"Повторяющиеся источники наблюдались в нескольких запусках.",
    no_recurring_funding_sources:"В доступных полностью покрытых выборках повторяющиеся источники не выявлены.",
  }[x.status]??"Статус покрытия неизвестен.";
  const funders=x.recurrentFunders.map(f=>`<details><summary>${short(f.sender)} · ${fmt(f.launchCount)} запусков
    <small>Получателей · ${fmt(f.uniqueRecipientCount)} · текущий запуск · ${f.presentInCurrentLaunch?"да":"нет"}
    · доля покупок текущих получателей · ${pct(f.currentRecipientBuySharePct)}</small></summary>
    <div class="body"><small>Адрес источника</small>${id(f.sender)}${labelBadge(f.sender,walletLabels)}
    <p>Роль отправителя · ${escape(f.senderRole)}<br>Пар получатель/запуск · ${fmt(f.recipientLaunchPairs)}
    <br>Объём наблюдаемых переводов по всем запускам · ${fmt(f.observedSolAcrossLaunches)} SOL</p>
    ${f.launches.map(l=>`<section><small>${l.current?"Текущий запуск":"Предыдущий запуск"} · ${utc(l.created)}</small>${id(l.mint)}
      <p>Роль · ${escape(l.senderRole)} · получателей · ${fmt(l.recipientCount)}
      <br>Объём переводов · ${fmt(l.observedSol)} SOL · доля покупок отслеживаемых получателей · ${pct(l.recipientBuySharePct)}</p>
      ${l.recipients.map(id).join("")}</section>`).join("")}</div></details>`).join("");
  const relays=x.recurrentRelayRoots.map(r=>`<details><summary>${short(r.root)} · ${fmt(r.launchCount)} запусков
    <small>Цепочек · ${fmt(r.pathCount)} · промежуточных кошельков · ${fmt(r.viaWalletCount)}
    · конечных покупателей · ${fmt(r.recipientWalletCount)}</small></summary>
    <div class="body"><small>Внешний источник</small>${id(r.root)}${labelBadge(r.root,walletLabels)}
    ${r.launches.map(l=>`<section><small>${l.current?"Текущий запуск":"Предыдущий запуск"} · ${utc(l.created)}</small>${id(l.mint)}
      <p>Цепочек · ${fmt(l.pathCount)}</p>
      ${l.examples.map(e=>`<p>${id(r.root)} → ${id(e.via)} → ${id(e.recipient)}
        <small>Первый входящий перевод · ${utc(e.sourceAt)} · перевод-посредник · ${utc(e.relayAt)}</small></p>`).join("")}</section>`).join("")}
    </div></details>`).join("");
  const rootsHtml=roots=>roots.map(r=>`<details><summary>${short(r.root)} · ${fmt(r.launchCount)} запусков
    <small>Маршрутов · ${fmt(r.pathCount)} · максимум переводов · ${fmt(r.maxHopCount)}
    · промежуточных покупателей · ${fmt(r.intermediateWalletCount)}</small></summary>
    <div class="body"><small>Внешний источник</small>${id(r.root)}${labelBadge(r.root,walletLabels)}
    ${r.launches.map(l=>`<section><small>${l.current?"Текущий запуск":"Предыдущий запуск"} · ${utc(l.created)}</small>${id(l.mint)}
      <p>Маршрутов · ${fmt(l.pathCount)} · максимум переводов · ${fmt(l.maxHopCount)}</p>
      ${l.examples.map(e=>`<p>${e.wallets.map(id).join(" → ")}
        <small>Переводов · ${fmt(e.hopCount)} · временной диапазон · ${utc(e.edges[0]?.firstAt)} — ${utc(e.edges[e.edges.length-1]?.lastAt)}</small></p><small>Первые подписи по шагам</small>${e.edges.map(edge=>id(edge.firstSignature)).join("")}`).join("")}
    </section>`).join("")}</div></details>`).join("");
  const creators=x.recurrentCreatorFunders.map(f=>`<details><summary>${short(f.sender)} · ${fmt(f.launchCount)} запусков
    <small>Наблюдаемые переводы создателю · ${fmt(f.observedSolAcrossLaunches)} SOL</small></summary>
    <div class="body">${id(f.sender)}${labelBadge(f.sender,walletLabels)}${f.launches.map(l=>`<p>${l.current?"Текущий":"Предыдущий"} запуск · ${utc(l.created)}
      · переводов · ${fmt(l.transferCount)} · ${fmt(l.observedSol)} SOL</p>${id(l.mint)}`).join("")}</div></details>`).join("");
  return `<h2>Повторяющиеся цепочки финансирования между запусками</h2>
    <div class="grid">${metric("Запусков рассмотрено",fmt(x.launchesExamined))}
      ${metric("Покрытие проверкой истории",pct(x.fundingEvidenceCoveragePct))}
      ${metric("Покрытие проекциями кошельков",pct(x.walletProjectionCoveragePct))}
      ${metric("Повторных источников",fmt(x.recurrentFundingSourceCount))}
      ${metric("Повторных корней цепочек",fmt(x.recurrentRelayRootCount))}
      ${metric("Повторных источников цепочек из трёх переводов",fmt(x.recurrentThreeHopRootCount))}
      ${metric("Повторных корней многошаговых маршрутов",fmt(x.recurrentMultiHopRootCount))}
      ${metric("Повторных источников финансирования создателя",fmt(x.recurrentCreatorFunderCount))}</div>
    <small>${status} Пригодная история переводов есть для ${fmt(x.launchesWithFundingEvidence)} запусков;
    прошлых запусков без неё · ${fmt(x.priorLaunchesFundingUnavailable)}.
    Актуальные проекции присутствуют в ${fmt(x.launchesWithCurrentWalletProjections)} запусках;
    полное покрытие отслеживаемых кошельков · ${fmt(x.launchesWithFullWalletProjectionCoverage)}.
    Усечённых графов · ${fmt(x.truncatedLaunchCount)}; запусков с ограниченным выводом relay-маршрутов · ${fmt(x.relayPathsTruncatedLaunchCount)};
    запусков с ограниченным списком источников создателя · ${fmt(x.creatorFundingSourcesTruncatedLaunchCount)};
    запусков с ограниченным поиском многошаговых маршрутов · ${fmt(x.multiHopPathsTruncatedLaunchCount)}.</small>
    ${funders?'<h3>Один источник — разные ранние покупатели</h3>'+funders:"<p>Повторные источники среди доступных выборок не выявлены.</p>"}
    ${relays?'<h3>Повторяющиеся цепочки из двух переводов</h3>'+relays:""}
    ${x.recurrentThreeHopRoots.length?'<h3>Повторяющиеся цепочки из трёх переводов</h3>'+rootsHtml(x.recurrentThreeHopRoots):""}
    ${x.recurrentMultiHopRoots.length?'<h3>Повторяющиеся многошаговые маршруты (4–6 переводов)</h3>'+rootsHtml(x.recurrentMultiHopRoots):""}
    ${creators?'<h3>Повторное финансирование создателя до запуска</h3>'+creators:""}
    <small>Повторение адреса-отправителя между запусками не доказывает общего владельца, координацию или манипуляцию.
    Наблюдаемые суммы переводов не означают трассировку тех же монет или капитала.
    Неполное покрытие не позволяет трактовать отсутствие совпадений как доказанное отсутствие связи.</small>`;
}

function crossDeveloperFunding(x, walletLabels) {
  if(!x)return "";
  const status={
    history_unavailable:"История запусков других разработчиков недоступна.",
    no_other_developer_launches:"В доступном окне не найдено подходящих запусков других разработчиков.",
    current_funding_unavailable:"Текущая выборка переводов недоступна; связи с текущим разработчиком проверить нельзя.",
    partial_connections_observed:"Общие источники с текущим разработчиком обнаружены, но покрытие неполное.",
    connections_observed:"Общие источники обнаружены у текущего и других разработчиков.",
    partial_shared_sources_observed:"Общие источники найдены между другими разработчиками, но покрытие неполное.",
    shared_sources_between_other_developers:"Общие источники обнаружены между другими разработчиками; связи с текущим не установлены.",
    partial_coverage:"Покрытие неполное. Отсутствие общих источников не подтверждено.",
    no_shared_funding_sources:"В доступных полностью покрытых выборках общие источники не выявлены.",
  }[x.status]??"Статус покрытия неизвестен.";
  const typeName={
    early_buyer_funding:"финансирование ранних покупателей",
    two_hop_relay:"цепочка из двух переводов",
    multi_hop_route:"многошаговый маршрут",
    creator_prelaunch_funding:"финансирование создателя до запуска",
  };
  const renderRoot=r=>`<details><summary>${short(r.root)} · ${fmt(r.creatorCount)} разработчиков
    <small>Запусков · ${fmt(r.launchCount)} · текущий разработчик · ${r.currentDeveloperIncluded?"да":"нет"}
    · типы наблюдений · ${r.evidenceTypes.map(t=>typeName[t]??t).join(", ")}</small></summary>
    <div class="body"><small>Общий адрес-источник</small>${id(r.root)}${labelBadge(r.root,walletLabels)}
    ${r.creators.map(c=>`<section><small>${c.currentDeveloper?"Текущий разработчик":"Другой разработчик"} · запусков · ${fmt(c.launchCount)}</small>
      ${id(c.creator)}
      <p>${c.evidenceTypes.map(t=>typeName[t]??t).join(" · ")}</p>
      ${c.launches.map(l=>`<div><small>${l.current?"Текущий запуск":"Другой запуск"} · ${utc(l.created)}</small>${id(l.mint)}
        <p>Прямые переводы покупателям · ${fmt(l.directTransferCount)} · получателей · ${fmt(l.directRecipientCount)}
        · объём прямых переводов · ${fmt(l.directObservedSol)} SOL
        <br>Двухшаговых цепочек · ${fmt(l.relayPathCount)}
        · многошаговых маршрутов · ${fmt(l.multiHopPathCount)}
        <br>Переводов создателю до запуска · ${fmt(l.creatorFundingTransferCount)}
        · объём · ${fmt(l.creatorObservedSol)} SOL</p>
        ${l.directRecipients.map(id).join("")}
        ${l.examples.map(e=>`<p><small>${typeName[e.type]??e.type} · ${fmt(e.hopCount)} переводов</small>
          ${e.wallets.map(id).join(" → ")}</p>`).join("")}
      </div>`).join("")}
    </section>`).join("")}</div></details>`;
  const current=x.currentDeveloperSharedSources.map(renderRoot).join("");
  const all=x.sharedSources.filter(r=>!r.currentDeveloperIncluded).map(renderRoot).join("");
  const pairs=x.currentDeveloperCreatorPairs.map(p=>`<details><summary>${short(p.creatorA)} ↔ ${short(p.creatorB)}
    <small>Общих источников · ${fmt(p.sharedRootCount)} · прямых · ${fmt(p.sharedDirectSourceCount)}
    · двухшаговых · ${fmt(p.sharedRelayRootCount)} · трёхшаговых · ${fmt(p.sharedThreeHopRootCount)} · 4–6 шагов · ${fmt(p.sharedMultiHopRootCount)}</small></summary>
    <div class="body">${id(p.creatorA)}${id(p.creatorB)}
      <small>Общие адреса-источники</small>${p.roots.map(id).join("")}</div></details>`).join("");
  return `<h2>Финансирование между разными разработчиками</h2>
    <div class="grid">${metric("Других разработчиков с данными",fmt(x.otherDeveloperCount))}
      ${metric("Общих источников",fmt(x.sharedFundingSourceCount))}
      ${metric("Связанных с текущим разработчиком",fmt(x.currentDeveloperSharedFundingSourceCount))}
      ${metric("Связанных разработчиков",fmt(x.currentDeveloperConnectedCreatorCount))}
      ${metric("Общих источников трёхшаговых маршрутов",fmt(x.sharedThreeHopRootCount))}
      ${metric("Общих многошаговых корней",fmt(x.sharedMultiHopRootCount))}
      ${metric("Покрытие истории переводов",pct(x.fundingEvidenceCoveragePct))}</div>
    <small>${status} Рассмотрено других запусков · ${fmt(x.launchesExamined)};
    пригодная история переводов · ${fmt(x.launchesWithFundingEvidence)};
    без пригодной истории · ${fmt(x.launchesFundingUnavailable)};
    усечение списка запусков · ${x.launchesTruncated?"да":"нет"};
    усечённых графов · ${fmt(x.truncatedLaunchCount)};
    покрытие текущих проекций отслеживаемых кошельков · ${pct(x.walletProjectionCoveragePct)}.</small>
    ${current?"<h3>Общие источники с текущим разработчиком</h3>"+current:
      "<p>Общие источники с текущим разработчиком в доступных данных не выявлены.</p>"}
    ${pairs?"<h3>Связанные пары разработчиков</h3>"+pairs:""}
    ${all?"<h3>Совпадения между другими разработчиками</h3>"+all:""}
    <small>Совпадение источника означает только повторение адреса в наблюдаемых переводах. Это может быть биржа, платёжный сервис, общий hot wallet или другой инфраструктурный адрес. Оно не доказывает общего владельца, координацию, инсайдерство, манипуляцию или причинную связь. Объёмы разных маршрутов не суммируются в прослеженный капитал.</small>`;
}

function patterns(p) {
  if (!p) return "";
  const {snipers:s,bundles:b,roundTrips:r,selling:x,history:h}=p;
  const examples=rows=>rows.map(t=>`<li>${id(t.wallet)}<small>Подпись</small>${id(t.signature)}</li>`).join("");
  const funders=groups=>groups.map(g=>`<p>Общий отправитель SOL</p>${id(g.sender)}
    <small>Связанные получатели в группе</small>${g.members.map(id).join("")}`).join("");
  return `<h2>Синхронные покупки</h2>
    <div class="grid">${metric("Вход за первые 5 с",fmt(s.fastBuyerCount))}
    ${metric("Вход в первые 2 слота",fmt(s.observedCount))}
    ${metric("Групп в одном слоте",fmt(b.sameSlotGroups))}
    ${metric("С общим отправителем SOL",fmt(b.groupsWithCommonSender))}</div>
    <small>Слот входа известен · ${fmt(s.earlyWithSlot)} из ${fmt(x.earlyWallets)}.
    ${s.conflict?"Найдены сделки раньше указанного слота запуска.":!s.anchor?"Нет достаточных данных о слоте запуска.":""}
    Синхронность и чаевые Jito сами по себе не подтверждают бандл.</small>
    ${s.examples.length ? `<details><summary>Покупатели в первых двух слотах</summary>
      <ol>${examples(s.examples)}</ol></details>`:""}
    ${b.examples.map(g=>`<details><summary>Слот ${fmt(g.slot)} · ${fmt(g.walletCount)} кошельков
      <small>Транзакций с чаевыми Jito · ${fmt(g.tippedTransactions)}. С данными о чаевых · ${fmt(g.tipSamples)}</small></summary>
      <div class="body">${funders(g.sharedFunding)}<ol>${examples(g.examples)}</ol></div></details>`).join("")}
    <h2>Быстрые циклы</h2>
    <div class="grid">${metric("Кошельков с 3+ циклами",fmt(r.walletCount))}
      ${metric("Доля оборота в токенах",pct(r.observedTurnoverPct))}</div>
    <small>Доля учитывает парные покупки и продажи за минуту. Такие циклы встречаются и при обычной торговле.</small>
    ${r.examples.map(t=>`<details><summary>${short(t.wallet)} · циклов ${fmt(t.cycles)}</summary>
     <div class="body">${id(t.wallet)}${t.examples.map(pair=>`<p>Покупка и продажа через ${fmt(pair.seconds)} с</p>
       ${id(pair.buy)}${id(pair.sell)}`).join("")}</div></details>`).join("")}
    <h2>Продажи ранних покупателей</h2>
    <section><strong>${x.burstObserved===null?"Мало данных":x.burstObserved?"Порог массовых продаж достигнут":"Порог в выборке не достигнут"}</strong>
      <p>Порог — как минимум 3 продавца и 20% объёма ранних покупок за 30 секунд.</p>
      <small>Максимум продавцов за 30 секунд · ${fmt(x.mostSellers)}</small>
      ${x.peak?`<p>Наибольшая доля при 3+ продавцах · ${pct(x.peak.earlyBuySharePct)}<br>
        Продавцов в этом окне · ${fmt(x.peak.sellerCount)}</p>
        <small>${utc(x.peak.from)} — ${utc(x.peak.to)}</small>
        <details><summary>Сделки в пиковом окне</summary><div class="body">${funders(x.peak.sharedFunding)}
        <ol>${examples(x.peak.examples)}</ol></div></details>`:""}
      <p>Прежние запуски создателя · ${fmt(h.bursts)} из ${fmt(h.evaluated)}
        ${h.observedRate===null?"":" · "+pct(h.observedRate*100)}</p>
      <small>Всего рассмотрено запусков · ${fmt(h.examined)}. Частота показывается от пяти пригодных запусков. Вероятность будущей распродажи неизвестна.</small>
    </section>
    <small>В группы ранних покупателей не входит известный создатель. Из анализа синхронности исключено неоднозначных транзакций · ${fmt(p.ambiguousSignatures)}.</small>`;
}

export function walletHtml(r) {
  const {observed:o,creator:c,window:w,coverage}=r;
  const anchor={stored_creation:"Создание по данным базы",first_observed_buy:"Первая видимая покупка",missing:"Нет точки отсчёта"};
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Кошельки · POTAPoff</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#101821;color:#edf5fe;font:16px/1.5 system-ui,sans-serif}
main{max-width:780px;margin:auto;padding:28px 16px 52px}header{color:#7ae6c3;font-weight:700;letter-spacing:.09em}
h1,h2,h3,p{margin:.55em 0}h1{font-size:clamp(26px,5vw,38px)}h2{font-size:20px;margin-top:28px}h3{font-size:16px}
small,footer{display:block;color:#afc3d6;font-size:14px}code{display:block;overflow-wrap:anywhere;color:#b7e0fb;font:14px/1.5 monospace;user-select:all}
section,details,.grid>div{background:#192634;border:1px solid #304155;border-radius:14px;margin:8px 0}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:20px 0}.grid>div{margin:0;min-width:0}
section,summary,.body,.grid>div{padding:14px}strong{display:block;overflow-wrap:anywhere;font-size:23px;font-variant-numeric:tabular-nums}
summary{cursor:pointer}summary small{margin:8px 0}b{float:right;color:#7ae6c3}em{color:#ffcd82;font-style:normal;font-weight:650}
meter{display:block;width:100%;height:10px;accent-color:#7ae6c3}ol{padding-left:20px}li{margin-bottom:16px}
footer{margin-top:24px}.body{border-top:1px solid #304155}.who{font-family:monospace}.wallet-label{color:#ffcd82;margin-top:4px}
</style></head><body><main>
<header>POTAPoff · SOLANA</header><h1>Кошельки на старте</h1>${id(r.tokenId)}
<p>${anchor[w.anchor]} · ${utc(w.start)}</p>
${w.launchTimeConflict?"<em>Время создания противоречит первой покупке.</em>":""}
<div class="grid">${metric("Покупателей за 5 мин",fmt(o.buyerCount))}
${metric("Доля пяти крупнейших",pct(o.topFiveBuySharePct))}
${metric("Адресов к проверке",fmt(o.reviewCount))}
${metric("Их доля покупок",pct(o.reviewBuySharePct))}</div>
<small>Доли рассчитаны по объёму видимых покупок в токенах. История может быть неполной.</small>
${w.followElapsed===false?"<em>24 часа с начала окна ещё не прошли.</em>":""}
<h2>Создатель по данным базы</h2><section>
${c.status==="conflict"?"<em>Источники расходятся. Привязка отключена.</em>":id(c.address)}
<p>Куплено за первые 5 минут · ${fmt(c.earlyBuyTokens)}<br>Прежних запусков в сравнении · ${fmt(c.priorLaunchesExamined)}</p>
${sale(c.observedSales)}</section>
${concentration(r.concentration)}
<section><h2>Smart Money · история запусков этого создателя</h2>
<div class="grid">
${metric("Проверено адресов",fmt(r.smartMoney.evaluatedCount))}
${metric("Доля проверенного объёма",pct(r.smartMoney.evaluatedBuySharePct))}
${metric("Прошли отбор",fmt(r.smartMoney.qualifiedCount))}
${metric("Исключены по связям",fmt(r.smartMoney.linkedCount))}
${metric("Доля покупок после исключений",pct(r.smartMoney.score))}
</div>
<p>Доля в объёме ранних покупок без создателя. Минимум три закрытых наблюдения за первые сутки, от двух третей положительных и суммарный плюс в SOL до комиссий. Общий отправитель не доказывает общего владельца.</p>
<p>${r.smartMoney.status==="incomplete_funding"?"Недостаточно данных о переводах.":r.smartMoney.score===null?"Недостаточно истории или окно ещё не завершено.":"Оценка по наблюдаемым сделкам. Полнота истории неизвестна."}</p>
${r.smartMoney.examples.map(p=>`<p>${id(p.wallet)} · положительных ${fmt(p.wins)} из ${fmt(p.launches)} · ${fmt(p.grossSol)} SOL до комиссий · ${p.linked?"есть связь":"связь не обнаружена"}</p>`).join("")}
</section>
${repeatHistory(r.repeatHistory,r.sources)}
${fundingGraph(r.fundingGraph,r.walletLabels)}
${crossLaunchFunding(r.crossLaunchFunding,r.walletLabels)}
${crossDeveloperFunding(r.crossDeveloperFunding,r.walletLabels)}
${walletLabelSection(r.walletLabels)}
${patterns(r.patterns)}
<h2>Ранние покупатели</h2>
<small>Актуальные данные по кошелькам · ${fmt(coverage.buyerProjectionsCurrent)} из ${fmt(o.buyerProfiles)}.
Раскройте адрес для просмотра сделок и переводов.</small>
${r.buyers.map(buyer).join("")||"<p>Доступных профилей нет.</p>"}
${r.buyersTruncated?"<small>Показана часть списка. Итоги охватывают всю выборку.</small>":""}
${r.fundingGroups.length ? "<h2>Общие отправители SOL</h2>"+r.fundingGroups.map(g=>
  `<details><summary>${short(g.sender)} · получателей ${fmt(g.recipientCount)}<small>Доля наблюдаемых покупок · ${pct(g.observedBuySharePct)}${g.broad?" · широкий охват":""}</small></summary>
    <div class="body"><small>Отправитель</small>${id(g.sender)}<small>Получатели в списке</small>${g.members.map(id).join("")}
    <small>Повторные покупатели среди получателей · ${fmt(g.repeatRecipientCount)} · их доля от текущих покупок · ${pct(g.repeatRecipientBuySharePct)}
    · доля внутри группы · ${pct(g.repeatRecipientGroupBuySharePct)} · прежних запусков · ${fmt(g.repeatPriorLaunchCount)}</small></div></details>`).join("") : ""}
<footer>Срез · ${escape(r.generatedAt)}. Продажи учитываются в пределах первых 24 часов. В карточке показаны до пяти примеров каждого типа переводов. Совпадение отправителя или времени покупки не доказывает общее владение или инсайдерство.</footer>
</main></body></html>`;
}
