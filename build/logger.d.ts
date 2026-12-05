/**
 * Structured logging for the Instapaper MCP server.
 *
 * Set LOG_LEVEL to control verbosity: DEBUG | INFO | WARN | ERROR (default INFO).
 *
 * INVARIANT: every line goes to stderr, never stdout. This server also speaks
 * MCP over stdio (src/index.ts), where stdout carries the JSON-RPC framing —
 * a single stray console.log there corrupts the stream and the client drops
 * the connection. cellartracker-mcp's logger writes INFO/DEBUG to stdout
 * because it is HTTP-only; do not copy that half of it back here.
 */
export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
export declare function setLogLevel(level: LogLevel): void;
/** Clear the runtime override so the env var governs again. Used by tests. */
export declare function clearLogLevelOverride(): void;
export declare function log(level: LogLevel, message: string, ...args: unknown[]): void;
export declare const debug: (msg: string, ...args: unknown[]) => void;
export declare const info: (msg: string, ...args: unknown[]) => void;
export declare const warn: (msg: string, ...args: unknown[]) => void;
export declare const error: (msg: string, ...args: unknown[]) => void;
//# sourceMappingURL=logger.d.ts.map