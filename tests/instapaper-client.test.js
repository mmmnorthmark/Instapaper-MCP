import test from 'node:test';
import assert from 'node:assert/strict';
import { InstapaperClient } from '../build/instapaper-client.js';
import { startStubApi, NEVER_RESPOND, TEST_CREDENTIALS } from './helpers.js';

function makeClient(stub, overrides = {}) {
  return new InstapaperClient({ ...TEST_CREDENTIALS, baseUrl: stub.baseUrl, ...overrides });
}

test('authenticate exchanges credentials for OAuth tokens', async (t) => {
  const stub = await startStubApi();
  t.after(() => stub.close());

  const client = makeClient(stub);
  await client.authenticate();

  const handshake = stub.requests[0];
  assert.equal(handshake.params.x_auth_username, TEST_CREDENTIALS.username);
  assert.equal(handshake.params.x_auth_password, TEST_CREDENTIALS.password);
  assert.equal(handshake.params.x_auth_mode, 'client_auth');
  assert.equal(handshake.params.oauth_signature_method, 'HMAC-SHA1');
  assert.ok(handshake.params.oauth_signature, 'handshake must be signed');
  // No token exists yet, so the handshake must not claim one.
  assert.equal(handshake.params.oauth_token, undefined);
});

test('authenticated requests are signed with the access token', async (t) => {
  const stub = await startStubApi({ '/folders/list': { body: [] } });
  t.after(() => stub.close());

  await makeClient(stub).listFolders();

  const apiCall = stub.requests.at(-1);
  assert.equal(apiCall.params.oauth_token, 'test-token');
  assert.ok(apiCall.params.oauth_signature);
  assert.equal(apiCall.params.oauth_version, '1.0');
});

test('a single authentication is reused across requests', async (t) => {
  const stub = await startStubApi({ '/folders/list': { body: [] } });
  t.after(() => stub.close());

  const client = makeClient(stub);
  await client.listFolders();
  await client.listFolders();

  const handshakes = stub.requests.filter((r) => r.path.endsWith('/oauth/access_token'));
  assert.equal(handshakes.length, 1, 'client should authenticate lazily, exactly once');
});

test('each request uses a fresh nonce', async (t) => {
  const stub = await startStubApi({ '/folders/list': { body: [] } });
  t.after(() => stub.close());

  const client = makeClient(stub);
  await client.listFolders();
  await client.listFolders();

  const nonces = stub.requests.map((r) => r.params.oauth_nonce);
  assert.equal(new Set(nonces).size, nonces.length, 'nonces must not repeat');
});

test('percentEncode escapes the characters OAuth reserves', () => {
  const client = new InstapaperClient(TEST_CREDENTIALS);
  const encode = (value) => client.percentEncode(value);

  assert.equal(encode("!'()*"), '%21%27%28%29%2A');
  assert.equal(encode('a b'), 'a%20b');
  assert.equal(encode('a+b'), 'a%2Bb');
  // Unreserved characters must pass through untouched.
  assert.equal(encode('aZ0-._~'), 'aZ0-._~');
});

test('listBookmarks drops non-bookmark envelope items', async (t) => {
  const stub = await startStubApi({
    '/bookmarks/list': {
      body: [
        { type: 'user', user_id: 1 },
        { type: 'bookmark', bookmark_id: 10, title: 'Kept' },
        { type: 'meta', value: 'ignored' },
      ],
    },
  });
  t.after(() => stub.close());

  const bookmarks = await makeClient(stub).listBookmarks();

  assert.deepEqual(bookmarks, [{ type: 'bookmark', bookmark_id: 10, title: 'Kept' }]);
});

test('listBookmarks forwards folder, limit and have filters', async (t) => {
  const stub = await startStubApi({ '/bookmarks/list': { body: [] } });
  t.after(() => stub.close());

  await makeClient(stub).listBookmarks({ folder: 'starred', limit: 40, have: '1,2' });

  const { params } = stub.requests.at(-1);
  assert.equal(params.folder_id, 'starred');
  assert.equal(params.limit, '40');
  assert.equal(params.have, '1,2');
});

test('addPrivateBookmark sends content and source label instead of a URL', async (t) => {
  const stub = await startStubApi({
    '/bookmarks/add': { body: [{ bookmark_id: 55, private_source: 'notebook' }] },
  });
  t.after(() => stub.close());

  const bookmark = await makeClient(stub).addPrivateBookmark('<p>notes</p>', {
    source_label: 'notebook',
    title: 'My notes',
  });

  const { params } = stub.requests.at(-1);
  assert.equal(params.content, '<p>notes</p>');
  assert.equal(params.is_private_from_source, 'notebook');
  assert.equal(params.title, 'My notes');
  assert.equal(params.url, undefined, 'private bookmarks must not send a url');
  assert.equal(bookmark.bookmark_id, 55);
});

test('a private bookmark without content is rejected before any request', async (t) => {
  const stub = await startStubApi({ '/bookmarks/add': { body: [] } });
  t.after(() => stub.close());

  const client = makeClient(stub);
  await client.authenticate();
  const before = stub.requests.length;

  await assert.rejects(
    () => client.addBookmark('', { is_private_from_source: 'email' }),
    /content parameter is required/
  );
  assert.equal(stub.requests.length, before, 'no request should be sent');
});

test('upstream error bodies are not leaked to the caller', async (t) => {
  const stub = await startStubApi({
    '/bookmarks/list': { status: 500, body: { detail: 'token test-token-secret leaked' } },
  });
  t.after(() => stub.close());

  await assert.rejects(
    () => makeClient(stub).listBookmarks(),
    (error) => {
      assert.match(error.message, /API request failed: 500/);
      assert.doesNotMatch(error.message, /leaked/);
      assert.doesNotMatch(error.message, /test-token-secret/);
      return true;
    }
  );
});

test('requests abort once the timeout elapses', async (t) => {
  // A route that never responds; only the client-side timeout can end this.
  const stub = await startStubApi({ '/folders/list': () => NEVER_RESPOND });
  t.after(() => stub.close());

  const client = makeClient(stub, { requestTimeoutMs: 150 });
  await assert.rejects(() => client.listFolders(), /timed out after 150ms/);
});

test('verifyCredentials reports success and hits the documented endpoint', async (t) => {
  const stub = await startStubApi({
    '/account/verify_credentials': { body: [{ type: 'user', user_id: 7 }] },
  });
  t.after(() => stub.close());

  assert.equal(await makeClient(stub).verifyCredentials(), true);
  // Regression guard: the endpoint is joined onto a baseUrl that already ends
  // in /api/1, so it must not repeat that prefix.
  assert.deepEqual(stub.apiPaths(), ['/api/1/account/verify_credentials']);
});

test('verifyCredentials reports failure when the account check is rejected', async (t) => {
  const stub = await startStubApi({
    '/account/verify_credentials': { status: 403, body: { error: 'bad credentials' } },
  });
  t.after(() => stub.close());

  assert.equal(await makeClient(stub).verifyCredentials(), false);
});
