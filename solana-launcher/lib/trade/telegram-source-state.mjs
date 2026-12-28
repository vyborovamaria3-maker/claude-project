// Classify a stored Telegram timeline without claiming live coverage.
export function classifyTelegramTimeline(value) {
  const unknown = { status: "unavailable", collectorConfigured: null, collectorRunning: null, timeline: null };
  if (!value || typeof value !== "object" || !Array.isArray(value.timeline)) return unknown;
  const mentions = value.mentions;
  if (!Number.isSafeInteger(mentions) || mentions < 0 || (mentions < value.timeline.length) || value.timeline.some(row => row?.platform !== "telegram")) return unknown;
  const raw = value.meta?.telegramCollector;
  // These flags describe ONLY the server background archiver. On-demand public checks
  // have their own signed result and cannot be inferred from these flags or row counts.
  const flags = [raw?.configured, raw?.session_configured, raw?.public_web_configured];
  const collectorConfigured = flags.some(x => x === true) ? true : flags.every(x => x === false) ? false : null;
  const collectorRunning = typeof raw?.running === "boolean" ? raw.running : null;
  // Empty retained sample never establishes absence of Telegram mentions in the world.
  if (!value.timeline.length) return {
    status: mentions > 0 ? "stored_no_rows" : "stored_empty",
    collectorConfigured, collectorRunning, timeline: null
  };
  return { status: "stored_records", collectorConfigured, collectorRunning, timeline: value };
}
export function telegramArchiveWarning(state) {
  if (state.status === "unavailable") return "Архив Telegram: сохранённые данные получить не удалось.";
  if (state.status === "stored_no_rows") return "Архив Telegram: есть сведения о записях, но сами записи не получены.";
  if (state.status === "stored_empty") return "Архив Telegram: в этой выборке нет сохранённых упоминаний по адресу. Это не результат поиска по публичным каналам.";
  return "Архив Telegram: показаны ранее сохранённые записи по этому адресу.";
}
