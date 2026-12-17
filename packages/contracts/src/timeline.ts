import { canonicalJsonStringify } from "./canonical-json.js";
import type { EntityRef } from "./entity-registry.js";
import type { EvidenceRef } from "./evidence.js";
import { toUtcIso } from "./time.js";

export const TIMELINE_EVENT_KINDS = [
  "tweet_published", "tg_message_published", "chain_transaction",
  "trade_executed", "signal_detected", "signal_outcome",
] as const;

export type TimelineEventKind = (typeof TIMELINE_EVENT_KINDS)[number];
export type JsonValue = null | string | number | boolean | JsonValue[] | { [key: string]: JsonValue };

export type TimelineEvent = {
  schemaVersion: "timeline-v1";
  eventKey: string;
  kind: TimelineEventKind;
  occurredAt: string;
  observedAt: string;
  entityRefs: EntityRef[];
  evidenceRef: EvidenceRef;
  payload: { [key: string]: JsonValue };
};

export function buildTimelineEvent(input: {
  eventKey: string;
  kind: TimelineEventKind;
  occurredAt: Date | string;
  observedAt: Date | string;
  entityRefs: EntityRef[];
  evidenceRef: EvidenceRef;
  payload?: Record<string, JsonValue>;
}): TimelineEvent {
  if (typeof input.eventKey !== "string" || !input.eventKey.trim() || input.eventKey.length > 512) {
    throw new TypeError("eventKey is required and must be stable");
  }
  if (!(TIMELINE_EVENT_KINDS as readonly string[]).includes(input.kind)) {
    throw new TypeError("Unsupported timeline event kind");
  }
  if (!Array.isArray(input.entityRefs) || input.entityRefs.length === 0) {
    throw new TypeError("Timeline event requires entity provenance");
  }
  if (!input.evidenceRef?.sourceId || !input.evidenceRef?.sourceKind) {
    throw new TypeError("Timeline event requires evidence");
  }
  const { payload = {} } = input;
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new TypeError("Payload must be JSON-safe and an object");
  }
  try {
    canonicalJsonStringify(payload);
  } catch (cause) {
    throw new TypeError("Payload must be JSON-safe", { cause });
  }
  return {
    schemaVersion: "timeline-v1",
    eventKey: input.eventKey,
    kind: input.kind,
    occurredAt: toUtcIso(input.occurredAt),
    observedAt: toUtcIso(input.observedAt),
    entityRefs: [...input.entityRefs],
    evidenceRef: input.evidenceRef,
    payload,
  };
}
