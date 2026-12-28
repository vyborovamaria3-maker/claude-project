import { spawn } from "node:child_process";
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CLI_TIMEOUT_MS = 18_000;
const CACHE_TTL_MS = 90_000;

type RawRecord = Record<string, unknown>;

type NormalizedTrade = {
  source: "kol" | "smartmoney";
  maker: string;
  side: string;
  tokenAddress: string;
  symbol: string | null;
  amountUsd: number | null;
  tokenAmount: number | null;
  priceUsd: number | null;
  buyCostUsd: number | null;
  priceNow: number | null;
  priceChange: number | null;
  timestamp: number | null;
  positionAction: "open_add" | "close_reduce" | "unknown";
  launchpad: string | null;
  twitterUsername: string | null;
  twitterName: string | null;
  avatar: string | null;
  tags: string[];
  transactionHash: string | null;
};

type LiveSignal = {
  id: string | null;
  tokenAddress: string;
  signalType: number | null;
  triggerAt: number | null;
  triggerMc: number | null;
  marketCap: number | null;
  signalTimes: number | null;
};

type Snapshot = {
  fetchedAt: number;
  kol: NormalizedTrade[];
  smart: NormalizedTrade[];
  live: LiveSignal[];
  errors: string[];
  stale: boolean;
  feedFetchedAt: {kol:number|null; smart:number|null; live:number|null};
};

// Shared by Next route chunks in one process. No persistence or cross-process assumption.
const stateKey=Symbol.for("potapoff.gmgn.local.snapshot.v3");
const scope=globalThis as typeof globalThis & { [stateKey]?: { cache: Snapshot | null; refreshInFlight: Promise<Snapshot> | null; lastAttemptAt:number } };
const stored=scope[stateKey] ?? (scope[stateKey]={cache:null,refreshInFlight:null,lastAttemptAt:0});

function asRecord(value: unknown): RawRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RawRecord : {};
}

function asNumber(value: unknown): number | null {
  if (value == null || typeof value === "boolean" || (typeof value !== "number" && typeof value !== "string") || (typeof value === "string" && !value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)).filter(Boolean) : [];
}

function rowsFromPayload(value: unknown): RawRecord[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is RawRecord => Boolean(item) && typeof item === "object") as RawRecord[];
  }
  const root = asRecord(value);
  if(root.error || root.success === false || (root.code != null && ![0, 200, "0", "200", "ok"].includes(root.code as string | number))) throw Error("GMGN rejected request");
  for (const key of ["list", "data", "items", "result"]) {
    const candidate = root[key];
    if (Array.isArray(candidate)) {
      return candidate.filter((item): item is RawRecord => Boolean(item) && typeof item === "object") as RawRecord[];
    }
    const nested = asRecord(candidate);
    if (Array.isArray(nested.list)) {
      return nested.list.filter((item): item is RawRecord => Boolean(item) && typeof item === "object") as RawRecord[];
    }
  }
  throw Error("GMGN invalid feed shape");
}

function parseJsonOutput(stdout: string): unknown {
  const text = stdout.trim();
  if (!text) throw new Error("gmgn-cli returned empty output");
  try {
    return JSON.parse(text);
  } catch {
    const objectStart = text.indexOf("{");
    const arrayStart = text.indexOf("[");
    const starts = [objectStart, arrayStart].filter((value) => value >= 0);
    if (!starts.length) throw new Error("gmgn-cli did not return JSON");
    const start = Math.min(...starts);
    const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
    if (end <= start) throw new Error("gmgn-cli returned malformed JSON");
    return JSON.parse(text.slice(start, end + 1));
  }
}

export function runtimeGmgnApiKey(): string {
  // Dynamic property access prevents build-time env folding in Next/Turbopack.
  const name = ["GMGN", "API", "KEY"].join("_");
  return process.env[name]?.trim() || "";
}

function runCli(args: string[], timeoutMs = CLI_TIMEOUT_MS): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const apiKey = runtimeGmgnApiKey();
    const env:NodeJS.ProcessEnv={NODE_ENV:"production",GMGN_API_KEY:apiKey};
    for(const k of ["PATH","HOME","TMPDIR","TEMP","TMP","NODE_EXTRA_CA_CERTS","SSL_CERT_FILE","HTTPS_PROXY","HTTP_PROXY","NO_PROXY","SystemRoot"])if(process.env[k])env[k]=process.env[k];
    const child = spawn("gmgn-cli", args, {
      shell: false,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("gmgn-cli timeout"));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += String(chunk); if(stdout.length > 2_000_000){child.kill("SIGKILL");reject(new Error("GMGN output exceeds limit"));} });
    child.stderr.on("data", (chunk) => { stderr = (stderr + String(chunk)).slice(0, 2048); });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`gmgn-cli exited with ${code ?? "unknown"}`));
        return;
      }
      try {
        resolve(parseJsonOutput(stdout));
      } catch (error) {
        reject(error);
      }
    });
  });
}

