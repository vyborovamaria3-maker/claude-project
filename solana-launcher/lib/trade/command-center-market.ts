import {finiteDisplayNumber,formatDisplayUsd} from "./display-number.ts";

export type MarketFields = {name?: string;symbol?: string;priceUsd?: unknown;marketCapUsd?: unknown;volume24hUsd?: unknown;liquidityUsd?: unknown;createdAt?: unknown;coverage?:{market?:boolean}};
export function marketCells(info: MarketFields, now: number) {
  const metrics: {label:string;value:string;title?:string}[]=[];
  for(const [label,raw,hint] of [
    ["Цена",info.priceUsd,"USD за токен"],
    ["Капитализация / FDV",info.marketCapUsd,"Источник может возвращать FDV вместо капитализации."],
    ["Ликвидность",info.liquidityUsd,"Ликвидность выбранной пары, USD"],
    ["Объём · 24 ч",info.volume24hUsd,"Объём за 24 часа, USD"]
  ] as const) {
    const n=finiteDisplayNumber(raw);
    if(n!==null && n>=0) metrics.push({label,value:formatDisplayUsd(n),title:hint});
  }
  const created=finiteDisplayNumber(info.createdAt);
  if(created!==null && created>=946684800000 && created<=now) {
    const minutes=Math.floor((now-created)/60000);
    metrics.push({label:"Возраст",value:minutes<60 ? minutes+" мин" : minutes<1440 ? Math.floor(minutes/60)+" ч" : Math.floor(minutes/1440).toLocaleString("ru-RU")+" дн.",title:new Date(created).toLocaleDateString("ru-RU")});
  }
  return metrics;
}
