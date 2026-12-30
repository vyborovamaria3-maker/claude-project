import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const expected = {
  'solana-server': ['helius_parse_transactions', 'helius_address_history', 'get_balance',
    'get_account_info', 'get_signatures', 'get_transaction', 'get_token_supply'],
  'x-server': ['search_recent_tweets', 'get_user_by_username', 'get_user_tweets'],
  'pumpfun-server': ['find_tokens', 'get_token', 'recent_trades', 'creator_summary'],
  'perplexity-upstream': ['perplexity_ask', 'perplexity_research', 'perplexity_reason',
    'perplexity_search'],
};
const safeEnvironment = () => Object.fromEntries(Object.entries(process.env)
  .filter(([name]) => /^(PATH|TEMP|TMP|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|USERPROFILE|PATHEXT|COMSPEC)$/i.test(name)));

test('reviewed BrowserMCP and Nx upgrades retain their installed CLI entrypoints', () => {
  for (const [name, flag, expectedOutput] of [
    ['@browsermcp/mcp', '--help', /mcp-server-browsermcp/],
    ['nx', '--version', /24\.1\.1/],
  ]) {
    const directory = path.resolve('node_modules', name);
    const pkg = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
    const executable = Object.values(pkg.bin)[0];
    const result = spawnSync(process.execPath, [
      '--import', pathToFileURL(path.resolve('tests/network-disabled.mjs')).href,
      path.resolve(directory, executable), flag,
    ], { encoding: 'utf8', timeout: 10000,
      env: { ...safeEnvironment(), NX_DAEMON: 'false', NX_NO_CLOUD: 'true' } });
    assert.equal(result.status, 0, 'Reviewed CLI failed to initialize');
    assert.match(result.stdout + result.stderr, expectedOutput);
  }
});

for (const [server, tools] of Object.entries(expected)) {
  test(`SDK upgrade preserves ${server} protocol and tool schemas`, async () => {
    const fixtureRoot = path.resolve(tmpdir());
    const directory = mkdtempSync(path.join(fixtureRoot, 'mcp-audit-'));
    const file = path.join(directory, 'fixture.db');
    const db = new Database(file);
    db.exec("CREATE TABLE dev_tokens(mint TEXT, symbol TEXT, name TEXT, creator TEXT, last_updated_at INTEGER); INSERT INTO dev_tokens VALUES('fixture-mint','FIXTURE','Fixture','fixture-owner',1)");
    db.close();
    const env = safeEnvironment();
    env.PUMPFUN_DB_PATH = file;
    env.X_BEARER_TOKEN = 'fixture-only';
    env.PERPLEXITY_API_KEY = 'fixture-only';
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', pathToFileURL(path.resolve('tests/network-disabled.mjs')).href,
        server === 'perplexity-upstream'
          ? path.resolve('node_modules/@perplexity-ai/mcp-server/dist/index.js')
          : path.resolve('dist/' + server + '.js')],
      env, stderr: 'pipe',
    });
    let diagnostics = '';
    transport.stderr?.on('data', chunk => { diagnostics += chunk.toString(); });
    const client = new Client({ name: 'compatibility-fixture', version: '1' });
    try {
      await client.connect(transport);
      const actual = await client.listTools();
      assert.deepEqual(actual.tools.map(t => t.name).sort(), [...tools].sort());
      assert(actual.tools.every(t => t.inputSchema.type === 'object'));
      if (server === 'perplexity-upstream') {
        assert(actual.tools.every(t => Object.keys(t.inputSchema.properties || {}).length > 0));
      }
      if (server === 'pumpfun-server') {
        const result = await client.callTool({ name: 'find_tokens', arguments: { query: 'FIXTURE', limit: 10 } });
        assert(!result.isError);
        assert.match(JSON.stringify(result.content), /fixture-mint/);
      }
    } catch (error) {
      throw new Error(error.message + ' ' + diagnostics.slice(-1000));
    } finally {
      await client.close();
      assert.equal(path.dirname(path.resolve(directory)), fixtureRoot);
      assert(path.basename(directory).startsWith('mcp-audit-'));
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
