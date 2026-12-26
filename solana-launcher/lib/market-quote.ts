// Quote provenance is independent of the market snapshot's source and age.
export const SOL_QUOTE_TTL_MS = 30_000;

export function solQuoteStatus(timestamp: number | null | undefined, now = Date.now()) {
  if (timestamp == null || !Number.isFinite(timestamp) || timestamp <= 0 || timestamp > now) {
    return "estimated" as const;
  }
  return now - timestamp < SOL_QUOTE_TTL_MS ? "live" as const : "stale" as const;
}

export function solQuoteCacheControl(
  fallback: boolean, timestamp: number | null | undefined, now = Date.now(),
): string {
  if (fallback || solQuoteStatus(timestamp, now) !== "live" || timestamp == null) return "no-store";
  const seconds = Math.floor((SOL_QUOTE_TTL_MS - (now - timestamp)) / 1000);
  return seconds > 0 ? `public, max-age=${seconds}` : "no-store";
}

export function shouldRefreshMarketOverview(
  data: {
    meta: {
      updatedAt: number;
      solPriceUpdatedAt?: number | null;
    };
  } | null | undefined,
  isFetching: boolean,
  now = Date.now(),
  isVisible = true,
): boolean {
  if (!isVisible || isFetching) return false;
  if (!data) return true;
  const snapshotUpdatedAt = data.meta.updatedAt;
  return solQuoteStatus(data.meta.solPriceUpdatedAt, now) !== "live"
    || !Number.isFinite(snapshotUpdatedAt)
    || snapshotUpdatedAt <= 0
    || snapshotUpdatedAt > now
    || now - snapshotUpdatedAt >= SOL_QUOTE_TTL_MS;
}
