// OAuth client registrations must survive a process restart.
//
// This is the failure that is invisible until it bites: on Cloud Run at
// min-instances=0, an in-memory client map is dropped on every cold start,
// which silently kills the MCP portal's stored admin credential. The portal
// then shows the server as connected and every call 401s.
//
// The test writes in one process and reads in a second, because that is the
// only thing that actually distinguishes a persistent store from a memoized
// in-process Map.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInChild } from './helpers.js';

const CLIENT = {
  client_id: 'cold-start-client',
  client_name: 'Cold Start Test Client',
  redirect_uris: ['https://example.com/callback'],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
};

function sqliteEnv(dir) {
  return {
    STORAGE_BACKEND: 'sqlite',
    STORAGE_SQLITE_PATH: join(dir, 'oauth.sqlite'),
  };
}

test('a registered OAuth client survives a process restart (sqlite)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'articles-oauth-'));
  try {
    const env = sqliteEnv(dir);

    // Process 1: register.
    runInChild(
      `
      import { setOAuthClient } from './build/storage/oauth-client-store.js';
      await setOAuthClient(${JSON.stringify(CLIENT.client_id)}, ${JSON.stringify(CLIENT)});
      `,
      env
    );

    assert.ok(existsSync(join(dir, 'oauth.sqlite')), 'sqlite file should have been created');

    // Process 2: a cold start. Nothing is shared but the file on disk.
    const out = runInChild(
      `
      import { getOAuthClient } from './build/storage/oauth-client-store.js';
      const client = await getOAuthClient(${JSON.stringify(CLIENT.client_id)});
      console.log(JSON.stringify(client ?? null));
      `,
      env
    );

    const recovered = JSON.parse(out.trim().split('\n').pop());
    assert.ok(recovered, 'the client registration was lost across the restart');
    assert.equal(recovered.client_id, CLIENT.client_id);
    assert.deepEqual(recovered.redirect_uris, CLIENT.redirect_uris);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the memory backend does NOT survive a restart (the bug this guards)', () => {
  const env = { STORAGE_BACKEND: 'memory' };

  runInChild(
    `
    import { setOAuthClient } from './build/storage/oauth-client-store.js';
    await setOAuthClient('ephemeral', ${JSON.stringify(CLIENT)});
    `,
    env
  );

  const out = runInChild(
    `
    import { getOAuthClient } from './build/storage/oauth-client-store.js';
    console.log(JSON.stringify((await getOAuthClient('ephemeral')) ?? null));
    `,
    env
  );

  assert.equal(
    JSON.parse(out.trim().split('\n').pop()),
    null,
    'memory backend unexpectedly persisted — this test documents why Cloud Run must use firestore'
  );
});

test('authorization codes survive a restart too', () => {
  // /authorize, /callback and /token are three requests and Cloud Run may
  // route them to three instances. An in-memory code map produces
  // intermittent "Invalid OAuth callback" 400s after a good sign-in.
  const dir = mkdtempSync(join(tmpdir(), 'articles-codes-'));
  try {
    const env = sqliteEnv(dir);
    const entry = {
      clientId: 'cold-start-client',
      codeChallenge: 'challenge',
      redirectUri: 'https://example.com/callback',
      scopes: ['openid', 'email'],
    };

    runInChild(
      `
      import { setAuthorizationCode } from './build/storage/oauth-code-store.js';
      await setAuthorizationCode('code-key', ${JSON.stringify(entry)});
      `,
      env
    );

    const out = runInChild(
      `
      import { getAuthorizationCode } from './build/storage/oauth-code-store.js';
      console.log(JSON.stringify((await getAuthorizationCode('code-key')) ?? null));
      `,
      env
    );

    assert.deepEqual(JSON.parse(out.trim().split('\n').pop()), entry);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the firestore backend degrades to memory when the project is unset', () => {
  // A missing FIRESTORE_PROJECT_ID must not throw at startup and take the
  // whole service down; it logs and degrades. The log line is the signal.
  const dir = mkdtempSync(join(tmpdir(), 'articles-nofs-'));
  try {
    const out = runInChild(
      `
      import { setOAuthClient, getOAuthClient } from './build/storage/oauth-client-store.js';
      await setOAuthClient('k', ${JSON.stringify(CLIENT)});
      console.log(JSON.stringify((await getOAuthClient('k')) !== undefined));
      `,
      { STORAGE_BACKEND: 'firestore', FIRESTORE_PROJECT_ID: '', LOG_LEVEL: 'ERROR' }
    );
    assert.equal(JSON.parse(out.trim().split('\n').pop()), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
