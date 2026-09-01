// Per-tool role authorization.
//
// The rules that matter here are the two the pattern says services keep
// getting wrong: RBAC must be OFF when no tier is configured (so single-user
// and stdio deployments are untouched), and once ANY tier is configured it
// must fail closed rather than fall through.

import test from 'node:test';
import assert from 'node:assert/strict';

const { requireRole, isRbacEnabled, getRoleForIdentity } = await import('../build/auth/roleAuthz.js');

const reader = { email: 'reader@example.com', sub: 'r1', groups: [] };
const admin = { email: 'admin@example.com', sub: 'a1', groups: [] };
const stranger = { email: 'nobody@example.com', sub: 'n1', groups: [] };

/** Set the three email tiers for the duration of `fn`. */
function withTiers(tiers, fn) {
  const keys = [
    'IDENTITY_ROLE_ADMIN_EMAILS',
    'IDENTITY_ROLE_WRITER_EMAILS',
    'IDENTITY_ROLE_READER_EMAILS',
    'IDENTITY_ROLE_ADMIN_GROUPS',
    'IDENTITY_ROLE_WRITER_GROUPS',
    'IDENTITY_ROLE_READER_GROUPS',
  ];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, tiers);
  try {
    return fn();
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test('RBAC is off when no tier is configured', () => {
  withTiers({}, () => {
    assert.equal(isRbacEnabled(), false);
    // Every tool, including admin-tier deletes, and even with no identity at
    // all — this is the stdio and single-user path.
    requireRole('reader', null, 'list_bookmarks');
    requireRole('writer', null, 'add_bookmark');
    requireRole('admin', null, 'delete_bookmark');
  });
});

test('a reader-tier identity is admitted to a reader tool', () => {
  withTiers({ IDENTITY_ROLE_READER_EMAILS: reader.email }, () => {
    assert.equal(isRbacEnabled(), true);
    assert.equal(getRoleForIdentity(reader), 'reader');
    requireRole('reader', reader, 'list_bookmarks');
  });
});

test('a reader-tier identity is denied a writer tool', () => {
  withTiers({ IDENTITY_ROLE_READER_EMAILS: reader.email }, () => {
    assert.throws(
      () => requireRole('writer', reader, 'add_bookmark'),
      (err) => {
        // The message has to name the tool and the required tier, or the
        // denial is unactionable for whoever hits it.
        assert.match(err.message, /add_bookmark/);
        assert.match(err.message, /writer/);
        return true;
      }
    );
  });
});

test('an admin-tier identity is admitted to the same writer tool', () => {
  withTiers({ IDENTITY_ROLE_ADMIN_EMAILS: admin.email }, () => {
    assert.equal(getRoleForIdentity(admin), 'admin');
    requireRole('writer', admin, 'add_bookmark');
    requireRole('admin', admin, 'delete_bookmark');
  });
});

test('once RBAC is on it fails closed for an unlisted identity', () => {
  withTiers({ IDENTITY_ROLE_READER_EMAILS: reader.email }, () => {
    assert.throws(() => requireRole('reader', stranger, 'list_bookmarks'), /no role is configured/);
  });
});

test('once RBAC is on a request with no identity is denied', () => {
  withTiers({ IDENTITY_ROLE_READER_EMAILS: reader.email }, () => {
    assert.throws(() => requireRole('reader', null, 'list_bookmarks'), /no identity/);
  });
});

test('email matching ignores case and surrounding whitespace', () => {
  withTiers({ IDENTITY_ROLE_ADMIN_EMAILS: '  Admin@Example.COM , other@example.com ' }, () => {
    assert.equal(getRoleForIdentity(admin), 'admin');
  });
});

test('the highest matching tier wins', () => {
  withTiers(
    {
      IDENTITY_ROLE_READER_EMAILS: admin.email,
      IDENTITY_ROLE_ADMIN_EMAILS: admin.email,
    },
    () => {
      assert.equal(getRoleForIdentity(admin), 'admin');
    }
  );
});

// --- the gate as actually wired -------------------------------------------
// The tests above prove requireRole is correct. These prove it is CONNECTED:
// they dispatch a real tools/call through the server's CallTool handler. This
// is the check that catches the failure mode the pattern warns about — a gate
// that exists in the codebase but is guarded by `if (identity)` and so never
// fires for a real caller.

import { runInChild } from './helpers.js';

/** Dispatch one tools/call as `identity`, returning the handler's outcome. */
function callToolAs(toolName, identity, tiers) {
  const out = runInChild(
    `
    import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
    import { Client } from '@modelcontextprotocol/sdk/client/index.js';
    import { createMcpServer } from './build/mcp-server.js';
    import { identityContext } from './build/auth/identityJwtVerifier.js';

    const server = createMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'rbac-test', version: '0.0.0' });
    await client.connect(clientTransport);

    const identity = ${JSON.stringify(identity)};
    const run = (fn) => (identity ? identityContext.run(identity, fn) : fn());

    let outcome;
    try {
      // The tool arguments are deliberately invalid. A denial must happen
      // before any argument parsing or network call, so "denied" and
      // "reached the tool body" stay distinguishable.
      const res = await run(() =>
        client.callTool({ name: ${JSON.stringify(toolName)}, arguments: {} })
      );
      // The CallTool handler catches tool errors and returns them as an
      // error RESULT rather than throwing, so surface the text here.
      const text = (res.content ?? []).map((c) => c.text ?? '').join(' ');
      outcome = { denied: false, message: text || 'call returned' };
    } catch (err) {
      outcome = { denied: /requires role/.test(err.message), message: err.message };
    }
    console.log(JSON.stringify(outcome));
    await client.close();
    `,
    { INSTAPAPER_ENABLE_DESTRUCTIVE_TOOLS: 'true', ...tiers }
  );
  return JSON.parse(out.trim().split('\n').pop());
}

test('the gate is wired: a reader is denied a writer tool through tools/call', () => {
  const result = callToolAs('add_bookmark', reader, {
    IDENTITY_ROLE_READER_EMAILS: reader.email,
  });
  assert.equal(result.denied, true, `expected a denial, got: ${result.message}`);
  assert.match(result.message, /add_bookmark/);
  assert.match(result.message, /writer/);
});

test('the gate is wired: a reader is denied an admin delete', () => {
  const result = callToolAs('delete_bookmark', reader, {
    IDENTITY_ROLE_READER_EMAILS: reader.email,
  });
  assert.equal(result.denied, true, `expected a denial, got: ${result.message}`);
  assert.match(result.message, /admin/);
});

test('the gate does not fail open when the caller has no identity', () => {
  // A null identity with RBAC enabled must be refused. Guarding the gate on
  // `if (identity)` would let this through, which is the bug in question:
  // behind an MCP portal, that is every caller.
  const result = callToolAs('add_bookmark', null, {
    IDENTITY_ROLE_READER_EMAILS: reader.email,
  });
  assert.equal(result.denied, true, `expected a denial, got: ${result.message}`);
});

test('a reader reaches the body of a reader tool', () => {
  // Denial happens before argument validation, so getting a validation error
  // instead of a role error proves the gate let the call through.
  //
  // get_article_content is chosen deliberately: with no bookmark_id it fails
  // its own argument check before any outbound request, so this test never
  // touches the real Instapaper API.
  const result = callToolAs('get_article_content', reader, {
    IDENTITY_ROLE_READER_EMAILS: reader.email,
  });
  assert.equal(result.denied, false, `unexpected denial: ${result.message}`);
  assert.match(result.message, /bookmark_id/);
});

test('with no tiers configured every tool is reachable (stdio path)', () => {
  const result = callToolAs('delete_bookmark', null, {});
  assert.equal(result.denied, false, `unexpected denial: ${result.message}`);
});
