import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { withinRoot, withinRootForCreate, validateManifest, cleanEnvironment, executeCheck, releaseDecision, skipCount, redact, main } from './predeploy.mjs';

function fixture(t, script = 'console.log("fixture passed");') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'predeploy-regression-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.writeFileSync(path.join(root, 'scripts/check-runtime-contract.mjs'), script);
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  const output = path.join(root, 'evidence');
  fs.mkdirSync(output);
  const component = { id: 'fixture', path: '.', required: true, purpose: 'fixture', owner: 'test', reviewer: 'test', manifests: ['package.json'] };
  const check = { id: 'fixture-check', component: component.id, profile: 'offline', operation: 'node:runtime', required: true, timeoutSeconds: 5 };
  const manifest = { schemaVersion: 1, supportedNodeMajor: 22, profiles: ['offline'], components: [component], checks: [check] };
  return { root, output, component, check, manifest };
}

test('output directories cannot escape through traversal or an existing symlink ancestor', t => {
  const { root } = fixture(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'predeploy-output-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  assert.throws(() => withinRootForCreate(root, '../outside/report'), /Path escapes repository/);
  const link = path.join(root, 'external-output');
  fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => withinRootForCreate(root, 'external-output/nested/report'), /symlink outside repository/);
  assert.equal(withinRootForCreate(root, 'work/predeploy/report'), path.join(root, 'work', 'predeploy', 'report'));
});

test('manifest rejects an uncovered workspace, duplicate check and arbitrary command arguments', t => {
  const { root, manifest } = fixture(t);
  assert.throws(() => validateManifest(manifest, root, ['other/package.json']), /Uncovered workspace/);
  const duplicate = structuredClone(manifest);
  duplicate.checks.push(duplicate.checks[0]);
  assert.throws(() => validateManifest(duplicate, root), /Duplicate\/invalid check/);
  const injection = structuredClone(manifest);
  injection.checks[0].args = ['--eval', 'process.exit(0)'];
  assert.throws(() => validateManifest(injection, root), /Arbitrary command arguments/);
  injection.checks[0].args = undefined;
  injection.checks[0].operation = 'npm:db:reset';
  assert.throws(() => validateManifest(injection, root), /not allowlisted/);
  injection.checks[0].operation = 'python:redis-auth';
  assert.throws(() => validateManifest(injection, root), /owned database fixture/);
});

test('manifest rejects malformed profile, component and check dependency fields', t => {
  const { root, manifest } = fixture(t);
  const profiles = structuredClone(manifest);
  profiles.profiles = ['offline', 'offline'];
  assert.throws(() => validateManifest(profiles, root), /Invalid release manifest/);
  const component = structuredClone(manifest);
  component.components[0].manifests = 'package.json';
  assert.throws(() => validateManifest(component, root), /Invalid component manifest fields/);
  const requires = structuredClone(manifest);
  requires.checks[0].requires = 'fixture-check';
  assert.throws(() => validateManifest(requires, root), /Invalid check dependencies/);
});

test('manifest rejects unknown and malformed component dependencies before traversal', t => {
  const { root, manifest } = fixture(t);
  const unknown = structuredClone(manifest);
  unknown.components[0].dependsOn = ['missing-component'];
  assert.throws(() => validateManifest(unknown, root), /Unknown component dependency: fixture/);
  const malformed = structuredClone(manifest);
  malformed.components[0].dependsOn = 'fixture';
  assert.throws(() => validateManifest(malformed, root), /Invalid component manifest fields: fixture/);
});

test('manifest rejects cyclic component dependencies', t => {
  const { root, manifest } = fixture(t);
  const dependent = {
    ...manifest.components[0],
    id: 'dependent',
    manifests: [],
    dependsOn: ['fixture'],
  };
  manifest.components[0].dependsOn = ['dependent'];
  manifest.components.push(dependent);
  manifest.checks.push({
    ...manifest.checks[0],
    id: 'dependent-check',
    component: 'dependent',
  });
  assert.throws(() => validateManifest(manifest, root), /Component dependency cycle/);
});

test('paths cannot escape through traversal, absolute paths or a symlink', t => {
  const { root } = fixture(t);
  for (const value of ['../elsewhere', '/elsewhere', 'C:/elsewhere', '..\\elsewhere']) {
    assert.throws(() => withinRoot(root, value));
  }
  const link = path.join(root, 'external');
  fs.symlinkSync(os.tmpdir(), link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => withinRoot(root, 'external'), /Symlink escapes/);
});

test('child process receives no ambient provider credentials, database DSNs or real home', async t => {
  const state = fixture(t, `
    import {execFileSync} from 'node:child_process';
    if (process.env.DATABASE_URL || process.env.TELEGRAM_BOT_TOKEN || process.env.API_KEY || process.env.NODE_OPTIONS) process.exit(9);
    if (execFileSync('node',['-p','process.versions.node'],{encoding:'utf8'}).trim() !== process.versions.node) process.exit(10);
    console.log(JSON.stringify({home:process.env.HOME, timezone:process.env.TZ}));
  `);
  const parentEnv = { ...process.env, DATABASE_URL: 'postgresql://real.invalid/private', TELEGRAM_BOT_TOKEN: 'private', API_KEY: 'private', NODE_OPTIONS: '--bad-option' };
  const result = await executeCheck(state.check, state.component, { ...state, parentEnv });
  assert.equal(result.status, 'PASS');
  const log = fs.readFileSync(path.join(state.output, result.log), 'utf8');
  assert.match(log, /pd-/);
  assert.match(log, /UTC/);
  assert.ok(!log.includes('private'));
  const env = cleanEnvironment(parentEnv, path.join(state.output, 'other-home'));
  assert.equal(env.DATABASE_URL, undefined);
  assert.notEqual(env.HOME, process.env.HOME);
});

