/** Runtime boundary for provider numbers: do not coerce missing or boolean values to zero. */
export function finiteDisplayNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > 64 || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatDisplayUsd(value: unknown): string {
  const n = finiteDisplayNumber(value);
  if (n === null || n < 0) return "-";
  if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return "$" + (n / 1e3).toFixed(2) + "K";
  if (n > 0 && n < 0.01) return "$" + (n < 1e-12 ? n.toExponential(3) : n.toLocaleString("en-US", {useGrouping:false,maximumFractionDigits:12}));
  return "$" + n.toFixed(2);
}

export function formatDisplayCount(value: unknown, maximumFractionDigits = 2): string {
  const n = finiteDisplayNumber(value);
  return n === null ? "-" : n.toLocaleString("ru-RU", {maximumFractionDigits});
}

export function formatDisplayRate(value: unknown, digits = 1, mayBePercent = false): string {
  const n = finiteDisplayNumber(value);
  if (n === null) return "-";
  const rate = mayBePercent && n > 1 ? n : n * 100;
  return Number.isFinite(rate) ? rate.toFixed(digits) + "%" : "-";
}

export function formatDisplayFixed(value: unknown, digits = 2): string {
  const n = finiteDisplayNumber(value);
  return n === null ? "-" : n.toFixed(digits);
}

export function formatDisplayDate(value: unknown): string {
  const n = finiteDisplayNumber(value);
  if (n === null) return "-";
  const date = new Date(n);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("ru-RU") : "-";
}
