import {verifyTgReceipt} from "@/lib/trade/tg-observed-receipt.mjs";
import {reservePrivateKeys, forBoundedQwen, onceArchiveRead} from "@/lib/trade/bounded-public-projection.mjs";
import {readXArchiveForGraph} from "@/lib/trade/x-archive-ai-db";
import {archiveModelFacts} from "@/lib/trade/x-archive-capsule.mjs";
import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import {PublicKey} from "@solana/web3.js";
import {requireProdAuth} from "@/lib/routeAuth";
import {checkRateLimit,getClientIp} from "@/lib/rateLimit";
import {readTokenAnalysisRequest,requestTokenAnalysis} from "@/lib/token-intelligence/on-demand-proxy.mjs";
import type { AnalysisSnapshot } from "@/lib/trade/intelligence-agent";
import {
  enrichSnapshotWithMemory,
  loadMemoryContext,
  researchCandidates,
  researchMeta,
  runBoundedResearch,
} from "@/lib/trade/intelligence-research-server";
import { buildProvenanceFeature, rebuildProvenanceSnapshot } from "@/lib/trade/intelligence-agent-provenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const AI_BASE = (process.env.MEMECOIN_INTELLIGENCE_URL || "http://host.docker.internal:3001").replace(/\/$/, "");
const API_KEY = process.env.MEMECOIN_INTELLIGENCE_API_KEY || process.env.INTERNAL_API_KEY || "";
const BACKEND_BASE = (process.env.BACKEND_URL || "http://backend:8000").replace(/\/$/, "");
const BACKEND_KEY = process.env.BACKEND_API_KEY || process.env.INTERNAL_API_KEY || "";
const REQUEST_BUDGET_MS = 112_000;
const MAX_DYNAMIC_RESEARCH_ROUNDS = 3;
const INTELLIGENCE_PROMPT_VERSION = "intelligence-qwen-v10-grounded-entry";
const SNAPSHOT_HARD_LIMITS = { features: 500, nodes: 4_000, edges: 8_000, evidence: 500 } as const;
const QWEN_SNAPSHOT_LIMITS = { features: 300, nodes: 240, edges: 600, evidence: 180 } as const;

type TimelineItem = {
  source_handle?: string | null;
  source_name?: string | null;
  text?: string;
  occurred_at?: string;
  metrics?: Record<string, unknown> | null;
};

type RequestBody = {
  telegramPublicReceipt?:string;
  includeXArchiveMetadata?:boolean;
  mint?: string;
  symbol?: string;
  tokenName?: string;
  timeline?: TimelineItem[];
  snapshot?: AnalysisSnapshot;
};

type QwenResult = {
  summary?: string;
  overallConfidence?: number;
  finalIntelligence?: Record<string, unknown>;
  entryAssessment?: Record<string, unknown>;
  sourceAssessments?: Record<string, unknown>;
  discoveredRelationships?: Array<{ source?: string; target?: string; confidence?: number }>;
  campaignHypothesis?: {
    likelyOriginators?: string[];
    amplifiers?: string[];
    label?: string;
    confidence?: number;
    narrative?: string;
  };
};

type QwenEnvelope = Record<string, unknown> & {
  result?: QwenResult;
  provider?: unknown;
  model?: unknown;
};

type AdvancedReport = Record<string, unknown> & {
  layers?: {
    dedicated_critic?: { required?: boolean };
    dynamic_research_budget?: { recommended_research_rounds?: number; recommended_entity_budget?: number };
    research_planner?: { candidates?: Array<{ entity?: string; expected_information_gain?: number }> };
    [key: string]: unknown;
  };
};

type ResearchRun = Awaited<ReturnType<typeof runBoundedResearch>>;
type SnapshotSize = { features: number; nodes: number; edges: number; evidence: number };
type GraphNode = AnalysisSnapshot["graph"]["nodes"][number];
type GraphEdge = AnalysisSnapshot["graph"]["edges"][number];

class SnapshotLimitError extends Error {
  size: SnapshotSize;
  limits: typeof SNAPSHOT_HARD_LIMITS;
  constructor(size: SnapshotSize) {
    super("snapshot_too_large");
    this.name = "SnapshotLimitError";
    this.size = size;
    this.limits = SNAPSHOT_HARD_LIMITS;
  }
}

function n(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : 0;
}

function stableId(item: TimelineItem, index: number) {
  return `social-${createHash("sha1").update(`${item.source_handle || item.source_name || "unknown"}|${item.occurred_at || ""}|${item.text || ""}|${index}`).digest("hex").slice(0, 24)}`;
}

