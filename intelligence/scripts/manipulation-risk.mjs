// Descriptive review priority at the end of a launch's first five minutes.
// The base weight and the upgraded weight never apply to the same unit twice.
export const riskPolicy={
  version:"manipulation-risk-v1",minimumSwaps:6,minimumBuyers:3,
  weights:{cycles:40,groupedCycles:60,groupedBuyers:15,recurringBuyers:40},
  interpretation:"review_priority_not_probability",
};

function factor(weight,numerator,denominator){
  const share=denominator>0?Number(numerator)/Number(denominator):null;
  return {weight,share,points:share===null?null:weight*share};
}

export function manipulationRisk(summary,history){
  const gross=BigInt(summary.grossLamports);
  const overlap=BigInt(summary.groupedCycleLamports);
  const standalone=BigInt(summary.cycleLamports)-overlap;
  const {buyerCount,groupedBuyers}=summary;
  const repeated=history.wallets.size;
  const unresolved=groupedBuyers-repeated;
  const w=riskPolicy.weights;
  const blockers=[];
  if(summary.swaps<riskPolicy.minimumSwaps)blockers.push("too_few_swaps");
  if(buyerCount<riskPolicy.minimumBuyers)blockers.push("too_few_buyers");
  const sparse=blockers.length>0;
  if(groupedBuyers && !history.closed)blockers.push("no_completed_prior_launch");
  if(groupedBuyers && history.truncated)blockers.push("pair_search_truncated");

  // For incomplete history the unconfirmed buyers contribute only the base weight
  // to the lower bound. The upper bound assumes all could qualify for the upgrade.
  const factors={
    cycles:factor(w.cycles,standalone,gross),
    groupedCycles:factor(w.groupedCycles,overlap,gross),
    groupedBuyers:factor(w.groupedBuyers,unresolved,buyerCount),
    recurringBuyers:factor(w.recurringBuyers,repeated,buyerCount),
  };
  const rounded=x=>Math.round(Math.min(100,x)*100)/100;
  const low=Object.values(factors).reduce((sum,f)=>sum+(f.points??0),0);
  const high=low+(blockers.length && buyerCount?(w.recurringBuyers-w.groupedBuyers)*unresolved/buyerCount:0);
  return {score:blockers.length?null:rounded(low),blockers,
    bounds:sparse?null:{low:rounded(low),high:rounded(high)},factors,
    completedPriorLaunches:history.closed,priorPairCount:history.count,
    recurringBuyerCount:repeated,priorPairExamples:history.examples};
}

const reasons={
  too_few_swaps:"меньше 6 обменов",too_few_buyers:"меньше 3 покупателей",
  no_completed_prior_launch:"нет предыдущих окон",pair_search_truncated:"ограничен поиск пар",
};

export function riskTable(review){
  const lines=[
    "Приоритет проверки за первые 5 минут · 0–100 · не вероятность мошенничества",
    "Оценено "+review.riskSummary.scored+" · без балла "+review.riskSummary.unscored+
      " · без подтверждения "+review.excluded.unverified+" · нет сделок "+review.excluded.missing+
      " · ошибки данных "+review.excluded.invalid,
    "Вклад факторов · обычные циклы + циклы в группах + групповые покупки + повторное участие пар",
  ];
  const launches=[...review.launches].sort((a,b)=>
    (b.manipulationRisk.score??-1)-(a.manipulationRisk.score??-1) ||
    (b.manipulationRisk.bounds?.low??-1)-(a.manipulationRisk.bounds?.low??-1) ||
    a.mint.localeCompare(b.mint));
  for(const l of launches){
    const {score,bounds,blockers,factors}=l.manipulationRisk;
    const label=score!==null?score.toFixed(2):bounds?bounds.low+"–"+bounds.high:"—";
    const points=[factors.cycles,factors.groupedCycles,factors.groupedBuyers,factors.recurringBuyers];
    const parts=[l.mint,label];
    if(bounds)parts.push((score===null?"нижняя граница ":"")+points.map(f=>f.points.toFixed(2)).join(" + "));
    if(blockers.length)parts.push(blockers.map(b=>reasons[b]).join(", "));
    lines.push(parts.join(" · "));
  }
  return lines.join("\n");
}
