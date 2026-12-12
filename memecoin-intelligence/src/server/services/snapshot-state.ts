// A manual watchlist reading does not attest to collection coverage.
export function observedCount(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
export function readingDelta(current: number | null, previous: number | null): number | null {
  return current === null || previous === null ? null : current - previous;
}
export function totalRecordedCounts(values: readonly (number | null)[]): number | null {
  let total = 0;
  for (const value of values) {
    if (value === null || !Number.isSafeInteger(value) || value < 0) return null;
    total += value;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}
