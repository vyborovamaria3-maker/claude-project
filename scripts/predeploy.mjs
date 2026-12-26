import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { loadFixture } from './predeploy-fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npmScripts = new Set(['check', 'typecheck', 'lint', 'build', 'test', 'security:test',
  'test:user-upsert', 'bot:build', 'blockchain:integration-test', 'prisma:generate', 'prisma:deploy']);
const nodeOperations = {
  runtime: ['scripts/check-runtime-contract.mjs'],
  hygiene: ['scripts/repository-hygiene.mjs'],
  'predeploy-tests': ['--test', 'scripts/predeploy.test.mjs', 'scripts/predeploy-fixtures.test.mjs'],
  'release-policy': ['--test', 'scripts/release-trigger-policy.test.mjs', 'scripts/release-sha-policy.test.mjs'],
  'launcher-typecheck': ['node_modules/typescript/bin/tsc', '--noEmit'],
  'candle-syntax': ['--check', 'backend/candle-aggregator.js'],
  'session-http': ['tests/session-http-smoke.mjs'],
  'legacy-frontend-boundary': ['--test', 'scripts/legacy-frontend-boundary.test.mjs', 'solana-launcher/scripts/compose-down-volumes.test.mjs'],
};
const pythonOperations = {
  'secret-scan': ['security/audit/secret-scan.py', '--mode', 'current'],
  ruff: ['-m', 'ruff', 'check', 'app', 'tests'],
  mypy: ['-m', 'mypy', 'app'],
  pytest: ['-m', 'pytest', '-q'],
  'alembic-migrate': ['-m', 'alembic', 'upgrade', 'heads'],
  'admin-tests': ['-m', 'unittest', 'discover', '-s', 'admin-site/tests', '-v'],
  'intelligence-prepare': ['scripts/predeploy-python-fixtures.py'],
  'intelligence-tests': ['scripts/verify_intelligence.py'],
  'redis-auth': ['.github/scripts/test-shared-auth-redis.py', '--run-disposable'],
};

export function withinRoot(root, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || path.win32.isAbsolute(relative) || relative.includes('\\')) {
    throw new Error('Expected a relative repository path');
  }
  const resolved = path.resolve(root, relative);
  if (resolved !== path.resolve(root) && !resolved.startsWith(path.resolve(root) + path.sep)) {
    throw new Error('Path escapes repository');
  }
  if (fs.existsSync(resolved)) {
    const realRoot = fs.realpathSync(root);
    const real = fs.realpathSync(resolved);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new Error('Symlink escapes repository');
  }
  return resolved;
}

export function withinRootForCreate(root, relative) {
  const resolved = withinRoot(root, relative);
  const realRoot = fs.realpathSync(root);
  let ancestor = resolved;
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error('Output parent does not exist inside repository');
    ancestor = parent;
  }
  const realAncestor = fs.realpathSync(ancestor);
  if (realAncestor !== realRoot && !realAncestor.startsWith(realRoot + path.sep)) {
    throw new Error('Output path traverses a symlink outside repository');
  }
  return resolved;
}

