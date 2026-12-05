#!/usr/bin/env node
/**
 * HTTP entry point — the Cloud Run transport.
 *
 * Streamable HTTP in stateless mode, fronted by this server's own OAuth 2.1
 * authorization server brokering Google tokens. The stdio entry point is
 * src/index.ts; both share the tool surface in src/mcp-server.ts.
 *
 * Request path in production (mcp-on-gcp/ARCHITECTURE.md §0):
 *
 *   MCP client → Cloudflare MCP portal → this origin
 *
 * The portal does NOT forward a Cloudflare Access JWT upstream, so every real
 * caller arrives on the Google-bearer path with groups: []. Two consequences
 * shape the wiring below:
 *
 *   1. ALLOWED_GOOGLE_EMAILS is the gate every user passes, not an admin
 *      trapdoor. It must equal the union of the three IDENTITY_ROLE_*_EMAILS
 *      tiers, or a listed user gets a 403 before RBAC ever runs.
 *   2. identityContext must be populated for OAuth callers, not only gateway
 *      callers, or requireRole sees null for everyone.
 */
import express from 'express';
import cors from 'cors';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { createMcpServer } from './mcp-server.js';
import { createGoogleOAuthProvider, isOAuthConfigured, handleGoogleCallback, } from './auth/googleOAuthProvider.js';
import { identityContext, verifyIdentityJwt, getIdentityHeaderName, } from './auth/identityJwtVerifier.js';
import { info, error } from './logger.js';
const REPO_URL = 'https://github.com/mmmnorthmark/Instapaper-MCP';
const SERVER_NAME = 'instapaper-mcp-server';
const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const VERSION = packageJson.version;
// Cloud Run sets K_SERVICE. In-memory OAuth stores are wrong there: at
// min-instances=0 a cold start drops every registered client, which silently
// kills the MCP portal's stored admin credential. Default to Firestore rather
// than making every deployment remember to set it. An explicit
// STORAGE_BACKEND still wins.
const onCloudRun = Boolean(process.env.K_SERVICE);
if (onCloudRun && !process.env.STORAGE_BACKEND) {
    process.env.STORAGE_BACKEND = 'firestore';
    info('K_SERVICE detected — defaulting STORAGE_BACKEND to firestore');
}
const app = express();
// Cloud Run terminates TLS at exactly one Google front end before reaching
// the container, setting X-Forwarded-For. Without this, express-rate-limit
// (used internally by the MCP SDK's OAuth handlers) refuses the header and
// falls back to the socket IP — always Google's edge — collapsing every
// caller into one rate-limit bucket.
app.set('trust proxy', 1);
app.use(cors());
app.use(express.json());
// A Cloudflare Worker in front of this origin would rewrite headers so that
// Authorization carries a GCP-signed ID token (satisfying Cloud Run IAM) and
// X-Forwarded-Authorization carries the user's OAuth token. By the time we
// run, Cloud Run has already validated the ID token, so promote the user
// token back where the SDK's bearer middleware looks for it.
//
// No Worker is deployed today, and with none in front X-Forwarded-
// Authorization is absent and this is a no-op. Safe either way.
app.use((req, _res, next) => {
    const fwd = req.headers['x-forwarded-authorization'];
    if (fwd) {
        req.headers.authorization = Array.isArray(fwd) ? fwd[0] : fwd;
    }
    next();
});
// Identity-gateway passthrough. A genuine gateway (Cloudflare Access on the
// origin, IAP, an ALB) injects a signed JWT naming the end user; verify it
// and stash the identity for downstream auth.
//
// DORMANT behind an MCP portal — the portal forwards no such header, so this
// never fires today. It costs nothing unset and is what the "authenticate
// once at the portal" model needs the day Cloudflare forwards identity.
const identityHeaderName = getIdentityHeaderName();
app.use(async (req, _res, next) => {
    const jwt = req.headers[identityHeaderName];
    if (jwt && typeof jwt === 'string') {
        const identity = await verifyIdentityJwt(jwt);
        if (identity) {
            identityContext.run(identity, () => next());
            return;
        }
    }
    next();
});
const oauthEnabled = isOAuthConfigured();
let bearerAuthMiddleware = null;
if (oauthEnabled) {
    info('OAuth enabled — configuring Google authentication');
    const googleOAuthProvider = createGoogleOAuthProvider();
    const serverUrl = new URL(process.env.MCP_SERVER_URL || 'http://localhost:8787');
    // Protected Resource Metadata (RFC 9728): tells a client that gets a 401
    // where to find the authorization server.
    app.get('/.well-known/oauth-protected-resource', (_req, res) => {
        res.json({
            resource: serverUrl.toString(),
            authorization_servers: [serverUrl.toString()],
            scopes_supported: ['openid', 'email', 'profile'],
            resource_documentation: REPO_URL,
        });
    });
    // OAuth routes at the app root; must be installed before other routes.
    app.use(mcpAuthRouter({
        provider: googleOAuthProvider,
        issuerUrl: serverUrl,
        baseUrl: serverUrl,
        serviceDocumentationUrl: new URL(REPO_URL),
        scopesSupported: ['openid', 'email', 'profile'],
        resourceName: 'Instapaper MCP Server',
        resourceServerUrl: new URL('/mcp', serverUrl),
    }));
    const resourceMetadataUrl = new URL('/.well-known/oauth-protected-resource', serverUrl).toString();
    bearerAuthMiddleware = requireBearerAuth({
        verifier: googleOAuthProvider,
        requiredScopes: ['openid', 'email'],
        resourceMetadataUrl,
    });
    app.get('/callback', async (req, res) => {
        const { code, state, error: oauthError } = req.query;
        if (oauthError) {
            error('OAuth error from Google:', oauthError);
            res.status(400).send('OAuth error');
            return;
        }
        if (typeof code !== 'string' || typeof state !== 'string') {
            res.status(400).send('Missing code or state parameter');
            return;
        }
        try {
            const { redirectUrl } = await handleGoogleCallback(code, state);
            info('OAuth callback successful, redirecting to MCP client');
            res.redirect(redirectUrl);
        }
        catch (err) {
            // Invalid or expired state is a 400, not a 500, and the message is
            // never echoed back: it would leak server-side state details.
            error('Error handling OAuth callback:', err);
            res.status(400).send('Invalid OAuth callback');
        }
    });
}
else {
    info('OAuth disabled — set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and MCP_SERVER_URL to enable');
}
// 307 preserves the method, so a POST to / still reaches /mcp intact.
app.use((req, res, next) => {
    if (req.path === '/') {
        return res.redirect(307, '/mcp');
    }
    next();
});
/**
 * Stateless MCP POST handler: a fresh transport + server per request, so a
 * Cloud Run cold start is invisible to clients — there is no session state to
 * lose.
 */
