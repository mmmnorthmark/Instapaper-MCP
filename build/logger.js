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
const LOG_LEVELS = {
    DEBUG: 0,
    INFO: 1,
    WARN: 2,
    ERROR: 3,
};
// Runtime override set by MCP clients via logging/setLevel. When unset, the
// LOG_LEVEL env var (or the INFO default) wins.
let runtimeOverride = null;
export function setLogLevel(level) {
    runtimeOverride = level;
}
/** Clear the runtime override so the env var governs again. Used by tests. */
export function clearLogLevelOverride() {
    runtimeOverride = null;
}
function getCurrentLevel() {
    if (runtimeOverride)
        return LOG_LEVELS[runtimeOverride];
    const level = (process.env.LOG_LEVEL || 'INFO').toUpperCase();
    return LOG_LEVELS[level] ?? LOG_LEVELS.INFO;
}
export function log(level, message, ...args) {
    if (LOG_LEVELS[level] < getCurrentLevel())
        return;
    console.error(`[${new Date().toISOString()}] [${level}]`, message, ...args);
}
export const debug = (msg, ...args) => log('DEBUG', msg, ...args);
export const info = (msg, ...args) => log('INFO', msg, ...args);
export const warn = (msg, ...args) => log('WARN', msg, ...args);
export const error = (msg, ...args) => log('ERROR', msg, ...args);
//# sourceMappingURL=logger.js.map