import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyProductionAudit } from './check-npm-audit.mjs';
const report = counts => ({ metadata: { vulnerabilities: {
  info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0, ...counts,
} } });

test('a complete moderate-only audit remains visible without accepting risk', () => {
  assert.equal(verifyProductionAudit(report({ moderate: 2, total: 2 }), 1).moderate, 2);
});
test('high and critical findings independently block the gate', () => {
  for (const severity of ['high', 'critical']) {
    assert.throws(() => verifyProductionAudit(report({ [severity]: 1, total: 1 }), 1), /HIGH\/CRITICAL/);
  }
});
test('registry errors and missing metadata cannot produce a green audit', () => {
  for (const value of [{}, { error: { code: 'ECONNRESET' } }, { metadata: {} }]) {
    assert.throws(() => verifyProductionAudit(value, 0), /complete vulnerability counts/);
  }
  assert.throws(() => verifyProductionAudit(report({}), 2), /failed to execute/);
});
test('inconsistent or malformed severity totals are rejected', () => {
  for (const value of [report({ high: '0' }), report({ total: 1 }), report({ low: -1 })]) {
    assert.throws(() => verifyProductionAudit(value, 0));
  }
});
