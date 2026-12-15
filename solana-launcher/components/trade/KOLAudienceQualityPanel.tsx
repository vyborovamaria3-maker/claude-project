"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Loader2, ShieldCheck } from "lucide-react";
import { siteDesign } from "@/lib/siteDesign";

type AudienceQualityResponse = {
  status?: string;
  handle?: string;
  error?: string;
  message?: string;
  profile?: { followers?: number | null };
  audience?: {
    aqs: number;
    organicRange: { low: number; high: number };
    confidence: "Low" | "Medium" | "High";
    flags: string[];
    metrics: {
      viewsSampleCount: number;
      viewsCoverage: number;
      avgViews: number;
      engagementPerFollower: number;
    };
  };
  sample?: {
    posts: number;
    viewsKnown: number;
    viewsCoverage: number;
    historyMode: string;
  };
};

const compact = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export default function KOLAudienceQualityPanel({ handle }: { handle: string }) {
  const [data, setData] = useState<AudienceQualityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      setData(null);
      try {
        const response = await fetch(
          `/api/kols/audience-quality?handle=${encodeURIComponent(handle)}`,
          { cache: "no-store" },
        );
        const payload = (await response.json()) as AudienceQualityResponse;
        if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
        if (!cancelled) setData(payload);
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Audience quality unavailable");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [handle]);

  const audience = data?.audience;
  const followers = data?.profile?.followers;

  return (
    <div className={siteDesign.page.compactContainerClassName}>
    <section className="surface-panel rounded-2xl border border-bg-border p-4" data-tag="trade.kols_audience_quality">
      <div className="flex items-start gap-2">
        <ShieldCheck className="mt-0.5 h-4 w-4 text-[color:var(--theme-secondary)]" />
        <div>
          <h2 className="text-sm font-semibold text-content">Audience Quality · Estimated organic audience (uncalibrated heuristic)</h2>
          <p className="mt-1 text-[11px] leading-5 text-content-muted">
            Heuristic estimate from public profile health, post reach and engagement. It has not been calibrated against independent follower audits. Individual followers are not inspected, so this is not a verified count of real people.
          </p>
        </div>
      </div>

      {loading ? (
        <div className="mt-4 flex items-center gap-2 text-xs text-content-muted">
          <Loader2 className="h-4 w-4 animate-spin" /> Анализирую публичные посты X…
        </div>
      ) : null}

      {error ? (
        <div className="mt-4 flex items-center gap-2 text-xs text-amber-300">
          <AlertTriangle className="h-4 w-4" /> {error}
        </div>
      ) : null}

      {!loading && !error && data?.status === "insufficient_profile_data" ? (
        <div className="mt-4 rounded-xl border border-amber-400/20 bg-amber-400/5 p-3 text-xs text-content-muted">
          {data.message || "Недостаточно достоверных данных профиля для оценки."}
          <div className="mt-1 text-[10px] text-content-faint">
            Posts sampled: {data.sample?.posts ?? 0} · views available: {data.sample?.viewsKnown ?? 0}
          </div>
        </div>
      ) : null}

      {!loading && !error && audience ? (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-bg-border bg-bg-elevated/40 p-3">
              <div className="text-[10px] uppercase tracking-wider text-content-faint">AQS</div>
              <div className="mt-1 text-2xl font-semibold text-content">{audience.aqs.toFixed(1)}<span className="text-xs text-content-faint">/100</span></div>
              <div className="mt-1 text-[10px] text-content-muted">{audience.confidence} confidence</div>
            </div>
            <div className="rounded-xl border border-bg-border bg-bg-elevated/40 p-3">
              <div className="text-[10px] uppercase tracking-wider text-content-faint">Estimated organic audience</div>
              <div className="mt-1 text-xl font-semibold text-content">
                {compact.format(audience.organicRange.low)}–{compact.format(audience.organicRange.high)}
              </div>
              <div className="mt-1 text-[10px] text-content-muted">
                heuristic only · {followers == null ? "—" : compact.format(followers)} total followers
              </div>
            </div>
            <div className="rounded-xl border border-bg-border bg-bg-elevated/40 p-3">
              <div className="text-[10px] uppercase tracking-wider text-content-faint">View coverage</div>
              <div className="mt-1 text-2xl font-semibold text-content">{(audience.metrics.viewsCoverage * 100).toFixed(0)}%</div>
              <div className="mt-1 text-[10px] text-content-muted">
                {audience.metrics.viewsSampleCount} posts with known views
              </div>
            </div>
          </div>
          {audience.flags.length ? (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {audience.flags.map((flag) => (
                <span key={flag} className="rounded-full border border-amber-400/20 bg-amber-400/5 px-2 py-1 text-[10px] text-amber-200">
                  {flag}
                </span>
              ))}
            </div>
          ) : (
            <div className="mt-3 text-[10px] text-emerald-300">No major profile-quality warning flags in the observed sample.</div>
          )}
          <div className="mt-3 text-[10px] leading-5 text-content-faint">
            Sample: {data.sample?.posts ?? 0} recent posts · {data.sample?.viewsKnown ?? 0} with view counts · {data.sample?.historyMode ?? "unknown"} timeline. Missing view counts are excluded, not treated as zero.
          </div>
        </>
      ) : null}
    </section>
    </div>
  );
}
