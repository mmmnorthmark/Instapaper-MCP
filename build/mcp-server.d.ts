/**
 * MCP surface: every tool, resource and prompt this server exposes.
 *
 * Split out of index.ts so the two transports can share one definition.
 * createMcpServer() returns a fresh Server with all handlers registered —
 * the HTTP entry point (src/http.ts) calls it once per request in stateless
 * mode, and the stdio entry point (src/index.ts) calls it once per process.
 *
 * Importing this module must never start a listener or connect a transport.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InstapaperClient } from './instapaper-client.js';
export declare const client: InstapaperClient;
/**
 * Build a fresh MCP server with the full tool/resource/prompt surface.
 *
 * Called per request on the HTTP transport (stateless mode), so it must stay
 * cheap and must not own any cross-request state. The Instapaper client above
 * is deliberately module-scoped: it is a single account's credentials and its
 * xAuth token cache, which is exactly the state we want shared.
 */
export declare function createMcpServer(): Server;
//# sourceMappingURL=mcp-server.d.ts.map