export function validateManifest(manifest, root, tracked = []) {
  if (manifest.schemaVersion !== 1 || manifest.supportedNodeMajor !== 22 ||
      !Array.isArray(manifest.profiles) || !manifest.profiles.length ||
      manifest.profiles.some(profile => typeof profile !== 'string' || !/^[a-z0-9-]+$/.test(profile)) ||
      new Set(manifest.profiles).size !== manifest.profiles.length ||
      !Array.isArray(manifest.components) || !manifest.components.length ||
      manifest.components.some(component => !component || typeof component !== 'object' || Array.isArray(component)) ||
      !Array.isArray(manifest.checks) || !manifest.checks.length ||
      manifest.checks.some(check => !check || typeof check !== 'object' || Array.isArray(check))) {
    throw new Error('Invalid release manifest');
  }
  const ids = new Set();
  const covered = new Set();
  for (const component of manifest.components) {
    if (typeof component.id !== 'string' || !/^[a-z0-9-]+$/.test(component.id) || ids.has(component.id)) throw new Error('Duplicate/invalid component');
    ids.add(component.id);
    if (typeof component.path !== 'string' || !Array.isArray(component.manifests) ||
        component.manifests.some(file => typeof file !== 'string') ||
        (component.dependsOn !== undefined && (!Array.isArray(component.dependsOn) ||
          component.dependsOn.some(id => typeof id !== 'string')))) {
      throw new Error('Invalid component manifest fields: ' + component.id);
    }
    withinRoot(root, component.path);
    if (component.required !== true || typeof component.purpose !== 'string' || !component.purpose ||
        typeof component.owner !== 'string' || !component.owner ||
        typeof component.reviewer !== 'string' || !component.reviewer) throw new Error('Incomplete component');
    for (const file of component.manifests) {
      if (!fs.statSync(withinRoot(root, file)).isFile()) throw new Error(`Missing manifest: ${file}`);
      if (covered.has(file)) throw new Error(`Duplicate manifest ownership: ${file}`);
      covered.add(file);
    }
  }
  for (const file of tracked.filter(file => /(^|\/)(package\.json|pyproject\.toml|Cargo\.toml|go\.mod)$/.test(file))) {
    if (!covered.has(file)) throw new Error(`Uncovered workspace: ${file}`);
  }
  const componentById = new Map(manifest.components.map(component => [component.id, component]));
  for (const component of manifest.components) {
    if (component.dependsOn !== undefined && !Array.isArray(component.dependsOn)) {
      throw new Error('Invalid component dependencies: ' + component.id);
    }
    if ((component.dependsOn ?? []).some(id => !ids.has(id))) {
      throw new Error('Unknown component dependency: ' + component.id);
    }
  }
  const componentState = new Map();
  const visitComponent = id => {
    const state = componentState.get(id);
    if (state === 'visiting') throw new Error(`Component dependency cycle: ${id}`);
    if (state === 'visited') return;
    componentState.set(id, 'visiting');
    const component = componentById.get(id);
    for (const dependency of component.dependsOn ?? []) visitComponent(dependency);
    componentState.set(id, 'visited');
  };
  for (const component of manifest.components) visitComponent(component.id);

  const checkIds = new Set();
  for (const check of manifest.checks) {
    if (typeof check.id !== 'string' || !/^[a-z0-9-]+$/.test(check.id) || checkIds.has(check.id)) throw new Error('Duplicate/invalid check');
    checkIds.add(check.id);
    if (typeof check.component !== 'string' || !ids.has(check.component) ||
        typeof check.profile !== 'string' || !manifest.profiles.includes(check.profile) || check.required !== true ||
        typeof check.operation !== 'string') throw new Error('Invalid check scope');
    if (!Number.isInteger(check.timeoutSeconds) || check.timeoutSeconds < 1 || check.timeoutSeconds > 3600) throw new Error('Invalid timeout');
    if (check.requires !== undefined && (!Array.isArray(check.requires) ||
        check.requires.some(id => typeof id !== 'string') || new Set(check.requires).size !== check.requires.length)) {
      throw new Error('Invalid check dependencies: ' + check.id);
    }
    if (check.args !== undefined) throw new Error('Arbitrary command arguments are not allowed');
    if (['python:alembic-migrate', 'npm:prisma:deploy', 'python:intelligence-prepare', 'python:redis-auth'].includes(check.operation) && check.profile !== 'isolated-db') throw new Error('Migrations require an owned database fixture');
    const component = manifest.components.find(item => item.id === check.component);
    const cwd = withinRoot(root, check.cwd ?? component.path);
    if (check.operation === 'manual') {
      if (!check.reason) throw new Error('Manual gate must state its evidence requirement');
    } else if (check.operation.startsWith('npm:')) {
      const script = check.operation.slice(4);
      if (!npmScripts.has(script)) throw new Error('NPM operation is not allowlisted');
      const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
      if (!pkg.scripts?.[script]) throw new Error(`Missing npm script: ${check.id}`);
    } else if (!nodeOperations[check.operation.slice(5)] && check.operation.startsWith('node:')) {
      throw new Error('Node operation is not allowlisted');
    } else if (!pythonOperations[check.operation.slice(7)] && check.operation.startsWith('python:')) {
      throw new Error('Python operation is not allowlisted');
    } else if (!/^(node|python):/.test(check.operation)) throw new Error('Operation is not allowlisted');
  }
  for (const component of manifest.components) {
    if (!manifest.checks.some(check => check.component === component.id)) throw new Error(`Component has no check: ${component.id}`);
  }
  for (const check of manifest.checks) {
    if ((check.requires ?? []).some(id => !checkIds.has(id) || manifest.checks.findIndex(item => item.id === id) >= manifest.checks.indexOf(check))) throw new Error('Check dependencies must refer to an earlier check');
  }
  return manifest;
}

