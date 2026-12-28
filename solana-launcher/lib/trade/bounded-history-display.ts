// Only describe an already received, mint-scoped bounded preview. No fetch.
export type BoundedHistoryDisplay = {
  recordsRead:number;pageLimit:number;verifiedSolSwaps:number;verifiedOtherQuoteSwaps:number;
  hasMore:boolean;fetchedAt:number;text:string;
};
const obj=(x:unknown):Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:{};
const count=(v:unknown,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=max;
export function describeBoundedHistory(input:unknown,mint:string):BoundedHistoryDisplay|null {
 const row=obj(input),c=obj(row.coverage),fetchedAt=row.fetchedAt,limit=c.pageLimit,read=c.recordsRead;
 if(row.mint!==mint||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)||c.provider!=="helius-getTransactionsForAddress"||c.mode!=="single-page-pump-proof-preview"||c.status!=="partial"||
    !count(limit,100)||limit<1||!count(read,limit)||!count(c.verifiedSolSwaps,read)||!count(c.verifiedOtherQuoteSwaps,read)||!count(c.unsupportedRows,read)||!count(c.malformedRows,read)||
    c.verifiedSolSwaps+c.verifiedOtherQuoteSwaps+c.unsupportedRows+c.malformedRows!==read||typeof c.hasMore!=="boolean"||
    typeof fetchedAt!=="number"||!Number.isFinite(fetchedAt)||fetchedAt<=0||fetchedAt>4_102_444_800_000)return null;
 const text=`Последняя выборка Helius: ${read} транзакций (лимит ${limit}); подтверждено SOL-сделок: ${c.verifiedSolSwaps}, сделок с другой котировкой: ${c.verifiedOtherQuoteSwaps}. Полная история не проверена.`;
 return {recordsRead:read,pageLimit:limit,verifiedSolSwaps:c.verifiedSolSwaps,verifiedOtherQuoteSwaps:c.verifiedOtherQuoteSwaps,hasMore:c.hasMore,fetchedAt,text};
}
