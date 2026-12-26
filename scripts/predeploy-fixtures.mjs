import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const label = 'codex.predeploy.run';
const databaseNames = new Set(['outbox_predeploy', 'intelligence_predeploy', 'tg_predeploy', 'tg_predeploy_test', 'x_predeploy', 'python_predeploy', 'admin_predeploy', 'potapoff_ci', 'outbox_ci']);
const userNames = new Set(['predeploy_admin', 'potapoff', 'outbox_ci', 'predeploy_intelligence_reader']);
const urlKeys = new Set(['DATABASE_URL', 'INTELLIGENCE_TEST_DB_URL', 'OUTBOX_TEST_PG_URL', 'TG_TEST_DATABASE_URL',
  'RUNTIME_TEST_DATABASE_URL', 'REPLY_TEST_DATABASE_URL', 'POTAPOFF_TEST_POSTGRES_DSN', 'POTAPOFF_TEST_POSTGRES_READONLY_DSN', 'ADMIN_STATE_TEST_DSN']);
const fixtureFlags = { GITHUB_ACTIONS: 'true', OUTBOX_PG_REHEARSAL: '1', ENVIRONMENT: 'test', TG_API_ID: '12345', TG_API_HASH: '00000000000000000000000000000000', SECRET_KEY: 'ci-signing-key-abcdefghijklmnopqrstuvwxyz-zyxwvutsrqponm' };

function docker(context, args, options = {}) {
  return execFileSync('docker', ['--context', context, ...args], { encoding: 'utf8', windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000, ...options }).trim();
}

