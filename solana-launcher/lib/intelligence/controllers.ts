import { NextRequest, NextResponse } from "next/server";
import { requireProdAuth } from "../routeAuth";
import { AccountError, collectorDatabase } from "../xcollector-accounts";
import { assertUuid, parseEntityFilter, parsePage, parseRelationFilter, parseSimilarQuery, parseWalletQuery, requireEntity } from "./dto";
import {
  findSimilar,
  getAnalytics,
  getEntityBundle,
  getOverview,
  getTagTaxonomy,
  getWallet,
  listClusters,
  listEntities,
  listEvidence,
  listRelations,
} from "./services";

export type IntelligenceResource =
  | "overview" | "entities" | "nodes" | "entity" | "edges" | "relations" | "analytics"
  | "evidence" | "tags" | "clusters" | "similar" | "wallet";

const KINDS = new Set<IntelligenceResource>([
  "overview", "entities", "nodes", "entity", "edges", "relations", "analytics",
  "evidence", "tags", "clusters", "similar", "wallet",
]);

type CachePolicy = { ttlMs: number; maxStaleMs: number };
type CacheEntry = { data: unknown; cachedAt: number };

const CACHE_POLICY: Record<IntelligenceResource, CachePolicy> = {
  overview: { ttlMs: 15_000, maxStaleMs: 120_000 },
  entities: { ttlMs: 5_000, maxStaleMs: 30_000 },
  nodes: { ttlMs: 5_000, maxStaleMs: 30_000 },
  entity: { ttlMs: 5_000, maxStaleMs: 30_000 },
  edges: { ttlMs: 5_000, maxStaleMs: 30_000 },
  relations: { ttlMs: 5_000, maxStaleMs: 30_000 },
  analytics: { ttlMs: 10_000, maxStaleMs: 60_000 },
  evidence: { ttlMs: 5_000, maxStaleMs: 30_000 },
  tags: { ttlMs: 300_000, maxStaleMs: 1_800_000 },
  clusters: { ttlMs: 15_000, maxStaleMs: 120_000 },
  similar: { ttlMs: 30_000, maxStaleMs: 120_000 },
  wallet: { ttlMs: 5_000, maxStaleMs: 30_000 },
};

// These GET resources describe the shared intelligence dataset, not a user's
// private account. Authentication is still checked before every cache lookup.
const responseCache = new Map<string, CacheEntry>();
const inFlightReads = new Map<string, Promise<unknown>>();
const MAX_CACHE_ENTRIES = 256;

async function readThroughCache<T>(
  key: string,
  policy: CachePolicy,
  load: () => Promise<T>,
): Promise<{ data: T; state: "HIT" | "STALE" | "MISS" }> {
  const now = Date.now();
  const cached = responseCache.get(key);

  if (cached && now - cached.cachedAt < policy.ttlMs) {
    return { data: cached.data as T, state: "HIT" };
  }

  const refresh = (): Promise<T> => {
    const pending = inFlightReads.get(key) as Promise<T> | undefined;
    if (pending) return pending;

    const request = load()
      .then((data) => {
        responseCache.delete(key);
        responseCache.set(key, { data, cachedAt: Date.now() });
        while (responseCache.size > MAX_CACHE_ENTRIES) {
          const oldestKey = responseCache.keys().next().value;
          if (oldestKey === undefined) break;
          responseCache.delete(oldestKey);
        }
        return data;
      })
      .finally(() => {
        inFlightReads.delete(key);
      });

    inFlightReads.set(key, request);
    return request;
  };

  if (cached && now - cached.cachedAt < policy.maxStaleMs) {
    void refresh().catch((error) => {
      console.warn("[intelligence] Background cache refresh failed:", error);
    });
    return { data: cached.data as T, state: "STALE" };
  }

  return { data: await refresh(), state: "MISS" };
}

export async function intelligenceGET(request: NextRequest, resource: string, id?: string) {
  const startedAt = performance.now();
  const kind = KINDS.has(resource as IntelligenceResource) ? resource as IntelligenceResource : null;

  try {
    const auth = await requireProdAuth(request);
    if (auth) return auth;
    if (!kind) throw new AccountError("Ресурс не найден", 404);

    const url = new URL(request.url);
    const page = parsePage(url);
    const cacheKey = `${kind}:${id ?? ""}:${url.searchParams.toString()}`;

    const cached = await readThroughCache(cacheKey, CACHE_POLICY[kind], async () => {
      const db = collectorDatabase();

      if (kind === "entities" || kind === "nodes") {
        return listEntities(db, parseEntityFilter(url), page);
      }
      if (kind === "entity" && id) {
        const bundle = await getEntityBundle(db, assertUuid(id), page.limit);
        if (!bundle) throw new AccountError("Сущность не найдена", 404);
        return bundle;
      }
      if (kind === "edges" || kind === "relations") {
        return listRelations(db, parseRelationFilter(url), page);
      }
      if (kind === "analytics") {
        return getAnalytics(db, requireEntity(url), page.limit);
      }
      if (kind === "evidence" && id) {
        return listEvidence(db, assertUuid(id), page);
      }
      if (kind === "tags") {
        return getTagTaxonomy(db);
      }
      if (kind === "clusters") {
        return listClusters(db, page);
      }
      if (kind === "similar") {
        return findSimilar(db, parseSimilarQuery(url), page.limit);
      }
      if (kind === "wallet" && id) {
        const { chain, address } = parseWalletQuery(url, id);
        const wallet = await getWallet(db, chain, address);
        if (!wallet) throw new AccountError("Кошелёк не найден", 404);
        return wallet;
      }
      if (kind === "overview") {
        return getOverview(db);
      }

      throw new AccountError("Ресурс не найден", 404);
    });

    const durationMs = Math.max(0, performance.now() - startedAt);
    return NextResponse.json(
      { data: cached.data, limit: page.limit, offset: page.offset },
      {
        headers: {
          "Cache-Control": "no-store",
          "X-Data-Cache": cached.state,
          "Server-Timing": `intelligence;dur=${durationMs.toFixed(1)}`,
        },
      },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof AccountError ? error.message : "Intelligence недоступен. Проверьте миграции и базу." },
      { status: error instanceof AccountError ? error.status : 503 },
    );
  }
}
