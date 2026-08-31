#!/usr/bin/env node
/**
 * stdio entry point — the original local-install transport.
 *
 * This is what `instapaper-mcp` on the PATH and a Claude Desktop / Claude Code
 * `command` entry run. It is unchanged in behavior by the mcp-on-gcp pattern:
 * one process, one server, credentials from .env, no OAuth and no RBAC (with
 * no IDENTITY_ROLE_* lists set, requireRole is a no-op).
 *
 * The Cloud Run entry point is src/http.ts. Both share the tool surface in
 * src/mcp-server.ts.
 */
export {};
//# sourceMappingURL=index.d.ts.map