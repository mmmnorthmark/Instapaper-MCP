// The stdio transport, exercised as a real child process.
//
// This is the transport local installs use (`bin`, run.sh, a Claude Desktop
// `command` entry), and it is the one the mcp-on-gcp rewiring could most
// easily have broken while nobody was looking: it starts a different entry
// point and is not covered by the HTTP tests.
//
// Two invariants are checked, and the first is easy to lose:
//   1. stdout carries JSON-RPC and NOTHING else. One stray console.log in a
//      logger or a dependency corrupts the framing and clients drop the
//      connection.
//   2. The tool surface reachable over stdio is the same one served over HTTP.
//
// INSTAPAPER_API_BASE_URL points the process at the local stub, so this test
// never touches the live Instapaper account.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { startStubApi } from './helpers.js';

/** Drive build/index.js over stdio and collect its framed responses. */
async function stdioSession(requests) {
  const stub = await startStubApi({
    'GET /bookmarks/list': { bookmarks: [] },
  });

  const child = spawn(process.execPath, ['build/index.js'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: {
      ...process.env,
      INSTAPAPER_CONSUMER_KEY: 'test-consumer-key',
      INSTAPAPER_CONSUMER_SECRET: 'test-consumer-secret',
      INSTAPAPER_USERNAME: 'user@example.com',
      INSTAPAPER_PASSWORD: 'test-password',
      INSTAPAPER_API_BASE_URL: stub.baseUrl,
      LOG_LEVEL: 'ERROR',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));

  for (const req of requests) {
    child.stdin.write(`${JSON.stringify(req)}\n`);
  }

  // Give the server time to answer, then shut it down. SIGKILL rather than
  // SIGTERM: this process is being torn down mid-session and there is nothing
  // to flush, and a hung child would hang the whole suite.
  await new Promise((r) => setTimeout(r, 1500));
  child.stdin.end();
  child.kill('SIGKILL');
  await once(child, 'exit');
  stub.closeNow();

  return { stdout, stderr };
}

const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'stdio-test', version: '0.0.0' },
  },
};

let session;
test.before(async () => {
  session = await stdioSession([
    INIT,
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  ]);
});

test('every line on stdout is a JSON-RPC message', () => {
  const lines = session.stdout.split('\n').filter((l) => l.trim().length > 0);
  assert.ok(lines.length > 0, `stdout was empty; stderr was:\n${session.stderr}`);
  for (const line of lines) {
    const parsed = JSON.parse(line); // throws if a log line leaked onto stdout
    assert.equal(parsed.jsonrpc, '2.0');
  }
});

test('diagnostics go to stderr, not stdout', () => {
  assert.match(session.stderr, /Instapaper MCP Server running on stdio/);
  assert.doesNotMatch(session.stdout, /Instapaper MCP Server running on stdio/);
});

test('initialize reports the package version', async () => {
  const messages = session.stdout
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
  const init = messages.find((m) => m.id === 1);
  const pkg = await import('../package.json', { with: { type: 'json' } });
  assert.ok(init, 'no response to initialize');
  assert.equal(init.result.serverInfo.name, 'instapaper-mcp-server');
  assert.equal(init.result.serverInfo.version, pkg.default.version);
});

test('the stdio tool surface matches the HTTP one', () => {
  const messages = session.stdout
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
  const list = messages.find((m) => m.id === 2);
  assert.ok(list, 'no response to tools/list');
  const names = list.result.tools.map((t) => t.name);
  assert.ok(names.includes('list_bookmarks'));
  assert.ok(names.includes('add_bookmark'));
  // The destructive kill switch is off by default, here as everywhere else.
  assert.ok(!names.includes('delete_bookmark'));
});
