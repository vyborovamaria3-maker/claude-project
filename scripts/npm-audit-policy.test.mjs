import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyProductionAudit } from './check-npm-audit.mjs';
const report = counts => ({
  auditReportVersion: 2,
  vulnerabilities: {},
  metadata: { vulnerabilities: {
    info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0, ...counts,
  } },
});

test('a complete moderate-only audit remains visible without accepting risk', () => {
  const data = report({ moderate: 2, total: 2 });
  data.vulnerabilities = { a: { severity: 'moderate' }, b: { severity: 'moderate' } };
  assert.equal(verifyProductionAudit(data, 1).moderate, 2);
  assert.equal(verifyProductionAudit(report({}), 0).total, 0);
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

test('an execution error cannot hide behind complete zero counts', () => {
  assert.throws(() => verifyProductionAudit({ ...report({}), error: { code: 'E500' } }, 0));
  assert.throws(() => verifyProductionAudit(report({}), 1));
});

test('the package table must agree with the severity totals', () => {
  const data = report({ low: 1, total: 1 });
  for (const entries of [undefined, [], {}, { a: { severity: 'high' } }, { a: {} }]) {
    assert.throws(() => verifyProductionAudit({ ...data, vulnerabilities: entries }, 1));
  }
  assert.throws(() => verifyProductionAudit({ ...report({}), auditReportVersion: 1 }, 0));
});
