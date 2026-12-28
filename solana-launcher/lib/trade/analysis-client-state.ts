export type AnalysisRequest = { mint: string; controller: AbortController };

export function beginAnalysisRequest(
  previous: AnalysisRequest | null, mint: string
): AnalysisRequest | null {
  if (previous?.mint === mint && !previous.controller.signal.aborted) return null;
  previous?.controller.abort();
  return { mint, controller: new AbortController() };
}

export function analysisTarget(mint: string): string {
  return `/trade/analysis?mint=${encodeURIComponent(mint)}`;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function finiteFields(row: Record<string, unknown>, fields: string[]): boolean {
  return fields.every((key) => finite(row[key]));
}

function usablePreview(value: unknown): boolean {
  if (!record(value) || value.provider !== "helius-getTransactionsForAddress" ||
      value.mode !== "single-page-pump-proof-preview" || value.status !== "partial" ||
      typeof value.hasMore !== "boolean") return false;
  const counts = [value.pageLimit,value.recordsRead,value.version1Rows,value.verifiedPumpAmmSwaps,value.verifiedSolSwaps,value.verifiedOtherQuoteSwaps,value.unsupportedRows,value.malformedRows];
  if (!counts.every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) return false;
  const limit=value.pageLimit as number,read=value.recordsRead as number;
  if (limit<1 || limit>100 || read>limit || (value.version1Rows as number)>read || (value.verifiedPumpAmmSwaps as number)>(value.verifiedSolSwaps as number)+(value.verifiedOtherQuoteSwaps as number) || (value.verifiedSolSwaps as number)+(value.verifiedOtherQuoteSwaps as number)+(value.unsupportedRows as number)+(value.malformedRows as number)!==read) return false;
  if (!Array.isArray(value.observedTransactions) || value.observedTransactions.length > read ||
      !value.observedTransactions.every(row => record(row) && typeof row.signature === "string" &&
        /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(row.signature) && finite(row.timestamp) &&
        (row.slot === null || finite(row.slot)) && [null,"legacy",0,1].includes(row.version as null | string | number) &&
        ["unclassified","verified_sol_swap","verified_other_quote_swap"].includes(String(row.status)))) return false;
  return (value.sampleStart == null || finite(value.sampleStart)) && (value.sampleEnd == null || finite(value.sampleEnd));
}
// The renderer assumes numeric wallet/trade/summary fields. Reject malformed or
// stale cached NDJSON before mounting result components instead of crashing.
export function isUsableAnalysisFinal(value: unknown, mint: string): boolean {
  if (!record(value) || value.mint !== mint || !record(value.summary) ||
      !finiteFields(value.summary, ["totalVolumeSol", "totalTrades", "uniqueWallets"]) ||
      !Array.isArray(value.wallets) || !Array.isArray(value.bundles) ||
      !Array.isArray(value.timeline) || !Array.isArray(value.trades) ||
      (value.previewCoverage !== undefined && !usablePreview(value.previewCoverage))) return false;
  if (record(value.previewCoverage) && (value.summary.totalTrades !== value.previewCoverage.verifiedSolSwaps || value.trades.length !== value.previewCoverage.verifiedSolSwaps || value.wallets.length !== 0 || value.bundles.length !== 0 || value.truncated !== true)) return false;
  return value.wallets.every((wallet) => record(wallet) &&
    typeof wallet.address === "string" &&
    finiteFields(wallet, ["buys", "sells", "volumeSol", "pnlSol", "pnlPercent"]) &&
    (wallet.solBalance == null || finite(wallet.solBalance))) &&
    value.bundles.every((bundle) => record(bundle) && typeof bundle.id === "string" &&
      finiteFields(bundle, ["size", "totalVolumeSol"]) &&
      Array.isArray(bundle.wallets) && bundle.wallets.every((wallet) => typeof wallet === "string")) &&
    value.trades.every((trade) => record(trade) && typeof trade.w === "string" &&
      (trade.t === 0 || trade.t === 1) && finiteFields(trade, ["ts", "s", "n", "p"]) &&
      (trade.u == null || finite(trade.u)));
}

export function formatAnalysisFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : "Ошибка анализа";
  if (/Helius API key not configured/i.test(message)) {
    return "Источник истории трейдов Helius не настроен. Адрес сохранён, но анализ не выполнен.";
  }
  if (/fetch failed|ECONN|ETIMEDOUT|ENETUNREACH|ENOTFOUND|HELIUS_BUDGET_EXCEEDED/i.test(message)) {
    return "Не удалось получить историю трейдов. Адрес сохранён; повторите после подключения источника.";
  }
  if (/HTTP 401|HTTP 403/i.test(message)) {
    return "Для анализа требуется действующая сессия или доступ к источнику.";
  }
  if (/https?:\/\/|(?:api.?key|password|token|secret)\s*[:=]/i.test(message)) {
    return "Источник истории трейдов вернул ошибку. Повторите после проверки подключения.";
  }
  return message.length <= 300 ? message : "Источник истории трейдов вернул ошибку.";
}
