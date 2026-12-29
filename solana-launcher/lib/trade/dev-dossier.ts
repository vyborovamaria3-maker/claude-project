export type DevEvidence = 'verified' | 'observed' | 'heuristic' | 'unknown';
export type DevCounts = { known: number; yes: number };
export type DevStats = { n: number; median: number | null; p25: number | null; p75: number | null };
export type DevGroup = {
  key: string; total: number; mature24h: number; known24h: number; up: number; down: number;
  returns24h: DevStats; riseInterval95Pct: [number, number] | null; baselineMedian24h: number | null;
  strength: 'insufficient'|'descriptive'|'larger-sample';
};
export type DevEvent = { kind: 'create'|'sell'|'migration'|'narrative'|'price1h'|'price24h'|'funding'; atMs: number; source: string; reference: string | null };
export type DevLaunch = {
  mint: string; symbol: string | null; creator: string; evidence: DevEvidence; reference: string | null; source?:string;
  baselineAtMs?:number|null; outcome1hAtMs?:number|null; outcome24hAtMs?:number|null;
  createdAtMs: number | null; observedAtMs: number | null;
  narrative: string | null; narrativeSource: string | null; narrativeAtMs: number | null;
  return1hPct: number | null; return24hPct: number | null; observedPeakCapUsd: number | null;
  migrated: boolean | null; active24h: boolean | null; initialLiquidityUsd: number | null;
  firstObservedSellMinutes: number | null; earlySell: boolean | null; priorMarketVolumeUsd: number | null;
};
export type DevBehavior = { key: 'growth'|'middle'|'decline'; total: number; earlySell: DevCounts; firstSellMinutes: DevStats; initialLiquidityUsd: DevStats; migrated: DevCounts; active24h: DevCounts; recurringBuyer: DevCounts };
export type DevDossier = {
  version: 1; status: 'ready'|'partial'|'unavailable'; mint: string; asOfMs: number;
  creator: { address: string | null; evidence: DevEvidence; reference: string | null; source?:string|null; createdAtMs?:number|null; observedAtMs?:number|null };
  cutoffMs?:number;
  coverage: { candidates: number; verified: number; unverified: number; timed: number; mature1h: number; known1h: number; mature24h: number; known24h: number; labeled: number; capped: boolean; latestObservationMs: number | null; market: 'available'|'unavailable'; narratives: 'available'|'unavailable'; };
  launches: DevLaunch[]; narratives: DevGroup[]; timeBins: (DevGroup & {weekdayUtc:number; hourFromUtc:number})[];
  baseline: DevGroup; behavior: DevBehavior[];
  cadenceHours: DevStats; recurringBuyers: { wallet: string; launches: number }[]; recurringCoveredLaunches: number;
  funding: { from:string; to:string; signature:string; atMs:number; amountSol:number; mint:string }[];
  cases: { mint:string; outcome:'growth'|'middle'|'decline'; events:DevEvent[] }[];
  limits: string[];
};
