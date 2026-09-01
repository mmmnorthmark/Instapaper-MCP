// The HTTP transport, exercised over a real socket.
//
// The property that matters is statelessness: a client must be able to call
// tools/list with no prior initialize and no session header, because on Cloud
// Run the next request may land on an instance that has never seen this
// client. Anything that reintroduces per-session state breaks here.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const PORT = 8794;
const BASE = `http://127.0.0.1:${PORT}`;

/** Start build/http.js with OAuth disabled and wait for it to accept traffic. */
async function startServer() {
  const child = spawn(process.execPath, ['build/http.js'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: {
      ...process.env,
      INSTAPAPER_CONSUMER_KEY: 'test-consumer-key',
      INSTAPAPER_CONSUMER_SECRET: 'test-consumer-secret',
      INSTAPAPER_USERNAME: 'user@example.com',
      INSTAPAPER_PASSWORD: 'test-password',
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
      MCP_SERVER_URL: '',
      STORAGE_BACKEND: 'memory',
      PORT: String(PORT),
      SERVER_HOST: '127.0.0.1',
      LOG_LEVEL: 'ERROR',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return child;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill('SIGKILL');
  throw new Error('server did not become healthy within 10s');
}

async function rpc(body) {
  const res = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  // Streamable HTTP replies as SSE; take the payload of the first data frame.
  const line = text.split('\n').find((l) => l.startsWith('data: '));
  return { status: res.status, body: JSON.parse(line ? line.slice(6) : text) };
}

let server;
test.before(async () => {
  server = await startServer();
});
test.after(async () => {
  if (server) {
    server.kill('SIGTERM');
    await once(server, 'exit');
  }
});

test('/health reports the running version and mode', async () => {
  const res = await fetch(`${BASE}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  const pkg = await import('../package.json', { with: { type: 'json' } });
  assert.equal(body.status, 'ok');
  assert.equal(body.server, 'instapaper-mcp-server');
  assert.equal(body.mode, 'stateless');
  assert.equal(body.oauth, false);
  assert.equal(body.version, pkg.default.version);
});

test('tools/list succeeds with no prior initialize', async () => {
  const { status, body } = await rpc({
    jsonrpc: '2.0',
    method: 'tools/list',
    params: {},
    id: 1,
  });
  assert.equal(status, 200);
  assert.ok(Array.isArray(body.result?.tools), `expected a tools array, got ${JSON.stringify(body)}`);
  assert.ok(body.result.tools.length > 0);
  assert.ok(body.result.tools.some((t) => t.name === 'list_bookmarks'));
});

test('each request is independent — no session id is issued or required', async () => {
  const first = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', params: {}, id: 1 }),
  });
  await first.text();
  assert.equal(
    first.headers.get('mcp-session-id'),
    null,
    'stateless mode must not hand out a session id'
  );

  // A second, wholly unrelated request must work the same way.
  const { body } = await rpc({ jsonrpc: '2.0', method: 'tools/list', params: {}, id: 2 });
  assert.equal(body.id, 2);
});

test('resources and prompts are reachable over the same transport', async () => {
  const resources = await rpc({ jsonrpc: '2.0', method: 'resources/list', params: {}, id: 3 });
  assert.ok(Array.isArray(resources.body.result?.resources));

  const prompts = await rpc({ jsonrpc: '2.0', method: 'prompts/list', params: {}, id: 4 });
  assert.ok(Array.isArray(prompts.body.result?.prompts));
});

test('GET and DELETE on /mcp answer 405, not 404', async () => {
  for (const method of ['GET', 'DELETE']) {
    const res = await fetch(`${BASE}/mcp`, { method });
    assert.equal(res.status, 405, `${method} /mcp`);
    const body = await res.json();
    assert.match(body.error.message, /stateless/i);
  }
});

test('the root path redirects to /mcp preserving the method', async () => {
  const res = await fetch(`${BASE}/`, { redirect: 'manual' });
  assert.equal(res.status, 307);
  assert.match(res.headers.get('location'), /\/mcp$/);
});