const mcpPostHandler = async (req, res) => {
    const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
    });
    res.on('close', () => {
        transport.close();
    });
    const server = createMcpServer();
    await server.connect(transport);
    const dispatch = () => transport.handleRequest(req, res, req.body);
    // Plumb the OAuth-verified email into identityContext so the email tiers
    // (IDENTITY_ROLE_*_EMAILS) resolve for Google-bearer callers. The gateway
    // middleware above wins when it populated the context; it never does behind
    // a portal. Without this, identityContext is null on the bearer path and
    // requireRole would 403 every caller as soon as any tier is configured.
    // Google tokens carry no group claims, hence groups: [].
    const auth = req.auth;
    const email = typeof auth?.extra?.email === 'string' ? auth.extra.email : undefined;
    if (!identityContext.getStore() && email) {
        const sub = typeof auth?.extra?.sub === 'string' ? auth.extra.sub : email;
        await identityContext.run({ email, sub, groups: [] }, dispatch);
        return;
    }
    await dispatch();
};
// GET (SSE stream) and DELETE (session terminate) carry no meaning in
// stateless mode. 405 tells a misbehaving client what happened; 404 would not.
const mcpMethodNotAllowed = (_req, res) => {
    res.status(405).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed in stateless mode' },
        id: null,
    });
};
if (bearerAuthMiddleware) {
    app.post('/mcp', bearerAuthMiddleware, mcpPostHandler);
    app.get('/mcp', bearerAuthMiddleware, mcpMethodNotAllowed);
    app.delete('/mcp', bearerAuthMiddleware, mcpMethodNotAllowed);
}
else {
    app.post('/mcp', mcpPostHandler);
    app.get('/mcp', mcpMethodNotAllowed);
    app.delete('/mcp', mcpMethodNotAllowed);
}
app.get('/health', (_req, res) => {
    res.json({
        status: 'ok',
        server: SERVER_NAME,
        version: VERSION,
        mode: 'stateless',
        oauth: oauthEnabled,
    });
});
export { app };
// Only bind a port when this module is the process entry point. Importing it
// from a test must not start a listener, or the test runner hangs.
const isEntrypoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
    const port = Number(process.env.PORT || 8787);
    // SERVER_HOST must be 0.0.0.0 on Cloud Run. Binding loopback starts
    // cleanly, fails every health check, and never serves traffic.
    const host = process.env.SERVER_HOST || '0.0.0.0';
    app.listen(port, host, () => {
        info(`Instapaper MCP Server (Streamable HTTP, stateless) listening on ${host}:${port}`);
        info('  - MCP endpoint: POST /mcp');
        info('  - Health check: GET /health');
        if (oauthEnabled) {
            info('  - OAuth metadata: GET /.well-known/oauth-authorization-server');
            info('  - OAuth authorize: GET /authorize');
            info('  - OAuth token: POST /token');
        }
    });
}
//# sourceMappingURL=http.js.map