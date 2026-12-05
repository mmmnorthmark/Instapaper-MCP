// Test helpers: a stub Instapaper API served over localhost.
//
// The client talks HTTP, so the most faithful way to test it is to let it make
// real requests against a server we control and assert on what arrived. This
// catches URL-construction and parameter bugs that mocking the client's own
// methods would hide.
import http from 'node:http';
import { spawnSync } from 'node:child_process';

/** Sentinel route result: accept the request and never respond. */
export const NEVER_RESPOND = Symbol('never-respond');

export const TEST_CREDENTIALS = {
  consumerKey: 'test-consumer-key',
  consumerSecret: 'test-consumer-secret',
  username: 'user@example.com',
  password: 'test-password',
};

/**
 * Start a stub Instapaper API.
 *
 * `routes` maps a path (relative to the API root, e.g. '/bookmarks/list') to
 * either a response object or a function of the parsed form body. Unmatched
 * paths return 404 so that wrong-URL bugs surface as failures.
 */
export async function startStubApi(routes = {}) {
  const requests = [];

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const params = Object.fromEntries(new URLSearchParams(body));
      requests.push({ method: req.method, path: req.url, params, rawBody: body });

      // The API root is mounted at /api/1 to mirror the real service.
      const route = req.url.replace(/^\/api\/1/, '');

      if (route === '/oauth/access_token') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('oauth_token=test-token&oauth_token_secret=test-token-secret');
        return;
      }

      if (!(route in routes)) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end(`no stub route for ${route}`);
        return;
      }

      const handler = routes[route];
      const result = typeof handler === 'function' ? handler(params) : handler;

      if (result === NEVER_RESPOND) {
        return;
      }

      if (typeof result === 'string') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(result);
        return;
      }

      res.writeHead(result.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result.body ?? result));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    baseUrl: `http://127.0.0.1:${port}/api/1`,
    requests,
    /** Paths hit by the client, with the OAuth handshake filtered out. */
    apiPaths: () => requests.map((r) => r.path).filter((p) => !p.endsWith('/oauth/access_token')),
    close: () => new Promise((resolve) => server.close(resolve)),
    /**
     * Drop the listener and every open socket without waiting. server.close()
     * alone hangs while a keep-alive connection is still open, which is the
     * normal state when the client under test is a killed child process.
     */
    closeNow: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/**
 * Run `snippet` in a fresh Node process with `env` layered on top of a
 * minimal, credential-free baseline, and return whatever it writes to stdout.
 *
 * Needed because src/mcp-server.ts and the storage modules read their env at
 * module load, so a single process cannot exercise two configurations. It
 * also keeps the real ~/.env credentials out of every test: dotenv does not
 * override variables that are already set, and these placeholders are.
 */
export function runInChild(snippet, env = {}) {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', snippet], {
    cwd: new URL('..', import.meta.url).pathname,
    encoding: 'utf8',
    env: {
      ...process.env,
      INSTAPAPER_CONSUMER_KEY: 'test-consumer-key',
      INSTAPAPER_CONSUMER_SECRET: 'test-consumer-secret',
      INSTAPAPER_USERNAME: 'user@example.com',
      INSTAPAPER_PASSWORD: 'test-password',
      STORAGE_BACKEND: 'memory',
      LOG_LEVEL: 'ERROR',
      ...env,
    },
  });

  if (result.status !== 0) {
    throw new Error(
      `child exited ${result.status}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`
    );
  }
  return result.stdout;
}
