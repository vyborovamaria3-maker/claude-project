export {publicExcerpt} from "./telegram-archive-read.ts";
// Topic, never a truth claim or a sentiment score: “liquidity is NOT locked” is about liquidity.
export function observedTopic(text:string):string|null {
  const topics:[RegExp,string][]=[[/ликвидност|ликвидн|liquidity|liquidit|\bLP\b/i,"ликвидность"],[/листинг|listing|listed|exchange listing/i,"листинг"],[/сжиган|сжига|token burn|burn(?:ed|ing) tokens?/i,"сжигание токенов"],[/аирдроп|эйрдроп|airdrop/i,"аирдроп"],[/обновлен|обновлён|обновля|релиз|release|update|roadmap/i,"обновление проекта"],[/объ[её]м торгов|trading volume|trade volume/i,"объём торгов"],[/цен[аыуе]|price|ралли|rally/i,"цена токена"]];
  return topics.find(([pattern])=>pattern.test(text))?.[1]??null;
}