test('a nonzero command exit is FAIL and captured output is sanitized', async t => {
  const state = fixture(t, 'console.log("Bearer fixture-token password=fixture-password"); process.exit(7);');
  const result = await executeCheck(state.check, state.component, state);
  assert.equal(result.status, 'FAIL');
  assert.equal(result.exitCode, 7);
  const log = fs.readFileSync(path.join(state.output, result.log), 'utf8');
  assert.ok(!log.includes('fixture-token'));
  assert.ok(!log.includes('fixture-password'));
});

test('skipped required tests never certify the check', async t => {
  const state = fixture(t, 'console.log("# tests 3\\n# pass 2\\n# skipped 1");');
  const result = await executeCheck(state.check, state.component, state);
  assert.equal(result.status, 'NOT RUN');
  assert.equal(result.skipped, 1);
  assert.equal(skipCount('430 passed, 8 skipped in 4.5s'), 8);
  assert.equal(skipCount('Ran 48 tests\nOK (skipped=7)'), 7);
  assert.equal(skipCount('Ran 48 tests\nOK'), 0);
});

test('real dotenv files block execution but examples do not', async t => {
  const state = fixture(t);
  fs.writeFileSync(path.join(state.root, '.env.local'), 'DATABASE_URL=private');
  const blocked = await executeCheck(state.check, state.component, state);
  assert.equal(blocked.status, 'BLOCKED');
  fs.renameSync(path.join(state.root, '.env.local'), path.join(state.root, '.env.example'));
  assert.equal((await executeCheck(state.check, state.component, state)).status, 'PASS');
});

test('manual and database gates cannot silently run with a workstation environment', async t => {
  const state = fixture(t);
  assert.equal((await executeCheck({ ...state.check, operation: 'manual', reason: 'needs independent review' }, state.component, state)).status, 'BLOCKED');
  assert.equal((await executeCheck({ ...state.check, profile: 'isolated-db' }, state.component, state)).status, 'BLOCKED');
});

test('timeout stops the owned child process and records FAIL', async t => {
  const state = fixture(t, 'setInterval(() => {}, 100);');
  const result = await executeCheck({ ...state.check, timeoutSeconds: 1 }, state.component, state);
  assert.equal(result.status, 'FAIL');
  assert.match(result.reason, /timed out/);
});

test('release GO requires exact coverage of every required check, clean source and the supported runtime', () => {
  const requiredCheckIds = ['backend-tests', 'payment-rehearsal'];
  const ready = { dirty: false, supportedRuntime: true, requiredCheckIds };
  const passed = [
    { id: 'backend-tests', status: 'PASS' },
    { id: 'payment-rehearsal', status: 'PASS' },
  ];
  assert.equal(releaseDecision([], ready), 'NO-GO');
  assert.equal(releaseDecision([{ id: 'backend-tests', status: 'PASS' }], ready), 'NO-GO');
  assert.equal(releaseDecision([...passed, passed[0]], ready), 'NO-GO');
  assert.equal(releaseDecision([...passed, { id: 'unlisted-check', status: 'PASS' }], ready), 'NO-GO');
  assert.equal(releaseDecision([{ id: 'backend-tests', status: 'PASS' }, { id: 'payment-rehearsal', status: 'NOT RUN' }], ready), 'NO-GO');
  assert.equal(releaseDecision(passed, { ...ready, dirty: true }), 'NO-GO');
  assert.equal(releaseDecision(passed, { ...ready, supportedRuntime: false }), 'NO-GO');
  assert.equal(releaseDecision(passed, ready), 'GO');
  assert.equal(releaseDecision(passed, { dirty: false, supportedRuntime: true }), 'NO-GO');
  assert.match(redact('postgresql://user:fixture-password@127.0.0.1/db'), /REDACTED/);
});

test('a successful command that changes tracked source cannot certify the release', async t => {
  const state = fixture(t, `import fs from 'node:fs'; fs.writeFileSync('package.json','{"changed":true}');`);
  fs.writeFileSync(path.join(state.root, 'release-manifest.json'), JSON.stringify(state.manifest));
  fs.writeFileSync(path.join(state.root, '.gitignore'), '/work/\n');
  const git = args => execFileSync('git', args, { cwd: state.root, stdio: 'ignore' });
  git(['init']);
  git(['add', '.']);
  git(['-c', 'user.name=Predeploy fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture']);
  await main(['--profile', 'offline', '--output', 'work/report'], { root: state.root });
  const report = JSON.parse(fs.readFileSync(path.join(state.root, 'work/report/report.json'), 'utf8'));
  assert.equal(report.dirtyBefore, false);
  if (Number(process.versions.node.split('.')[0]) === 22) assert.equal(report.dirtyAfter, true);
  else assert.equal(report.checks[0].status, 'BLOCKED');
  assert.equal(report.releaseDecision, 'NO-GO');
});
