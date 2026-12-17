// Compare two locally running builds using the same read-only dashboard request.
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

export function benchmarkTarget(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use an explicit loopback HTTP origin with a port (no path, credentials or query)');
  }
  return new URL('/api/market-overview?timeframe=30d', url);
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}

export async function measure(target, { count = 20, concurrency = 2, warmup = 3 } = {}) {
  const url = benchmarkTarget(target);
  if (!Number.isInteger(count) || count < 1 || count > 100 ||
      !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4 ||
      !Number.isInteger(warmup) || warmup < 0 || warmup > 5) {
    throw new Error('Invalid benchmark limits');
  }
  const samples = [], sources = new Set();
  async function sample(record) {
    const started = performance.now();
    const response = await fetch(url, {
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (data?.meta?.source !== 'sqlite' || data.meta.fallback !== false) {
      throw new Error('Benchmark requires non-fallback SQLite data on both builds');
    }
    if (record) {
      sources.add(data.meta.source);
      samples.push(performance.now() - started);
    }
  }
  for (let i = 0; i < warmup; i++) await sample(false);
  for (let i = 0; i < count; i += concurrency) {
    await Promise.all(Array.from({ length: Math.min(concurrency, count - i) }, () => sample(true)));
  }
  return { count: samples.length, sources: [...sources],
    p50_ms: Number(percentile(samples, .5).toFixed(2)),
    p95_ms: Number(percentile(samples, .95).toFixed(2)) };
}

async function main() {
  const [baseline, candidate] = process.argv.slice(2);
  if (process.argv.length !== 4) throw new Error('Usage: node scripts/market-overview-benchmark.mjs http://127.0.0.1:3001 http://127.0.0.1:3002');
  benchmarkTarget(baseline); benchmarkTarget(candidate);
  if (new URL(baseline).origin === new URL(candidate).origin) throw new Error('Use two distinct build origins');
  const before = await measure(baseline), after = await measure(candidate);
  console.log(JSON.stringify({ endpoint: '/api/market-overview?timeframe=30d', before, after,
    note: 'Warm local API latency only; compare identical database snapshots. Not browser or production load.' }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