function normalizeTrade(row: RawRecord, source: "kol" | "smartmoney"): NormalizedTrade {
  const makerInfo = asRecord(row.maker_info);
  const baseToken = asRecord(row.base_token);
  const openClose = asNumber(row.is_open_or_close);
  return {
    source,
    maker: asString(row.maker) || asString(makerInfo.address) || "unknown",
    side: (asString(row.side) || "unknown").toLowerCase(),
    tokenAddress: asString(row.base_address) || asString(baseToken.address) || "",
    symbol: asString(baseToken.symbol) || asString(row.symbol),
    amountUsd: asNumber(row.amount_usd),
    tokenAmount: asNumber(row.token_amount) ?? asNumber(row.base_amount),
    priceUsd: asNumber(row.price_usd),
    buyCostUsd: asNumber(row.buy_cost_usd),
    priceNow: asNumber(row.price_now),
    priceChange: asNumber(row.price_change),
    timestamp: asNumber(row.timestamp),
    positionAction: openClose === 0 ? "open_add" : openClose === 1 ? "close_reduce" : "unknown",
    launchpad: asString(row.launchpad) || asString(baseToken.launchpad) || asString(row.launchpad_platform),
    twitterUsername: asString(makerInfo.twitter_username),
    twitterName: asString(makerInfo.twitter_name) || asString(makerInfo.name),
    avatar: asString(makerInfo.avatar),
    tags: asStringArray(makerInfo.tags),
    transactionHash: asString(row.transaction_hash),
  };
}

function normalizeLiveSignal(row: RawRecord): LiveSignal {
  return {
    id: asString(row.id),
    tokenAddress: asString(row.token_address) || asString(row.address) || "",
    signalType: asNumber(row.signal_type),
    triggerAt: asNumber(row.trigger_at),
    triggerMc: asNumber(row.trigger_mc),
    marketCap: asNumber(row.market_cap),
    signalTimes: asNumber(row.signal_times),
  };
}

function dedupeTrades(rows: NormalizedTrade[]): NormalizedTrade[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = [row.source, row.transactionHash || [row.timestamp,row.amountUsd,row.tokenAmount].join("-"), row.maker, row.tokenAddress, row.side].join(":");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function refreshSnapshot(): Promise<Snapshot> {
  const previous = stored.cache;
  const maxStaleAge=10*60_000;
  function previousFeed(k:"kol"|"smart"|"live"):boolean {
    const ts=previous?.feedFetchedAt[k];return !!ts && Date.now()-ts<=maxStaleAge;
  }
  const results = await Promise.allSettled([
    runCli(["track", "kol", "--chain", "sol", "--limit", "200", "--raw"]).then(rowsFromPayload),
    runCli(["track", "smartmoney", "--chain", "sol", "--limit", "200", "--raw"]).then(rowsFromPayload),
    runCli(["market", "signal", "--chain", "sol", "--signal-type", "9", "--raw"]).then(rowsFromPayload),
  ]);

  const errors = results.flatMap((result, index) => result.status === "rejected"
    ? [`${["kol", "smartmoney", "live"][index]}: unavailable`]
    : []);

  const kolResult = results[0];
  const smartResult = results[1];
  const liveResult = results[2];

  const kolOk = kolResult.status === "fulfilled";
  const smartOk = smartResult.status === "fulfilled";
  const liveOk = liveResult.status === "fulfilled";


  const kol = kolResult.status === "fulfilled"
    ? dedupeTrades(kolResult.value.map((row) => normalizeTrade(row, "kol")))
    : (previousFeed("kol") ? previous!.kol : []);
  const smart = smartResult.status === "fulfilled"
    ? dedupeTrades(smartResult.value.map((row) => normalizeTrade(row, "smartmoney")))
    : (previousFeed("smart") ? previous!.smart : []);
  const live = liveResult.status === "fulfilled"
    ? liveResult.value.map(normalizeLiveSignal)
    : (previousFeed("live") ? previous!.live : []);

  // A surviving previous feed must never be shown as completely fresh.
  const now=Date.now();
  const feedFetchedAt={kol:kolOk?now:previousFeed("kol")?previous!.feedFetchedAt.kol:null,smart:smartOk?now:previousFeed("smart")?previous!.feedFetchedAt.smart:null,live:liveOk?now:previousFeed("live")?previous!.feedFetchedAt.live:null};
  return { fetchedAt: now, kol, smart, live, errors, feedFetchedAt, stale: Boolean((!kolOk&&previousFeed("kol"))||(!smartOk&&previousFeed("smart"))||(!liveOk&&previousFeed("live"))) };
}

// Getter never starts a subprocess, even when the most recent snapshot is missing.
export function peekGmgnSnapshot(): Snapshot | null {
  const item=stored.cache;
  return item && Date.now()-item.fetchedAt<CACHE_TTL_MS?item:null;
}
export async function getSnapshot(): Promise<Snapshot> {
  if (stored.cache && (Date.now() - stored.cache.fetchedAt < CACHE_TTL_MS || Date.now()-stored.lastAttemptAt < CACHE_TTL_MS)) return stored.cache;
  if (stored.refreshInFlight) return stored.refreshInFlight;
  stored.lastAttemptAt = Date.now();
  stored.refreshInFlight = refreshSnapshot()
    .then((snapshot) => {
      stored.cache = snapshot;
      return snapshot;
    })
    .finally(() => {
      stored.refreshInFlight = null;
    });
  return stored.refreshInFlight;
}


/** No provider access here: AI must consume only a previously loaded, matching server snapshot. */
export function getCachedGmgnAiInput(mint: string, fetchedAt: number) {
  const cached=stored.cache;
  if (!cached || cached.fetchedAt !== fetchedAt || cached.stale || cached.errors.length || Date.now()-cached.fetchedAt >= CACHE_TTL_MS) return null;
  return { fetchedAt:cached.fetchedAt, kol:cached.kol.filter(row=>row.tokenAddress===mint), smart:cached.smart.filter(row=>row.tokenAddress===mint) };
}
