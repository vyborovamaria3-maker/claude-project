export const ANALYSIS_TABS = [
  { id: "overview", label: "Обзор", shortLabel: "Обзор", subtitle: "Сводка" },
  { id: "blockchain", label: "Блокчейн", shortLabel: "Chain", subtitle: "V3.4 · V3.5 · DEV · AI" },
  { id: "telegram", label: "Telegram", shortLabel: "TG", subtitle: "Каналы · Calls" },
  { id: "twitter", label: "X / Twitter", shortLabel: "X", subtitle: "Posts · KOLs" },
  { id: "kols", label: "KOLs / Smart Money", shortLabel: "KOLs", subtitle: "GMGN" },
  { id: "ai", label: "AI / EE", shortLabel: "AI", subtitle: "Cross-source" },
] as const;
export type AnalysisTab = (typeof ANALYSIS_TABS)[number]["id"];

export function normalizeAnalysisTab(value: string | null): AnalysisTab {
  return ANALYSIS_TABS.find((tab) => tab.id === value)?.id ?? "overview";
}

export function unifiedAnalysisTarget(
  mint: string, tab: AnalysisTab, search = ""
): string {
  const params = new URLSearchParams(search);
  if (mint.trim()) params.set("mint", mint.trim());
  else params.delete("mint");
  params.set("tab", tab);
  return "/trade/analysis?" + params.toString();
}
export const isValidAnalysisMint = (mint: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint);
export const shouldAutoAnalyze = (tab: AnalysisTab) => tab === "overview" || tab === "blockchain";

// No result should be treated as zero when source coverage is unknown.
export function summarizeKolRows(rows: Array<{ maker?: string | null; side?: string | null; amountUsd?: number | null }>, complete: boolean) {
  const missing = !complete;
  const knownAmounts = rows.every(row => (row.side === "buy" || row.side === "sell") && typeof row.amountUsd === "number" && Number.isFinite(row.amountUsd));
  return {
    count: missing && !rows.length ? null : rows.length,
    wallets: missing || rows.some(row => !row.maker || row.maker === "unknown") ? null : new Set(rows.map(row => row.maker)).size,
    net: missing || !knownAmounts ? null : rows.reduce((sum,row) => sum + (row.side === "buy" ? 1 : -1) * (row.amountUsd ?? 0), 0),
  };
}