function timelineMessages(timeline: TimelineItem[]) {
  return timeline.slice(0, 120).map((item, index) => {
    const metrics = item.metrics || {};
    const channel = String(item.source_handle || item.source_name || "unknown");
    const sentAt = item.occurred_at && Number.isFinite(Date.parse(item.occurred_at)) ? new Date(item.occurred_at).toISOString() : new Date().toISOString();
    return {
      id: stableId(item, index),
      channelId: channel.slice(0, 128),
      channelUsername: item.source_handle ? String(item.source_handle).replace(/^@/, "").slice(0, 128) : null,
      channelTitle: item.source_name ? String(item.source_name).slice(0, 256) : null,
      senderId: metrics.sender_id ? String(metrics.sender_id).slice(0, 128) : null,
      text: String(item.text || "").slice(0, 40_000),
      sentAt,
      editedAt: null,
      views: n(metrics.views),
      forwards: n(metrics.forwards),
      reactions: n(metrics.reactions),
      replyToMessageId: metrics.reply_to_message_id ? String(metrics.reply_to_message_id).slice(0, 128) : null,
      links: [],
    };
  }).filter((message) => message.text.trim().length > 0);
}

function publicEvidenceUrl(entry: AnalysisSnapshot["evidence"][number]) {
  if (!entry.url) return false;
  try {
    const url = new URL(entry.url);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return false;
    return entry.platform === "x"
      ? ["x.com", "twitter.com", "www.x.com", "www.twitter.com"].includes(url.hostname) && /^\/[A-Za-z0-9_]{1,15}\/status\/\d+\/?$/.test(url.pathname)
      : entry.platform === "telegram" && url.hostname === "t.me" && /^\/[A-Za-z][A-Za-z0-9_]{2,31}\/\d+\/?$/.test(url.pathname);
  } catch { return false; }
}