function localContext(context) {
  const details = JSON.parse(execFileSync('docker', ['context', 'inspect', context], { encoding: 'utf8', windowsHide: true }))[0];
  if (!/^(npipe|unix):\/\//.test(details.Endpoints?.docker?.Host ?? '')) throw new Error('Only a local Docker endpoint is allowed');
  return context;
}

export function validateFixtureMetadata(record, inspect) {
  if (record.schemaVersion !== 1 || record.purpose !== 'codex-predeploy-disposable' ||
      !/^[a-f0-9-]{36}$/.test(record.runId) || !/^[a-f0-9]{64}$/.test(record.containerId)) throw new Error('Invalid fixture record');
  const container = inspect(record);
  if (container.Id !== record.containerId || !container.State?.Running || container.Config?.Labels?.[label] !== record.runId ||
      !container.Name?.startsWith('/codex-predeploy-pg-') || container.Mounts?.some(mount => mount.Type === 'bind')) {
    throw new Error('Database fixture is not the owned disposable container');
  }
  const ports = new Set((container.NetworkSettings?.Ports?.['5432/tcp'] ?? [])
    .filter(port => port.HostIp === '127.0.0.1').map(port => port.HostPort));
  if (!ports.size) throw new Error('Fixture must publish only loopback database ports');
  for (const portsForService of Object.values(container.NetworkSettings?.Ports ?? {})) {
    if (portsForService?.some(port => port.HostIp !== '127.0.0.1')) throw new Error('Non-loopback fixture port');
  }
  for (const env of Object.values(record.envByComponent ?? {})) {
    for (const [key, value] of Object.entries(env)) {
      if (urlKeys.has(key)) {
        const parsed = new URL(value.replace('postgresql+asyncpg:', 'postgresql:'));
        if (parsed.protocol !== 'postgresql:' || parsed.hostname !== '127.0.0.1' || !ports.has(parsed.port) ||
            !databaseNames.has(parsed.pathname.slice(1)) || !userNames.has(parsed.username) || parsed.search || parsed.hash) {
          throw new Error('Database URL is outside the owned fixture');
        }
      } else if (fixtureFlags[key] !== value) throw new Error('Fixture contains a forbidden environment override');
    }
  }
  return record;
}

export function loadFixture(file) {
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  localContext(record.context);
  return validateFixtureMetadata(record, data => JSON.parse(docker(data.context, ['inspect', data.containerId]))[0]);
}

export async function startFixture() {
  const context = localContext(execFileSync('docker', ['context', 'show'], { encoding: 'utf8' }).trim());
  const runId = randomUUID();
  const suffix = runId.slice(0, 8);
  const network = `codex-predeploy-${suffix}`;
  const name = `codex-predeploy-pg-${suffix}`;
  const image = JSON.parse(docker(context, ['image', 'inspect', 'postgres:16-alpine']))[0];
  // Docker Desktop's internal-only networks do not publish host ports. This
  // owned bridge exposes PostgreSQL only on loopback; it is not an egress firewall.
  docker(context, ['network', 'create', '--label', `${label}=${runId}`, network]);
  let containerId;
  try {
    containerId = docker(context, ['run', '-d', '--rm', '--name', name, '--label', `${label}=${runId}`,
      '--network', network, '--memory', '512m', '--cpus', '2',
      '--publish', '127.0.0.1:55433:5432', '--publish', '127.0.0.1:55439:5432',
      '--env', 'POSTGRES_USER=predeploy_admin', '--env', 'POSTGRES_DB=predeploy_admin',
      '--env', 'POSTGRES_PASSWORD=disposable-predeploy-fixture', image.Id]);
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      try { docker(context, ['exec', containerId, 'pg_isready', '-h', '127.0.0.1', '-U', 'predeploy_admin']); ready = true; break; }
      catch { await new Promise(resolve => setTimeout(resolve, 500)); }
    }
    if (!ready) throw new Error('Disposable PostgreSQL failed readiness');
    const sql = (statement, database = 'predeploy_admin') => docker(context,
      ['exec', containerId, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'predeploy_admin', '-d', database, '-c', statement]);
    for (const [user, password] of [['potapoff', 'ci-postgres-password'], ['outbox_ci', 'ci-outbox-fixture']]) {
      sql(`CREATE ROLE ${user} LOGIN PASSWORD '${password}'`);
    }
    for (const database of databaseNames) {
      const owner = database === 'potapoff_ci' ? 'potapoff' : database === 'outbox_ci' ? 'outbox_ci' : 'predeploy_admin';
      sql(`CREATE DATABASE ${database} OWNER ${owner}`);
    }
    const inspected = JSON.parse(docker(context, ['inspect', containerId]))[0];
    const port = '55433';
    const url = database => `postgresql://predeploy_admin:disposable-predeploy-fixture@127.0.0.1:${port}/${database}`;
    const record = { schemaVersion: 1, purpose: 'codex-predeploy-disposable', runId, context, containerId,
      network, imageId: image.Id, createdAt: new Date().toISOString(), envByComponent: {
        'event-outbox': { OUTBOX_TEST_PG_URL: url('outbox_predeploy') },
        'node-intelligence': { INTELLIGENCE_TEST_DB_URL: url('intelligence_predeploy'), OUTBOX_TEST_PG_URL: url('intelligence_predeploy') },
        'tg-collector': { DATABASE_URL: url('tg_predeploy_test'), TG_TEST_DATABASE_URL: url('tg_predeploy_test'), TG_API_ID: fixtureFlags.TG_API_ID, TG_API_HASH: fixtureFlags.TG_API_HASH },
        'x-collector': { RUNTIME_TEST_DATABASE_URL: url('x_predeploy'), REPLY_TEST_DATABASE_URL: url('x_predeploy') },
        'launcher-api': { DATABASE_URL: 'postgresql+asyncpg://potapoff:ci-postgres-password@127.0.0.1:55433/potapoff_ci', GITHUB_ACTIONS: 'true', ENVIRONMENT: 'test', SECRET_KEY: fixtureFlags.SECRET_KEY },
        solsub: { DATABASE_URL: 'postgresql://outbox_ci:ci-outbox-fixture@127.0.0.1:55439/outbox_ci', GITHUB_ACTIONS: 'true', OUTBOX_PG_REHEARSAL: '1' },
        admin: { ADMIN_STATE_TEST_DSN: url('admin_predeploy') },
        'python-intelligence': { POTAPOFF_TEST_POSTGRES_DSN: url('python_predeploy'),
          POTAPOFF_TEST_POSTGRES_READONLY_DSN: `postgresql://predeploy_intelligence_reader:disposable-predeploy-reader@127.0.0.1:${port}/python_predeploy` },
      } };
    validateFixtureMetadata(record, () => inspected);
    const dir = path.join(root, 'work', 'predeploy-fixtures');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${runId}.json`);
    fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(`Created owned disposable PostgreSQL fixture: ${path.relative(root, file)}`);
    return file;
  } catch (error) {
    if (containerId) { try { docker(context, ['rm', '-f', '-v', containerId]); } catch {} }
    try { docker(context, ['network', 'rm', network]); } catch {}
    throw error;
  }
}

export function stopFixture(file) {
  const record = loadFixture(file);
  const network = JSON.parse(docker(record.context, ['network', 'inspect', record.network]))[0];
  if (network.Labels?.[label] !== record.runId || Object.keys(network.Containers ?? {}).some(id => id !== record.containerId)) {
    throw new Error('Fixture network contains unrelated resources');
  }
  docker(record.context, ['rm', '-f', '-v', record.containerId]);
  docker(record.context, ['network', 'rm', record.network]);
  console.log('Removed only the verified owned disposable container and network.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, file] = process.argv.slice(2);
  try {
    if (action === 'start' && !file) await startFixture();
    else if (action === 'stop' && file) stopFixture(file);
    else throw new Error('Usage: node scripts/predeploy-fixtures.mjs start | stop <fixture.json>');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
