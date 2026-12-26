import test from 'node:test';
import assert from 'node:assert/strict';
import { validateFixtureMetadata } from './predeploy-fixtures.mjs';

function fixture() {
  const runId = '12345678-1234-1234-1234-123456789abc';
  const containerId = 'a'.repeat(64);
  const record = { schemaVersion: 1, purpose: 'codex-predeploy-disposable', runId, containerId,
    envByComponent: { 'event-outbox': { OUTBOX_TEST_PG_URL: 'postgresql://predeploy_admin:fixture@127.0.0.1:55440/outbox_predeploy' } } };
  const container = { Id: containerId, Name: '/codex-predeploy-pg-fixture', State: { Running: true },
    Config: { Labels: { 'codex.predeploy.run': runId } }, Mounts: [],
    NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '55440' }] } } };
  return { record, container };
}

test('only the exact owned running disposable container authorizes fixture URLs', () => {
  const { record, container } = fixture();
  assert.equal(validateFixtureMetadata(record, () => container), record);
  for (const change of [
    data => { data.Config.Labels['codex.predeploy.run'] = 'another-run'; },
    data => { data.State.Running = false; },
    data => { data.Mounts = [{ Type: 'bind', Source: '/real-data' }]; },
    data => { data.Name = '/real-postgres'; },
  ]) {
    const changed = structuredClone(container); change(changed);
    assert.throws(() => validateFixtureMetadata(record, () => changed), /owned disposable/);
  }
});

test('external host, wrong port/database, query options and environment injection fail closed', () => {
  const { record, container } = fixture();
  for (const url of [
    'postgresql://predeploy_admin:fixture@production.invalid:55440/outbox_predeploy',
    'postgresql://predeploy_admin:fixture@127.0.0.1:5432/outbox_predeploy',
    'postgresql://predeploy_admin:fixture@127.0.0.1:55440/production',
    'postgresql://predeploy_admin:fixture@127.0.0.1:55440/outbox_predeploy?options=unsafe',
  ]) {
    const changed = structuredClone(record);
    changed.envByComponent['event-outbox'].OUTBOX_TEST_PG_URL = url;
    assert.throws(() => validateFixtureMetadata(changed, () => container), /outside the owned/);
  }
  record.envByComponent['event-outbox'].NODE_OPTIONS = '--eval=unsafe';
  assert.throws(() => validateFixtureMetadata(record, () => container), /forbidden environment/);
});

test('publishing a fixture on any non-loopback interface is rejected', () => {
  const { record, container } = fixture();
  container.NetworkSettings.Ports['5432/tcp'].push({ HostIp: '0.0.0.0', HostPort: '55440' });
  assert.throws(() => validateFixtureMetadata(record, () => container), /Non-loopback/);
});
