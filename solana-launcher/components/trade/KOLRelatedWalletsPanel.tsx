"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, GitBranch, Loader2 } from "lucide-react";
import { siteDesign } from "@/lib/siteDesign";

type RelatedWallet = {
  sourceWallet: string;
  address: string;
  similarity_score: number;
  shared_tokens_count: number;
  co_activity_shared_tokens_30m?: number;
  co_activity_ratio_30m?: number;
  co_activity_min_gap_minutes?: number | null;
  co_activity_score?: number;
  co_activity_level?: string;
  first_interaction_date?: string | null;
  classification: string;
  ownership_claim: boolean;
};

type RelatedResponse = {
  items?: RelatedWallet[];
  ownershipClaim?: boolean;
  error?: string;
};

type WalletScore = {
  wallet: string;
  handle?: string;
  earlyEntryScore: number | null;
  earlyEntrySampleMints: number;
  medianLeadMinutesVsCohort: number | null;
  consistencyScore: number | null;
  consistencySampleTrades: number;
  historyComplete: boolean;
  lastSuccessfulSyncAt?: string | null;
  lastSyncStatus?: string | null;
  lastSyncAttemptAt?: string | null;
  winRatePct: number | null;
  profitableDaysPct: number | null;
  sampleConfidence: "low" | "medium" | "high";
};

type WalletScoreResponse = {
  items?: WalletScore[];
  methodology?: { earlyEntry?: string; consistency?: string; lookaheadGuard?: string };
  error?: string;
};

function shortAddress(value: string) {
  return value.length > 16 ? `${value.slice(0, 7)}…${value.slice(-6)}` : value;
}