function snapshotMessages(snapshot: AnalysisSnapshot, evidence: AnalysisSnapshot["evidence"]) {
  return evidence.map((entry) => {
    const isX = entry.platform === "x";
    const sentAt = entry.timestamp && Number.isFinite(Date.parse(entry.timestamp)) ? new Date(entry.timestamp).toISOString() : snapshot.createdAt;
    return {
      id: entry.id.slice(0, 128),
      channelId: `${entry.platform}:${entry.source}`.slice(0, 128),
      channelUsername: entry.source.replace(/^@/, "").slice(0, 128),
      channelTitle: isX ? `X · ${entry.source}`.slice(0, 256) : entry.source.slice(0, 256),
      senderId: null,
      text: entry.text.slice(0, 40_000),
      sentAt,
      editedAt: null,
      views: 0,
      forwards: 0,
      reactions: 0,
      replyToMessageId: null,
      links: entry.url ? [entry.url].filter((url) => /^https?:\/\//i.test(url)).slice(0, 1) : [],
    };
  }).filter((message) => message.text.trim().length > 0);
}

function snapshotSize(snapshot: AnalysisSnapshot): SnapshotSize {
  return { features: snapshot.features.length, nodes: snapshot.graph.nodes.length, edges: snapshot.graph.edges.length, evidence: snapshot.evidence.length };
}

function validateSnapshot(body: RequestBody, mint: string) {
  const snapshot = body.snapshot;
  if (!snapshot) return null;
  if (snapshot.mint !== mint) throw new Error("snapshot_mint_mismatch");
  if (!Array.isArray(snapshot.features) || !snapshot.graph || !Array.isArray(snapshot.graph.nodes) || !Array.isArray(snapshot.graph.edges) || !Array.isArray(snapshot.evidence)) throw new Error("invalid_snapshot");
  const size = snapshotSize(snapshot);
  if (size.features > SNAPSHOT_HARD_LIMITS.features || size.nodes > SNAPSHOT_HARD_LIMITS.nodes || size.edges > SNAPSHOT_HARD_LIMITS.edges || size.evidence > SNAPSHOT_HARD_LIMITS.evidence) throw new SnapshotLimitError(size);
  if (!snapshot.rawSummary || !Number.isFinite(Date.parse(snapshot.createdAt))) throw new Error("invalid_snapshot");
  const nodes = snapshot.graph.nodes;
  const edges = snapshot.graph.edges;
  const nodeIds = new Set(nodes.map(n => n?.id));
  const evidenceIds = new Set(snapshot.evidence.map(e => e?.id));
  if (nodeIds.size !== nodes.length || evidenceIds.size !== snapshot.evidence.length ||
      nodes.some(n => !n || typeof n.id !== "string" || !n.id || !n.attributes || typeof n.label !== "string") ||
      snapshot.evidence.some(e => !e || typeof e.id !== "string" || !e.id || typeof e.source !== "string" || typeof e.text !== "string" || !["x", "telegram"].includes(e.platform)) ||
      edges.some(e => !e || typeof e.id !== "string" || !nodeIds.has(e.source) || !nodeIds.has(e.target) || !Array.isArray(e.evidenceIds) || e.evidenceIds.some(id => typeof id !== "string") || !Number.isFinite(e.confidence) || e.confidence < 0 || e.confidence > 1) ||
      new Set(edges.map(e => e.id)).size !== edges.length ||
      nodes.filter(n => n.type === "token" && n.attributes.mint === mint).length !== 1 ||
      nodes.filter(n => n.type === "token").length !== 1) throw new Error("invalid_snapshot_graph");
  if (snapshot.version === "partial-chain-ai-v1" &&
      (snapshot.graphVersion !== "partial-token-only-v1" || snapshot.graph.version !== "partial-token-only-v1" ||
       nodes.length !== 1 || edges.length !== 0 || snapshot.rawSummary.chainTruncated !== true ||
       snapshot.rawSummary.marketAvailable !== false)) throw new Error("invalid_partial_snapshot_graph");
  return snapshot;
}

const EDGE_PRIORITY: Record<GraphEdge["type"], number> = {
  calls: 800,
  mentions_wallet: 760,
  copies: 720,
  amplifies: 700,
  bundle_member: 660,
  shared_link: 620,
  mentions: 580,
  trades: 420,
};

function edgeScore(edge: GraphEdge, nodeById: Map<string, GraphNode>) {
  const source = nodeById.get(edge.source);
  const attributes = source?.attributes || {};
  const onChainSignal = edge.type === "trades"
    ? (attributes.wash === true ? 120 : 0) + (attributes.smart === true ? 90 : 0) + Math.min(60, Math.log10(Math.max(1, Number(attributes.volumeSol || 0))) * 20)
    : 0;
  return (EDGE_PRIORITY[edge.type] || 0) + edge.confidence * 100 + Math.min(25, edge.evidenceIds.length * 5) + onChainSignal;
}

function compactGraphForQwen(graph: AnalysisSnapshot["graph"], evidence: AnalysisSnapshot["evidence"], publicOnly: boolean): AnalysisSnapshot["graph"] {
  const evidenceIds = new Set(evidence.map(row => row.id));
  const groundedEdges = graph.edges.filter(edge =>
    edge.evidenceIds.every(id => evidenceIds.has(id))
    && (edge.evidenceIds.length > 0 || edge.type === "trades" || edge.type === "bundle_member"));
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const selectedNodeIds = new Set(graph.nodes.filter((node) => node.type === "token").map((node) => node.id));
  const selectedEdges: GraphEdge[] = [];
  const rankedEdges = groundedEdges.sort((left, right) => edgeScore(right, nodeById) - edgeScore(left, nodeById));
  for (const edge of rankedEdges) {
    if (selectedEdges.length >= QWEN_SNAPSHOT_LIMITS.edges) break;
    const source = nodeById.get(edge.source);
    const target = nodeById.get(edge.target);
    if (!source || !target) continue;
    const missing = new Set<string>();
    if (!selectedNodeIds.has(source.id)) missing.add(source.id);
    if (!selectedNodeIds.has(target.id)) missing.add(target.id);
    if (selectedNodeIds.size + missing.size > QWEN_SNAPSHOT_LIMITS.nodes) continue;
    selectedEdges.push(edge);
    selectedNodeIds.add(source.id);
    selectedNodeIds.add(target.id);
  }
  const nodePriority: Record<GraphNode["type"], number> = { token: 100, tg_channel: 90, x_account: 85, wallet: 80, bundle: 75, url: 60 };
  const remainingNodes = graph.nodes.filter((node) => !selectedNodeIds.has(node.id) && (!publicOnly || node.type === "wallet" || node.type === "bundle")).sort((left, right) => (nodePriority[right.type] || 0) - (nodePriority[left.type] || 0));
  for (const node of remainingNodes) {
    if (selectedNodeIds.size >= QWEN_SNAPSHOT_LIMITS.nodes) break;
    selectedNodeIds.add(node.id);
  }
  const nodes = graph.nodes.filter((node) => selectedNodeIds.has(node.id));
  const edges = selectedEdges.filter((edge) => selectedNodeIds.has(edge.source) && selectedNodeIds.has(edge.target));
  return {
    version: graph.version,
    nodes,
    edges,
    stats: {
      nodes: nodes.length,
      edges: edges.length,
      xAccounts: nodes.filter((node) => node.type === "x_account").length,
      tgChannels: nodes.filter((node) => node.type === "tg_channel").length,
      wallets: nodes.filter((node) => node.type === "wallet").length,
      bundles: nodes.filter((node) => node.type === "bundle").length,
      socialWalletLinks: edges.filter((edge) => edge.type === "mentions_wallet").length,
      sharedLinks: edges.filter((edge) => edge.type === "shared_link").length,
      copyEdges: edges.filter((edge) => edge.type === "copies").length,
      amplificationEdges: edges.filter((edge) => edge.type === "amplifies").length,
    },
  };
}

type QwenSnapshot = Omit<AnalysisSnapshot, "features" | "graph" | "evidence" | "rawSummary" | "provenance"> & {
  features: Array<Pick<AnalysisSnapshot["features"][number], "key" | "group" | "label" | "value" | "numericValue" | "confidence" | "observedAt" | "missing" | "note"> & { source: "derived" | "x" | "telegram" | "market" | "chain" }>;
  graph: AnalysisSnapshot["graph"];
  evidence: AnalysisSnapshot["evidence"];
  rawSummary: {
    xPosts: number; xRiskUniversePosts: number; telegramMessages: number; telegramMatchedBeforeLimit: number;
    trades: number; wallets: number; bundles: number; chainTruncated: boolean; marketAvailable: boolean; marketStale: boolean;
    originalFeatures: number; originalGraphNodes: number; originalGraphEdges: number; originalEvidence: number;
    qwenGraphNodes: number; qwenGraphEdges: number; qwenEvidence: number; qwenGraphCompacted: boolean;
  };
};

function qwenSnapshot(snapshot: AnalysisSnapshot): QwenSnapshot {
  const { provenance: _provenance, ...baseSnapshot } = snapshot as AnalysisSnapshot & { provenance?: unknown };
  const originalSize = snapshotSize(snapshot);
  const publicOnly = process.env.LOCAL_AI_SINGLE_PASS === "true";
  const evidence = snapshot.evidence
    .filter(row => !publicOnly || publicEvidenceUrl(row))
    .filter(row => row.text.trim().length > 0)
    .slice(0, QWEN_SNAPSHOT_LIMITS.evidence);
  const graph = compactGraphForQwen(snapshot.graph, evidence, publicOnly);
  const features = [...snapshot.features]
    .sort((left, right) => {
      const leftPriority = (left.key.startsWith("scores.") ? 2 : 0) + (left.key.startsWith("advanced.") ? 1 : 0);
      const rightPriority = (right.key.startsWith("scores.") ? 2 : 0) + (right.key.startsWith("advanced.") ? 1 : 0);
      return rightPriority - leftPriority || right.confidence - left.confidence;
    })
    .slice(0, QWEN_SNAPSHOT_LIMITS.features)
    .map((feature) => ({
      key: feature.key, group: feature.group, label: feature.label, value: feature.value, numericValue: feature.numericValue,
      source: ["derived", "x", "telegram", "market", "chain"].includes(feature.source) ? feature.source as "derived" | "x" | "telegram" | "market" | "chain" : "derived",
      confidence: feature.confidence, observedAt: feature.observedAt, missing: feature.missing, ...(feature.note ? { note: feature.note } : {}),
    }));
  return {
    ...baseSnapshot,
    featureCount: features.length,
    missingFeatureCount: features.filter((feature) => feature.missing).length,
    features,
    graph,
    evidence,
    rawSummary: {
      xPosts: snapshot.rawSummary.xPosts,
      xRiskUniversePosts: snapshot.rawSummary.xRiskUniversePosts,
      telegramMessages: snapshot.rawSummary.telegramMessages,
      telegramMatchedBeforeLimit: snapshot.rawSummary.telegramMatchedBeforeLimit,
      trades: snapshot.rawSummary.trades,
      wallets: snapshot.rawSummary.wallets,
      bundles: snapshot.rawSummary.bundles,
      chainTruncated: snapshot.rawSummary.chainTruncated,
      marketAvailable: snapshot.rawSummary.marketAvailable,
      marketStale: snapshot.rawSummary.marketStale,
      originalFeatures: originalSize.features,
      originalGraphNodes: originalSize.nodes,
      originalGraphEdges: originalSize.edges,
      originalEvidence: originalSize.evidence,
      qwenGraphNodes: graph.nodes.length,
      qwenGraphEdges: graph.edges.length,
      qwenEvidence: evidence.length,
      qwenGraphCompacted: graph.nodes.length !== originalSize.nodes || graph.edges.length !== originalSize.edges,
    },
  };
}

function aiPayload(snapshot: AnalysisSnapshot | null, timeline: TimelineItem[], mint: string, body: RequestBody, options: { role?: "analyst" | "critic"; priorConclusion?: string } = {}) {
  const packed = snapshot ? qwenSnapshot(snapshot) : null;
  const messages = snapshot && packed ? snapshotMessages(snapshot, packed.evidence) : timelineMessages(timeline);
  if (!snapshot && !messages.length) return null;
  const times = messages.map((message) => Date.parse(message.sentAt)).filter(Number.isFinite).sort((a, b) => a - b);
  return {
    messages,
    context: {
      tokenAddress: mint,
      symbol: body.symbol ? String(body.symbol).replace(/^\$/, "").slice(0, 32) : snapshot?.symbol || null,
      tokenName: body.tokenName ? String(body.tokenName).slice(0, 128) : snapshot?.tokenName || null,
      windowStart: times.length ? new Date(times[0]).toISOString() : null,
      windowEnd: times.length ? new Date(times[times.length - 1]).toISOString() : null,
      analysisMode: snapshot ? "full_intelligence" : "telegram_only",
      analysisRole: options.role || "analyst",
      priorConclusion: options.priorConclusion?.slice(0, 6_000) || null,
      ...(packed ? { intelligenceSnapshot: packed } : {}),
    },
    persist: false,
  };
}

async function runQwen(payload: NonNullable<ReturnType<typeof aiPayload>>, timeoutMs: number, localReceipt?: string): Promise<QwenEnvelope> {
  const response = await fetch(`${AI_BASE}/api/telegram-ai/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(localReceipt ? { "x-local-ai-receipt": localReceipt } : {}), ...(API_KEY ? { "x-api-key": API_KEY, authorization: `Bearer ${API_KEY}` } : {}) },
    body: JSON.stringify(payload),
    cache: "no-store",
    signal: AbortSignal.timeout(Math.max(5_000, timeoutMs)),
  });
  const result = (await response.json().catch(() => ({}))) as QwenEnvelope;
  if (!response.ok) {
    if (process.env.LOCAL_AI_SINGLE_PASS === "true") {
      const code = result.code === "ai_response_validation_failed_no_automatic_retry" ? result.code : response.status === 504 ? "ai_request_timeout" : "ai_provider_unavailable";
      throw Object.assign(new Error(code), { status: response.status, code });
    }
    const message = String(result.message || result.error || result.detail || `Qwen HTTP ${response.status}`);
    throw Object.assign(new Error(message), { status: response.status });
  }
  return result;
}

// Local explicit-click mode: one result/attempt per authenticated request receipt.
const LOCAL_AI_RECEIPT_TTL_MS = 120_000;
const LOCAL_AI_RECEIPT_LIMIT = 128;
type LocalAiReceipt = { fingerprint: string; promise: Promise<QwenEnvelope>; settledAt: number | null };
const localAiReceipts = new Map<string, LocalAiReceipt>();

function localAiReceiptKey(req: NextRequest): string | null {
  const requestId = req.headers.get("x-analysis-request-id") || "";
  const authorization = req.headers.get("authorization") || req.cookies.get("potapoff_access_token")?.value || "";
  if (!authorization || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(requestId)) return null;
  return createHash("sha256").update(authorization).update("\0").update(requestId).digest("hex");
}

function runLocalSinglePassQwen(payload: NonNullable<ReturnType<typeof aiPayload>>, timeoutMs: number, receipt: string): Promise<QwenEnvelope> {
  const now = Date.now();
  for (const [key, entry] of localAiReceipts) {
    if (entry.settledAt !== null && now - entry.settledAt > LOCAL_AI_RECEIPT_TTL_MS) localAiReceipts.delete(key);
  }
  const fingerprint = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const existing = localAiReceipts.get(receipt);
  if (existing) {
    if (existing.fingerprint !== fingerprint) throw Object.assign(new Error("ai_receipt_conflict"), { status: 409 });
    return existing.promise;
  }
  if (localAiReceipts.size >= LOCAL_AI_RECEIPT_LIMIT) throw Object.assign(new Error("ai_receipt_capacity_exhausted"), { status: 429 });
  const promise = runQwen(payload, timeoutMs, receipt);
  const entry: LocalAiReceipt = { fingerprint, promise, settledAt: null };
  localAiReceipts.set(receipt, entry);
  void promise.then(() => { entry.settledAt = Date.now(); }, () => { entry.settledAt = Date.now(); });
  return promise;
}

async function buildAdvancedReport(snapshot: AnalysisSnapshot, result: QwenEnvelope, options: { persist?: boolean; enrich?: boolean; role?: "analyst" | "critic"; timeoutMs?: number } = {}): Promise<AdvancedReport | null> {
  if (!BACKEND_KEY) return null;
  try {
    const response = await fetch(`${BACKEND_BASE}/api/v1/social/intelligence/advanced/report`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Backend-API-Key": BACKEND_KEY },
      body: JSON.stringify({ snapshot, ai_result: result.result || null, persist: options.persist ?? true, enrich: options.enrich ?? true, role: options.role || "analyst" }),
      cache: "no-store",
      signal: AbortSignal.timeout(options.timeoutMs || 8_000),
    });
    if (!response.ok) return null;
    return (await response.json()) as AdvancedReport;
  } catch { return null; }
}

async function persistMainMemory(snapshot: AnalysisSnapshot, analysisSnapshot: AnalysisSnapshot, result: QwenEnvelope) {
  if (!BACKEND_KEY) return { status: "disabled" };
  try {
    const response = await fetch(`${BACKEND_BASE}/api/v1/social/intelligence/memory`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Backend-API-Key": BACKEND_KEY },
      body: JSON.stringify({ snapshot, analysis_snapshot: analysisSnapshot, ai_result: result.result || null, provider: typeof result.provider === "string" ? result.provider : null, model: typeof result.model === "string" ? result.model : null, prompt_version: INTELLIGENCE_PROMPT_VERSION }),
      cache: "no-store",
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) return { status: "unavailable" };
    return (await response.json()) as Record<string, unknown>;
  } catch { return { status: "unavailable" }; }
}

async function persistCriticAudit(snapshotId: string, criticSnapshot: AnalysisSnapshot, priorConclusion: string, critic: QwenEnvelope) {
  if (!BACKEND_KEY) return { status: "disabled" };
  const advancedFeatures = criticSnapshot.features.filter((feature) => feature.key.startsWith("advanced."));
  try {
    const response = await fetch(`${BACKEND_BASE}/api/v1/social/intelligence/memory/audit`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Backend-API-Key": BACKEND_KEY },
      body: JSON.stringify({ snapshot_id: snapshotId, key: "critic_v1", payload: { prompt_version: INTELLIGENCE_PROMPT_VERSION, advanced_features: advancedFeatures, prior_conclusion: priorConclusion, result: critic.result || null, provider: typeof critic.provider === "string" ? critic.provider : null, model: typeof critic.model === "string" ? critic.model : null } }),
      cache: "no-store",
      signal: AbortSignal.timeout(4_000),
    });
    return { status: response.ok ? "stored" : "unavailable" };
  } catch { return { status: "unavailable" }; }
}

function compactPriorConclusion(result: QwenEnvelope) {
  const value = {
    summary: result.result?.summary || null,
    entryAssessment: result.result?.entryAssessment || null,
    sourceAssessments: result.result?.sourceAssessments || null,
    finalIntelligence: result.result?.finalIntelligence || null,
    campaignHypothesis: result.result?.campaignHypothesis || null,
    overallConfidence: result.result?.overallConfidence ?? null,
    discoveredRelationships: (result.result?.discoveredRelationships || []).slice(0, 25),
  };
  return JSON.stringify(value).slice(0, 6_000);
}

function remainingBudget(startedAt: number) { return Math.max(0, REQUEST_BUDGET_MS - (Date.now() - startedAt)); }

function advancedFeature(snapshot: AnalysisSnapshot, layer: string, value: unknown): AnalysisSnapshot["features"][number] {
  const serialized = JSON.stringify(value ?? null).slice(0, 600);
  return buildProvenanceFeature({ key: `advanced.${layer}`, group: "Advanced Intelligence", label: layer.replaceAll("_", " "), value: serialized, numericValue: null, source: "derived", confidence: 0.85, observedAt: snapshot.createdAt, missing: false, note: "Deterministic/historical advanced-intelligence layer; verify evidence before causal claims." });
}

function snapshotWithAdvancedReport(snapshot: AnalysisSnapshot, report: AdvancedReport | null) {
  if (!report?.layers) return snapshot;
  const existing = new Set(snapshot.features.map((item) => item.key));
  const additions = Object.entries(report.layers).filter(([key]) => !existing.has(`advanced.${key}`)).map(([key, value]) => advancedFeature(snapshot, key, value)).slice(0, Math.max(0, 300 - snapshot.features.length));
  if (!additions.length) return snapshot;
  const features = [...snapshot.features, ...additions];
  return { ...snapshot, featureCount: features.length, features, provenance: rebuildProvenanceSnapshot({ ...snapshot, features }).provenance };
}

function plannerCandidates(report: AdvancedReport | null) {
  const rows = report?.layers?.research_planner?.candidates || [];
  return rows.filter((row) => row.entity).sort((left, right) => Number(right.expected_information_gain || 0) - Number(left.expected_information_gain || 0)).map((row) => String(row.entity));
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  const localSinglePass = process.env.LOCAL_AI_SINGLE_PASS === "true";
  const auth=await requireProdAuth(req);if(auth)return auth;
  if(process.env.INTELLIGENCE_AI_ON_DEMAND_ENABLED==='true'){
    const rate=checkRateLimit('token-ai:'+getClientIp(req as unknown as Request),5,60);
    if(!rate.success)return NextResponse.json({error:'rate_limited'},{status:429});
    let mint: string;
    try{
      ({mint}=await readTokenAnalysisRequest(req));
      if(new PublicKey(mint).toBase58()!==mint)throw new Error('invalid_mint');
    }catch(error){
      const tooLarge=error instanceof Error&&error.message==='request_too_large';
      return NextResponse.json({error:tooLarge?'request_too_large':'invalid_mint'},{status:tooLarge?413:400});
    }
    try{return NextResponse.json(await requestTokenAnalysis(mint),{headers:{'Cache-Control':'private, no-store'}});}
    catch{return NextResponse.json({error:'token_analysis_unavailable',available:false},{status:503});}
  }
  let body: RequestBody;
  try { body = (await req.json()) as RequestBody; } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }
  if(!body||typeof body!=='object'||Array.isArray(body))return NextResponse.json({error:'invalid_json'},{status:400});
  const mint = String(body.mint || "").trim();
  const timeline = Array.isArray(body.timeline) ? body.timeline : [];
  if (!mint) return NextResponse.json({ error: "mint_required" }, { status: 400 });

  let snapshot: AnalysisSnapshot | null;
  try { snapshot = validateSnapshot(body, mint); }
  catch (error) {
    if (error instanceof SnapshotLimitError) return NextResponse.json({ error: error.message, snapshotSize: error.size, limits: error.limits }, { status: 400 });
    return NextResponse.json({ error: error instanceof Error ? error.message : "invalid_snapshot" }, { status: 400 });
  }

  const receipt = localSinglePass ? localAiReceiptKey(req) : null;
  if (localSinglePass && !receipt) return NextResponse.json({ error: "explicit_ai_request_required", available: false }, { status: 400 });

  try {
    const initialMemory = !localSinglePass && snapshot ? await loadMemoryContext(snapshot) : null;
    let analysisSnapshot = snapshot ? enrichSnapshotWithMemory(snapshot, initialMemory) : null;
    let firstPayload = aiPayload(analysisSnapshot, timeline, mint, body);
    let localSourceObservations: Record<string,unknown>|null=null;
    if(localSinglePass && analysisSnapshot?.version === "partial-chain-ai-v1" && firstPayload){
      if(reservePrivateKeys(analysisSnapshot))return NextResponse.json({error:"untrusted_source_metadata",available:false},{status:400});
      if(body.includeXArchiveMetadata!==undefined && typeof body.includeXArchiveMetadata!=="boolean")return NextResponse.json({error:"invalid_archive_selection",available:false},{status:400});
      let tg=null;
      if(body.telegramPublicReceipt!==undefined){
        const subject=req.headers.get("authorization")||req.cookies.get("potapoff_access_token")?.value||"";
        const key=process.env.TG_PUBLIC_RECEIPT_KEY||process.env.INTERNAL_API_KEY||process.env.BACKEND_API_KEY||"";
        tg=verifyTgReceipt(key,subject,mint,body.telegramPublicReceipt);
        if(!tg)return NextResponse.json({error:"telegram_check_expired_or_invalid",available:false,retryScheduled:false},{status:409});
      }
      let archive=null;
      if(body.includeXArchiveMetadata===true){
        // Only this explicit manual action can call the local, read-only archive.
        try{if(new PublicKey(mint).toBase58()!==mint)throw Error();}catch{return NextResponse.json({error:"invalid_mint",available:false},{status:400});}
        const age=Date.now()-Date.parse(analysisSnapshot.createdAt);
        if(!Number.isFinite(age)||age < -3000 || age > 120000)return NextResponse.json({error:"expired_source_selection",available:false,retryScheduled:false},{status:409});
        archive=await onceArchiveRead(receipt!,mint,readXArchiveForGraph);
      }
      if(tg||archive||firstPayload.messages.length){
        const merged=forBoundedQwen(firstPayload,tg,archive?archiveModelFacts(archive):null);
        firstPayload=merged.payload;
        localSourceObservations={version:1,coverage:"partial",telegram:tg,xArchive:archive,linkedInView:merged.linkedInView,rawTextSentToModel:false};
      }
    }
    if (!firstPayload) return NextResponse.json({ error: analysisSnapshot ? "no_usable_snapshot_for_ai" : "no_telegram_text_for_ai" }, { status: 400 });

    if (localSinglePass && remainingBudget(startedAt) < 16_000) {
      return NextResponse.json({ error: "ai_request_budget_exhausted", agent: "qwen", available: false }, { status: 503 });
    }
    const firstTimeout = localSinglePass
      ? Math.min(80_000, Math.max(8_000, remainingBudget(startedAt) - 8_000))
      : Math.min(45_000, Math.max(12_000, remainingBudget(startedAt) - 15_000));
    let result = localSinglePass
      ? await runLocalSinglePassQwen(firstPayload, firstTimeout, receipt!)
      : await runQwen(firstPayload, firstTimeout);
    let researchRound = 0;
    const researchRuns: ResearchRun[] = [];
    const researched = new Set<string>();

    if (!localSinglePass && analysisSnapshot && remainingBudget(startedAt) > 26_000) {
      const candidates = researchCandidates(analysisSnapshot, result);
      if (candidates.length) {
        const before = analysisSnapshot.features.length;
        const run = await runBoundedResearch(analysisSnapshot, candidates);
        researchRuns.push(run);
        for (const entity of run.requested || []) researched.add(entity);
        analysisSnapshot = run.snapshot;
        if (analysisSnapshot.features.length > before && remainingBudget(startedAt) > 18_000) {
          const payload = aiPayload(analysisSnapshot, timeline, mint, body);
          if (payload) {
            result = await runQwen(payload, Math.min(32_000, Math.max(10_000, remainingBudget(startedAt) - 12_000)));
            researchRound = 1;
          }
        }
      }
    }

    let planningReport: AdvancedReport | null = null;
    if (!localSinglePass && analysisSnapshot && remainingBudget(startedAt) > 10_000) planningReport = await buildAdvancedReport(analysisSnapshot, result, { persist: false, enrich: false, role: "analyst", timeoutMs: 6_000 });
    const recommendedRounds = localSinglePass ? 0 : Math.max(1, Math.min(MAX_DYNAMIC_RESEARCH_ROUNDS, Number(planningReport?.layers?.dynamic_research_budget?.recommended_research_rounds || 1)));

    for (let round = researchRound + 1; !localSinglePass && analysisSnapshot && round <= recommendedRounds && round <= MAX_DYNAMIC_RESEARCH_ROUNDS; round++) {
      if (remainingBudget(startedAt) < 25_000) break;
      const qwenCandidates = researchCandidates(analysisSnapshot, result);
      const deterministicCandidates = plannerCandidates(planningReport);
      const candidates = [...new Set([...qwenCandidates, ...deterministicCandidates])].filter((entity) => !researched.has(entity)).slice(0, 8);
      if (!candidates.length) break;
      const before = analysisSnapshot.features.length;
      const run = await runBoundedResearch(analysisSnapshot, candidates);
      researchRuns.push(run);
      for (const entity of run.requested || []) researched.add(entity);
      analysisSnapshot = run.snapshot;
      if (analysisSnapshot.features.length <= before || remainingBudget(startedAt) < 16_000) break;
      const payload = aiPayload(analysisSnapshot, timeline, mint, body);
      if (!payload) break;
      result = await runQwen(payload, Math.min(24_000, Math.max(8_000, remainingBudget(startedAt) - 10_000)));
      researchRound = round;
    }

    const memoryWrite = localSinglePass ? { status: "skipped_single_pass" } : snapshot && analysisSnapshot && remainingBudget(startedAt) > 4_500 ? await persistMainMemory(snapshot, analysisSnapshot, result) : { status: "skipped_budget" };
    let advancedIntelligence: AdvancedReport | null = null;
    let critic: QwenEnvelope | null = null;
    let criticAudit: Record<string, unknown> = { status: localSinglePass ? "skipped_single_pass" : "not_run" };

    if (!localSinglePass && analysisSnapshot && remainingBudget(startedAt) > 12_000) {
      advancedIntelligence = await buildAdvancedReport(analysisSnapshot, result, { persist: true, enrich: true, role: "analyst", timeoutMs: Math.min(18_000, Math.max(8_000, remainingBudget(startedAt) - 7_000)) });
      const criticSnapshot = snapshotWithAdvancedReport(analysisSnapshot, advancedIntelligence);
      if (advancedIntelligence?.layers?.dedicated_critic?.required && remainingBudget(startedAt) > 14_000) {
        const priorConclusion = compactPriorConclusion(result);
        const criticPayload = aiPayload(criticSnapshot, timeline, mint, body, { role: "critic", priorConclusion });
        if (criticPayload) {
          try {
            critic = await runQwen(criticPayload, Math.min(20_000, Math.max(8_000, remainingBudget(startedAt) - 4_000)));
            if (remainingBudget(startedAt) > 4_500) await buildAdvancedReport(criticSnapshot, critic, { persist: true, enrich: false, role: "critic", timeoutMs: 4_000 });
            if (snapshot && remainingBudget(startedAt) > 4_000) criticAudit = await persistCriticAudit(snapshot.snapshotId, criticSnapshot, priorConclusion, critic);
          } catch { critic = null; criticAudit = { status: "failed" }; }
        }
      }
    }

    const lastResearch = researchRuns.length ? researchRuns[researchRuns.length - 1] : null;
    const diagnosticSnapshot = analysisSnapshot ? qwenSnapshot(analysisSnapshot) : null;
    return NextResponse.json({
      agent: "qwen",
      available: true,
      analysisMode: analysisSnapshot?.version === "partial-chain-ai-v1" ? "partial_chain_evidence" : analysisSnapshot ? "full_intelligence" : "telegram_only",
      ...(localSourceObservations ? {localSourceObservations} : {}),
      analysisExecution: { mode: localSinglePass ? "local_single_pass" : "research", followupResearchPerformed: !localSinglePass && researchRound > 0, criticPerformed: Boolean(critic), automaticModelRetryDisabled: localSinglePass },
      snapshotId: snapshot?.snapshotId || null,
      snapshotDiagnostics: snapshot && diagnosticSnapshot ? {
        received: snapshotSize(snapshot),
        qwen: { features: diagnosticSnapshot.features.length, nodes: diagnosticSnapshot.graph.nodes.length, edges: diagnosticSnapshot.graph.edges.length, evidence: diagnosticSnapshot.evidence.length },
        graphCompacted: diagnosticSnapshot.rawSummary.qwenGraphCompacted,
      } : null,
      requestBudget: { maxMs: REQUEST_BUDGET_MS, elapsedMs: Date.now() - startedAt, remainingMs: remainingBudget(startedAt) },
      memory: { loaded: Boolean(initialMemory), stats: initialMemory?.stats || null, write: memoryWrite, criticAudit, researchRound, recommendedResearchRounds: recommendedRounds, researchedEntities: [...researched], tools: researchMeta(lastResearch) },
      advancedIntelligence,
      critic: critic ? { available: true, result: critic.result || null, provider: critic.provider || null, model: critic.model || null } : { available: false },
      ...result,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const failure = error as { status?: unknown; code?: unknown; name?: string };
    if (localSinglePass) {
      const code = failure.code === "ai_response_validation_failed_no_automatic_retry" ? failure.code : failure.code === "ai_request_timeout" || failure.name === "TimeoutError" ? "ai_request_timeout" : "ai_provider_unavailable";
      const raw = typeof failure.status === "number" ? failure.status : 503;
      const status = code === "ai_response_validation_failed_no_automatic_retry" ? 502 : code === "ai_request_timeout" ? 504 : [400,401,403,409,422,429,502,504].includes(raw) ? raw : 503;
      const message = code === "ai_response_validation_failed_no_automatic_retry" ? "Ответ AI не прошёл проверку формата. Отчёт не создан. Повторный платный запрос не отправлен." : code === "ai_request_timeout" ? "AI не ответил вовремя. Повторный платный запрос не отправлен." : "AI недоступен. Повторный платный запрос не отправлен.";
      return NextResponse.json({error:message,code,agent:"qwen",available:false,retryScheduled:false}, {status});
    }
    const rawStatus = failure.status;
    const status = typeof rawStatus === "number" ? rawStatus : 503;
    return NextResponse.json({ error: error instanceof Error ? error.message : "qwen_unreachable", agent: "qwen", available: false }, { status: status === 401 || status === 403 || (localSinglePass && [400, 409, 422, 429, 502].includes(status)) ? status : 503 });
  }
}
