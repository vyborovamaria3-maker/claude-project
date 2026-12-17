import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { benchmarkTarget, measure } from './market-overview-benchmark.mjs';

test('benchmark accepts only explicit loopback origins', () => {
  assert.equal(benchmarkTarget('http://127.0.0.1:3001').pathname, '/api/market-overview');
  for (const origin of ['https://example.com', 'http://localhost:3001',
    'http://127.0.0.1:3001/private', 'http://user@127.0.0.1:3001', 'http://127.0.0.1']) {
    assert.throws(() => benchmarkTarget(origin));
  }
});

test('benchmark measures samples and refuses fallback responses and redirects', async () => {
  let mode = 'ok', calls = 0;
  const server = createServer((req, res) => {
    calls++;
    assert.equal(req.url, '/api/market-overview?timeframe=30d');
    if (mode === 'redirect') { res.writeHead(302, { location: '/wrong' }).end(); return; }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ meta: { source: mode === 'ok' ? 'sqlite' : 'fallback', fallback: mode !== 'ok' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    const result = await measure(url, { count: 5, concurrency: 2, warmup: 1 });
    assert.equal(calls, 6);
    assert.equal(result.count, 5);
    assert.ok(result.p95_ms >= result.p50_ms);
    mode = 'fallback';
    await assert.rejects(measure(url, { count: 1, warmup: 0 }), /non-fallback/);
    mode = 'redirect';
    await assert.rejects(measure(url, { count: 1, warmup: 0 }));
    await assert.rejects(measure(url, { count: 101 }), /limits/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