export function cleanEnvironment(parent, home) {
  const env = {};
  for (const [key, value] of Object.entries(parent)) {
    if (/^(path|systemroot|windir|comspec|pathext|systemdrive|number_of_processors)$/i.test(key)) env[key] = value;
  }
  if (process.platform === 'win32') {
    const key = Object.keys(env).find(name => name.toLowerCase() === 'path') ?? 'PATH';
    const gitBash = (env[key] ?? '').split(path.delimiter).map(entry => path.resolve(entry, '../bin'))
      .find(entry => fs.existsSync(path.join(entry, 'bash.exe')) && /[\\/]Git[\\/]bin$/i.test(entry));
    if (gitBash) env[key] = gitBash + path.delimiter + env[key];
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'core.longpaths';
    env.GIT_CONFIG_VALUE_0 = 'true';
  }
  const pathKey = Object.keys(env).find(name => name.toLowerCase() === 'path') ?? 'PATH';
  env[pathKey] = path.dirname(process.execPath) + path.delimiter + (env[pathKey] ?? '');
  for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']) env[name] = home;
  env.TEMP = env.TMP = env.TMPDIR = path.join(home, 'tmp');
  fs.mkdirSync(env.TMPDIR, { recursive: true });
  return { ...env, CI: '1', TZ: 'UTC', ENVIRONMENT: 'test', NEXT_TELEMETRY_DISABLED: '1',
    X_INTELLIGENCE_OUTBOX_ENABLED: 'false', TG_INTELLIGENCE_OUTBOX_ENABLED: 'false' };
}

