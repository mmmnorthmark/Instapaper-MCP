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
declare const app: import("express-serve-static-core").Express;
export { app };
//# sourceMappingURL=http.d.ts.map