export default function KOLRelatedWalletsPanel({ handle }: { handle: string }) {
  const [data, setData] = useState<RelatedWallet[]>([]);
  const [scores, setScores] = useState<WalletScore[]>([]);
  const [scoreError, setScoreError] = useState<string | null>(null);
  const [scoreMethodology, setScoreMethodology] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const uniqueScores = scores.filter(
    (score, index, all) =>
      all.findIndex((candidate) => candidate.wallet === score.wallet) === index,
  );

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      setData([]);
      setScores([]);
      setScoreError(null);
      setScoreMethodology(null);
      try {
        const response = await fetch(`/api/kols/related/${encodeURIComponent(handle)}`, { cache: "no-store" });
        const payload = (await response.json()) as RelatedResponse;
        if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
        if (!cancelled) setData(payload.items ?? []);

        try {
          const scoreResponse = await fetch(
            `/api/kols/wallet-scores?handle=${encodeURIComponent(handle)}&lookbackDays=90`,
            { cache: "no-store" },
          );
          const scorePayload = (await scoreResponse.json()) as WalletScoreResponse;
          if (!scoreResponse.ok) throw new Error(scorePayload.error || `Score HTTP ${scoreResponse.status}`);
          if (!cancelled) {
            setScores(scorePayload.items ?? []);
            setScoreMethodology(scorePayload.methodology?.lookaheadGuard ?? null);
          }
        } catch (scoreError) {
          if (!cancelled) {
            setScores([]);
            setScoreError(scoreError instanceof Error ? scoreError.message : "Wallet scores unavailable");
          }
        }
      } catch (loadError) {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : "Related wallets unavailable");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [handle]);

  return (
    <section className={`${siteDesign.page.compactContainerClassName} !pt-0`} data-tag="trade.kols_related_wallets">
      <div className="surface-panel rounded-2xl border border-bg-border p-4">
        <div className="flex items-start gap-2">
          <GitBranch className="mt-0.5 h-4 w-4 text-[color:var(--theme-secondary)]" />
          <div>
            <h2 className="text-sm font-semibold text-content">Possible related wallets</h2>
            <p className="mt-1 text-[11px] leading-5 text-content-muted">
              Поведенческое сходство и временная синхронность — только сигналы для проверки, а не доказательство общего владельца, инсайдерства или координации.
            </p>
          </div>
        </div>

        {loading ? <div className="mt-4 flex items-center gap-2 text-xs text-content-muted"><Loader2 className="h-4 w-4 animate-spin" /> Проверяю wallet graph…</div> : null}
        {error ? <div className="mt-4 flex items-center gap-2 text-xs text-danger"><AlertTriangle className="h-4 w-4" /> {error}</div> : null}
        {!loading && !error && data.length === 0 ? <div className="mt-4 text-xs text-content-muted">Связанные кандидаты пока не найдены.</div> : null}

        {scoreError ? (
          <div className="mt-4 rounded-xl border border-amber-400/20 bg-amber-400/5 p-3 text-[10px] leading-5 text-content-muted">
            Wallet scores unavailable: {scoreError}
          </div>
        ) : null}
        {!loading && !error && !scoreError && scores.length === 0 ? (
          <div className="mt-4 rounded-xl border border-bg-border bg-bg-elevated/30 p-3 text-[10px] leading-5 text-content-muted">
            No eligible wallet-score sample is available for this KOL yet.
          </div>
        ) : null}

        {scores.length ? (
          <div className="mt-4 space-y-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-content-faint">
              Historical wallet behaviour · 90 days · {uniqueScores.length} attributed wallet(s)
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              {uniqueScores.slice(0, 6).map((score) => (
                <div key={score.wallet} className="rounded-xl border border-bg-border bg-bg-elevated/40 p-3">
                  <div className="mb-3 truncate font-mono text-[10px] text-content-faint">
                    Wallet {shortAddress(score.wallet)}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <div className="text-[10px] text-content-muted">Early Entry Score</div>
                      <div className="mt-1 text-xl font-semibold text-content">
                        {score.earlyEntryScore == null ? "—" : `${score.earlyEntryScore.toFixed(1)}/100`}
                      </div>
                      <div className="mt-1 text-[10px] text-content-faint">
                        {score.earlyEntrySampleMints} comparable mints
                        {score.medianLeadMinutesVsCohort == null ? "" : ` · ${score.medianLeadMinutesVsCohort > 0 ? "+" : ""}${score.medianLeadMinutesVsCohort.toFixed(1)} min vs cohort median`}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-content-muted">Consistency Score</div>
                      <div className="mt-1 text-xl font-semibold text-content">
                        {score.consistencyScore == null ? "—" : `${score.consistencyScore.toFixed(1)}/100`}
                      </div>
                      <div className="mt-1 text-[10px] text-content-faint">
                        {score.historyComplete
                          ? `${score.consistencySampleTrades} fully priced FIFO closes · ${score.sampleConfidence} sample`
                          : "full wallet backfill not complete · score withheld"}
                      </div>
                    </div>
                  </div>
                  <div className="mt-2 text-[10px] leading-4 text-content-faint">
                    {score.lastSuccessfulSyncAt
                      ? `Last successful wallet sync: ${new Date(score.lastSuccessfulSyncAt).toLocaleString()}`
                      : "No successful wallet sync recorded"}
                    {score.lastSyncStatus === "error" ? " · latest sync attempt failed" : ""}
                  </div>
                </div>
              ))}
            </div>
            {uniqueScores.length > 6 ? (
              <div className="text-[10px] text-content-faint">
                Showing 6 of {uniqueScores.length} attributed wallets.
              </div>
            ) : null}
            <div className="text-[10px] leading-5 text-content-faint">
              Early entry compares only against other eligible KOL wallets seen trading the same mint. Consistency is sample-adjusted and based on closed, priced sells; low sample counts are not predictive.
              {scoreMethodology ? ` ${scoreMethodology}` : ""}
            </div>
          </div>
        ) : null}

        {data.length ? (
          <div className="mt-4 grid gap-2 md:grid-cols-2">
            {data.map((wallet) => (
              <div key={`${wallet.sourceWallet}:${wallet.address}`} className="rounded-xl border border-bg-border bg-bg-elevated/40 p-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono text-xs text-content">{shortAddress(wallet.address)}</span>
                  <span className="rounded-full border border-amber-400/20 bg-amber-400/10 px-2 py-1 text-[9px] font-semibold text-amber-300">possible</span>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2 text-[10px] text-content-muted">
                  <div>Token overlap <span className="font-mono text-content">{(wallet.similarity_score * 100).toFixed(1)}%</span></div>
                  <div>Shared tokens <span className="font-mono text-content">{wallet.shared_tokens_count}</span></div>
                  <div>Co-activity score <span className="font-mono text-content">{wallet.co_activity_score == null ? "—" : wallet.co_activity_score.toFixed(1)}</span></div>
                  <div>Same-mint ≤30m <span className="font-mono text-content">{wallet.co_activity_shared_tokens_30m ?? 0}</span></div>
                </div>
                <div className="mt-2 text-[9px] leading-4 text-content-faint">
                  {wallet.co_activity_level?.replaceAll("_", " ") || "no temporal classification"}
                  {wallet.co_activity_min_gap_minutes == null ? "" : ` · nearest gap ${wallet.co_activity_min_gap_minutes.toFixed(1)} min`}
                </div>
                <div className="mt-2 truncate font-mono text-[9px] text-content-faint">via {shortAddress(wallet.sourceWallet)}</div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