export function redact(text) {
  return String(text).replace(/(Bearer\s+)\S+/gi, '$1[REDACTED]')
    .replace(/((?:postgres(?:ql)?|redis):\/\/[^\s:@/]+:)[^\s@/]+@/gi, '$1[REDACTED]@')
    .replace(/((?:password|api[_-]?key|access[_-]?token|bot[_-]?token)\s*[=:]\s*["']?)[^\s"',}]+/gi, '$1[REDACTED]');
}

function npmCli() {
  const executableDir = path.dirname(process.execPath);
  const candidates = [path.join(executableDir, 'node_modules/npm/bin/npm-cli.js'),
    path.join(executableDir, '../lib/node_modules/npm/bin/npm-cli.js'), process.env.npm_execpath];
  // Node can be installed separately from npm on Windows and Linux.
  for (const entry of (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)) {
    candidates.push(path.join(entry, 'node_modules/npm/bin/npm-cli.js'));
    for (const name of ['npm', 'npm.cmd']) {
      try { candidates.push(path.resolve(path.dirname(fs.realpathSync(path.join(entry, name))), '../npm/bin/npm-cli.js')); } catch {}
    }
  }
  const candidate = candidates.find(file => file && fs.existsSync(file));
  if (!candidate) throw new Error('npm CLI not found; launch through npm run predeploy or install npm beside Node');
  return candidate;
}

export function skipCount(output) {
  const numbers = [...output.matchAll(/(?:#|ℹ)\s*skipped\s+(\d+)|\b(\d+)\s+skipped\b|\bskipped\s*[=:]\s*(\d+)/gi)]
    .map(match => Number(match[1] ?? match[2] ?? match[3]));
  return numbers.length ? Math.max(...numbers) : 0;
}

export async function executeCheck(check, component, { root, output, python = 'python', parentEnv = process.env, fixture }) {
  if (check.operation === 'manual') return { status: 'BLOCKED', reason: check.reason };
  if (check.profile !== 'offline' && !(check.profile === 'isolated-db' && fixture?.envByComponent?.[component.id])) return { status: 'BLOCKED', reason: 'Requires an owned isolated fixture/browser harness or reviewed external evidence; ordinary runner cannot inherit database/provider credentials.' };
  const cwd = withinRoot(root, check.cwd ?? component.path);
  const ancestors = new Set([root, cwd]);
  for (let dir = path.dirname(cwd); dir.startsWith(root + path.sep); dir = path.dirname(dir)) ancestors.add(dir);
  for (const dir of ancestors) {
    if (fs.readdirSync(dir).some(name => /^\.env(?:\.|$)/.test(name) && !/\.(example|sample|template)(\.|$)/.test(name))) {
      return { status: 'BLOCKED', reason: 'A real .env file is present; use a clean disposable checkout.' };
    }
  }
  let executable = process.execPath;
  let args;
  if (check.operation.startsWith('npm:')) {
    if (!fs.existsSync(path.join(cwd, 'node_modules'))) return { status: 'BLOCKED', reason: 'Install workspace dependencies from its reviewed lockfile first.' };
    args = [npmCli(), 'run', check.operation.slice(4)];
  } else if (check.operation.startsWith('node:')) args = nodeOperations[check.operation.slice(5)];
  else { executable = python; args = pythonOperations[check.operation.slice(7)]; }
  if (!args) throw new Error('Operation is not allowlisted');
  // Keep nested Git/browser fixtures below Windows' traditional path limit.
  fs.mkdirSync(path.join(root, 'work'), { recursive: true });
  const home = fs.mkdtempSync(path.join(root, 'work', 'pd-'));
  const env = { ...cleanEnvironment(parentEnv, home), ...(check.profile === 'isolated-db' ? fixture.envByComponent[component.id] : {}) };
  env.PYTHON = python;
  if (check.operation === 'python:redis-auth') {
    // Pass only the already verified local engine address, never its user
    // config/credentials. The helper owns and checks its separate Redis fixture.
    const context = JSON.parse(execFileSync('docker', ['context', 'inspect', fixture.context],
      { encoding: 'utf8', windowsHide: true }))[0];
    const endpoint = context.Endpoints?.docker?.Host ?? '';
    if (!/^(npipe|unix):\/\//.test(endpoint)) throw new Error('Redis fixture requires the verified local Docker endpoint');
    env.PREDEPLOY_DOCKER_ENDPOINT = endpoint;
  }
  let text = '';
  let timedOut = false;
  let tooLarge = false;
  const started = Date.now();
  const result = await new Promise(resolve => {
    const child = spawn(executable, args, { cwd, env, shell: false, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    const stop = () => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        try { execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }); } catch {}
      } else { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, check.timeoutSeconds * 1000);
    const collect = chunk => {
      if (text.length + chunk.length > 8 * 1024 * 1024) { tooLarge = true; stop(); }
      else text += chunk.toString();
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.once('error', error => { clearTimeout(timer); resolve({ error: error.code ?? 'spawn error', code: null }); });
    child.once('close', code => { clearTimeout(timer); resolve({ code }); });
  });
  const log = `${check.id}.log`;
  fs.writeFileSync(path.join(output, log), redact(text), { mode: 0o600 });
  fs.rmSync(withinRoot(root, path.relative(root, home).replaceAll('\\', '/')), { recursive: true, force: true, maxRetries: 2 });
  const skipped = skipCount(text);
  const status = result.code !== 0 || timedOut || tooLarge ? 'FAIL' : skipped ? 'NOT RUN' : 'PASS';
  return { status, exitCode: result.code, durationMs: Date.now() - started, skipped, log,
    ...(result.error ? { reason: result.error } : {}),
    ...(timedOut ? { reason: 'Check timed out; its process tree was stopped.' } : {}),
    ...(tooLarge ? { reason: 'Check exceeded the output limit.' } : {}),
    ...(skipped && status === 'NOT RUN' ? { reason: 'Required tests were skipped; no successful certification.' } : {}) };
}

export function releaseDecision(checks, { dirty, supportedRuntime, requiredCheckIds }) {
  if (!Array.isArray(requiredCheckIds) || !requiredCheckIds.length) return 'NO-GO';
  const required = new Set(requiredCheckIds);
  if (required.size !== requiredCheckIds.length || checks.length !== required.size) return 'NO-GO';
  const seen = new Set();
  for (const check of checks) {
    if (!check || typeof check.id !== 'string' || !required.has(check.id) || seen.has(check.id)) return 'NO-GO';
    seen.add(check.id);
  }
  return !dirty && supportedRuntime && seen.size === required.size && checks.every(check => check.status === 'PASS')
    ? 'GO' : 'NO-GO';
}

export async function main(argv = process.argv.slice(2), { root = ROOT } = {}) {
  let profile = 'offline';
  let only;
  let plan = false;
  let output;
  let python = 'python';
  let fixture;
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (flag === '--profile') profile = argv[++index];
    else if (flag === '--only') only = argv[++index]?.split(',');
    else if (flag === '--plan') plan = true;
    else if (flag === '--output') output = argv[++index];
    else if (flag === '--python') python = argv[++index];
    else if (flag === '--fixture-env') fixture = loadFixture(argv[++index]);
    else if (flag === '--help') {
      console.log('node scripts/predeploy.mjs [--profile inventory|offline|isolated-db|browser|release] [--only check-id,...] [--plan] [--output new-directory] [--python executable]\nScoped PASS never implies release GO. External/DB/browser gates require separate reviewed evidence.');
      return 0;
    } else throw new Error(`Unknown option: ${flag}`);
  }
  const raw = fs.readFileSync(path.join(root, 'release-manifest.json'), 'utf8');
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const manifest = validateManifest(JSON.parse(raw), root, tracked);
  if (!['inventory', 'release', ...manifest.profiles].includes(profile)) throw new Error('Unknown profile');
  if (only?.some(id => !manifest.checks.some(check => check.id === id))) throw new Error('Unknown check ID');
  if (only?.some(id => profile !== 'release' && !manifest.checks.some(check => check.id === id && check.profile === profile))) throw new Error('Check is outside the selected profile');
  const requestedOutput = path.resolve(root, output ?? path.join('work', 'predeploy', new Date().toISOString().replaceAll(/[:.]/g, '-') + '-' + process.pid));
  const relativeOutput = path.relative(root, requestedOutput).split(path.sep).join('/');
  output = withinRootForCreate(root, relativeOutput);
  if (output === path.resolve(root) || fs.existsSync(output)) throw new Error('Output must be a new directory');
  fs.mkdirSync(output, { recursive: true, mode: 0o700 });
  const gitOutput = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const sha = gitOutput(['rev-parse', 'HEAD']);
  const dirtyBefore = Boolean(gitOutput(['status', '--porcelain', '--untracked-files=normal']));
  const supportedRuntime = Number(process.versions.node.split('.')[0]) === manifest.supportedNodeMajor;
  const results = [];
  for (const check of manifest.checks) {
    const selected = profile !== 'inventory' && (profile === 'release' || check.profile === profile) && (!only || only.includes(check.id));
    let result = { status: 'NOT RUN', reason: selected ? 'Plan only; no command executed.' : 'Outside this invocation; remains required for release.' };
    if (selected && !plan) {
      const missing = (check.requires ?? []).filter(id => !results.some(item => item.id === id && item.status === 'PASS'));
      result = missing.length ? { status: 'BLOCKED', reason: `Required preparation did not pass in this invocation: ${missing.join(', ')}` } : supportedRuntime
        ? await executeCheck(check, manifest.components.find(item => item.id === check.component), { root, output, python, fixture })
        : { status: 'BLOCKED', reason: `Use Node ${manifest.supportedNodeMajor}; current Node is ${process.versions.node}.` };
      console.log(`${check.id}: ${result.status}`);
    }
    results.push({ id: check.id, component: check.component, profile: check.profile, required: true, selected, ...result });
  }
  const selected = results.filter(check => check.selected);
  const scopeStatus = plan || profile === 'inventory' ? 'PLAN' : selected.length && selected.every(check => check.status === 'PASS') ? 'PASS' : 'BLOCKED';
  const shaAfter = gitOutput(['rev-parse', 'HEAD']);
  const dirtyAfter = Boolean(gitOutput(['status', '--porcelain', '--untracked-files=normal']));
  const dirty = dirtyBefore || dirtyAfter || sha !== shaAfter;
  const report = { schemaVersion: 1, sha, shaAfter, dirty, dirtyBefore, dirtyAfter, node: process.versions.node, supportedRuntime,
    manifestSha256: createHash('sha256').update(raw).digest('hex'), atUtc: new Date().toISOString(),
    profile, partial: Boolean(only), scopeStatus, releaseDecision: releaseDecision(results, { dirty, supportedRuntime, requiredCheckIds: manifest.checks.filter(check => check.required).map(check => check.id) }),
    components: manifest.components.length, checks: results };
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  const markdown = [`# Predeploy report`, ``, `SHA: ${sha}; dirty: ${dirty}; Node: ${process.versions.node}`,
    `Profile: ${profile}; scope: ${scopeStatus}; partial: ${Boolean(only)}; release: **${report.releaseDecision}**`, '',
    '| Check | Profile | Status | Evidence / reason |', '| --- | --- | --- | --- |',
    ...results.map(check => `| ${check.id} | ${check.profile} | ${check.status} | ${(check.log ?? check.reason).replaceAll('|', '/').replaceAll('\n', ' ')} |`)];
  fs.writeFileSync(path.join(output, 'report.md'), markdown.join('\n') + '\n', { mode: 0o600 });
  console.log(`Scope: ${scopeStatus}; release: ${report.releaseDecision}; report: ${path.relative(root, path.join(output, 'report.json'))}`);
  return ['PASS', 'PLAN'].includes(scopeStatus) ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code; }).catch(error => { console.error(redact(error.message)); process.exitCode = 1; });
}
