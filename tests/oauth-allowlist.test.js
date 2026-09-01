// ALLOWED_GOOGLE_EMAILS is the gate every user passes.
//
// It lives inside verifyAccessToken, which runs before any role check, so an
// unlisted email is refused here and RBAC never executes. That ordering is
// why the allowlist must equal the union of the role tiers — a user who is in
// a tier but not on the allowlist is locked out with a confusing 403.
//
// Google's tokeninfo endpoint is stubbed at globalThis.fetch so the real
// allowlist code runs against a controlled token.

import test from 'node:test';
import assert from 'node:assert/strict';

process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
process.env.MCP_SERVER_URL = 'http://localhost:8787';

const { createGoogleOAuthProvider } = await import('../build/auth/googleOAuthProvider.js');
const { identityContext } = await import('../build/auth/identityJwtVerifier.js');

const provider = createGoogleOAuthProvider();

/** Answer Google's tokeninfo with a token for `email`, for one call. */
function stubTokenInfo(email) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.match(String(url), /oauth2\.googleapis\.com\/tokeninfo/);
    return {
      ok: true,
      json: async () => ({
        aud: process.env.GOOGLE_CLIENT_ID,
        email,
        email_verified: 'true',
        expires_in: '3600',
        scope: 'openid email profile',
        sub: 'google-sub-123',
      }),
    };
  };
  return () => {
    globalThis.fetch = original;
  };
}

function withAllowlist(value, fn) {
  const saved = process.env.ALLOWED_GOOGLE_EMAILS;
  if (value === undefined) delete process.env.ALLOWED_GOOGLE_EMAILS;
  else process.env.ALLOWED_GOOGLE_EMAILS = value;
  return (async () => {
    try {
      return await fn();
    } finally {
      if (saved === undefined) delete process.env.ALLOWED_GOOGLE_EMAILS;
      else process.env.ALLOWED_GOOGLE_EMAILS = saved;
    }
  })();
}

test('an allowlisted email is admitted', async () => {
  const restore = stubTokenInfo('allowed@example.com');
  try {
    await withAllowlist('allowed@example.com,other@example.com', async () => {
      const info = await provider.verifyAccessToken('fake-token');
      assert.equal(info.extra.email, 'allowed@example.com');
    });
  } finally {
    restore();
  }
});

test('a non-allowlisted email is refused', async () => {
  const restore = stubTokenInfo('stranger@example.com');
  try {
    await withAllowlist('allowed@example.com', async () => {
      await assert.rejects(
        () => provider.verifyAccessToken('fake-token'),
        /not authorized/i,
        'an unlisted email must be refused before any tool dispatch'
      );
    });
  } finally {
    restore();
  }
});

test('allowlist matching ignores case', async () => {
  const restore = stubTokenInfo('Allowed@Example.com');
  try {
    await withAllowlist('allowed@example.com', async () => {
      const info = await provider.verifyAccessToken('fake-token');
      assert.equal(info.extra.email, 'Allowed@Example.com');
    });
  } finally {
    restore();
  }
});

test('an empty allowlist disables the gate entirely', async () => {
  const restore = stubTokenInfo('anyone@example.com');
  try {
    await withAllowlist(undefined, async () => {
      const info = await provider.verifyAccessToken('fake-token');
      assert.equal(info.extra.email, 'anyone@example.com');
    });
  } finally {
    restore();
  }
});

test('a verified gateway identity bypasses the allowlist', async () => {
  // A request that arrived through a real identity gateway was already gated
  // by that gateway's policy. Dormant behind an MCP portal, which forwards no
  // such header — but the branch must still work when a gateway is in path.
  const restore = stubTokenInfo('stranger@example.com');
  try {
    await withAllowlist('someone-else@example.com', async () => {
      const identity = { email: 'stranger@example.com', sub: 'gw-1', groups: ['Articles Admin'] };
      const info = await identityContext.run(identity, () =>
        provider.verifyAccessToken('fake-token')
      );
      assert.equal(info.extra.email, 'stranger@example.com');
    });
  } finally {
    restore();
  }
});

test('a token issued for another client is refused regardless of allowlist', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ aud: 'some-other-client-id', email: 'allowed@example.com' }),
  });
  try {
    await withAllowlist('allowed@example.com', async () => {
      await assert.rejects(() => provider.verifyAccessToken('fake-token'), /not issued/i);
    });
  } finally {
    globalThis.fetch = original;
  }
});
