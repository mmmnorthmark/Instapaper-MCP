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
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer, client } from './mcp-server.js';
async function main() {
    const server = createMcpServer();
    const transport = new StdioServerTransport();
    await server.connect(transport);
    // stdout is the JSON-RPC channel on this transport; diagnostics go to stderr.
    console.error('Instapaper MCP Server running on stdio');
    console.error('Authenticating with Instapaper...');
    try {
        await client.authenticate();
        console.error('Successfully authenticated with Instapaper');
    }
    catch (error) {
        console.error('Failed to authenticate:', error);
        process.exit(1);
    }
}
main().catch((error) => {
    console.error('Fatal error:', error);
    process.exit(1);
});
//# sourceMappingURL=index.js.map