import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const production = 'solana-launcher/docker-compose.production.yml';
const stacks = [
  ['solana-launcher/docker-compose.yml'],
  [production],
  [production, 'solana-launcher/docker-compose.local-build.yml'],
  ['solana-launcher/infra/nitter/docker-compose.yml'],
  ['admin-site/docker-compose.yml'],
  ['memecoin-intelligence/docker-compose.yml'],
  ['memecoin-intelligence/docker-compose.production.yml'],
  ['solana-subscription-service/docker-compose.yml'],
  ['solana-subscription-service/docker-compose.prod.yml'],
  ['x-collector/compose.reply.yml'],
];

for (const files of stacks) {
  const name = files.join(' + ');
  // Validate the effective model, including optional profiles and merged overrides.
  // Never emit rendered Compose configs or load developer env files.
  const result = spawnSync('docker', [
    'compose', '--profile', '*', ...files.flatMap(file => ['-f', file]),
    'config', '--no-interpolate', '--no-env-resolution', '--format', 'json',
  ], {
    cwd: root, encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, COMPOSE_DISABLE_ENV_FILE: '1', COMPOSE_ENV_FILES: '' },
  });
  if (result.status !== 0) throw new Error('Cannot render ' + name);
  const services = Object.entries(JSON.parse(result.stdout).services);
  if (!services.length) throw new Error('Empty Compose stack ' + name);
  const unbounded = services.filter(([, { logging }]) => {
    const options = logging?.options;
    return logging?.driver !== 'json-file' || options?.['max-size'] !== '10m'
      || options?.['max-file'] !== '3';
  }).map(([service]) => service);
  if (unbounded.length) {
    console.error(name + ' missing log rotation for ' + unbounded.join(', '));
    process.exitCode = 1;
  } else console.log(name + ' passed for ' + services.length + ' services');
}
