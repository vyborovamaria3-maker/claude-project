// Classify a stored Telegram timeline without claiming live coverage.
export function classifyTelegramTimeline(value) {
  const unknown = { status: "unavailable", collectorConfigured: null, collectorRunning: null, timeline: null };
  if (!value || typeof value !== "object" || !Array.isArray(value.timeline)) return unknown;
  const mentions = value.mentions;
  if (!Number.isSafeInteger(mentions) || mentions < 0 || (value.timeline.length > 0 && mentions === 0)) return unknown;
  const raw = value.meta?.telegramCollector;
  const known = typeof raw?.configured === "boolean" ||
    typeof raw?.session_configured === "boolean" || typeof raw?.public_web_configured === "boolean";
  const collectorConfigured = known ? Boolean(raw.configured || raw.session_configured || raw.public_web_configured) : null;
  const collectorRunning = typeof raw?.running === "boolean" ? raw.running : null;
  // Empty retained sample never establishes absence of Telegram mentions in the world.
  if (!value.timeline.length) return {
    status: mentions > 0 ? "stored_no_rows" : "stored_empty",
    collectorConfigured, collectorRunning, timeline: null
  };
  return { status: "stored_records", collectorConfigured, collectorRunning, timeline: value };
}
export function telegramArchiveWarning(state) {
  if (state.status === "unavailable") return "Telegram: источник недоступен или вернул некорректный ответ.";
  if (state.status === "stored_no_rows") return "Telegram: архив сообщил о найденных записях, но не вернул выборку.";
  if (state.status === "stored_empty") return state.collectorConfigured === false
    ? "Telegram: локальный архив пуст; сборщик не настроен. Это не означает отсутствия упоминаний."
    : "Telegram: в доступном локальном архиве нет совпадений; это не доказывает отсутствие упоминаний.";
  return state.collectorRunning === true
    ? "Telegram: показаны сохранённые записи; полнота live-сбора не подтверждена."
    : "Telegram: показаны только сохранённые записи; live-сбор не подтверждён.";
}
