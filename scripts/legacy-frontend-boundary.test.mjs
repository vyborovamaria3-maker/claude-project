import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const launcher = fileURLToPath(new URL('../solana-launcher/', import.meta.url));
const read = relative => fs.readFileSync(path.join(launcher, relative), 'utf8');

test('default Compose discovery and npm commands select the primary UI', () => {
  const candidates = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml']
    .filter(name => fs.existsSync(path.join(launcher, name)));
  assert.deepEqual(candidates, ['docker-compose.yml']);
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.scripts['compose:up'], 'docker compose --file docker-compose.yml up --build');
  assert.equal(pkg.scripts['compose:down'], 'docker compose --file docker-compose.yml down');
  const local = read('docker-compose.yml');
  const production = read('docker-compose.production.yml');
  assert.match(local, /dockerfile:\s*Dockerfile\.frontend\.prod/);
  assert.doesNotMatch(local + production, /build:\s*\.\/frontend\b|dockerfile:\s*frontend\/Dockerfile/);
});

test('historical API client and Compose remain available as explicitly documented legacy material', () => {
  assert.ok(read('frontend/lib/api.ts').includes('export const accountApi'));
  assert.match(read('docker-compose.legacy.yaml'), /build:\s*\.\/frontend/);
  assert.match(read('frontend/README.md'), /not a second deployable frontend/);
});
