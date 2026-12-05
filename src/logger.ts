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

const LOG_LEVELS: Record<LogLevel, number> = {
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3,
};

// Runtime override set by MCP clients via logging/setLevel. When unset, the
// LOG_LEVEL env var (or the INFO default) wins.
let runtimeOverride: LogLevel | null = null;

export function setLogLevel(level: LogLevel): void {
  runtimeOverride = level;
}

/** Clear the runtime override so the env var governs again. Used by tests. */
export function clearLogLevelOverride(): void {
  runtimeOverride = null;
}

function getCurrentLevel(): number {
  if (runtimeOverride) return LOG_LEVELS[runtimeOverride];
  const level = (process.env.LOG_LEVEL || 'INFO').toUpperCase() as LogLevel;
  return LOG_LEVELS[level] ?? LOG_LEVELS.INFO;
}

export function log(level: LogLevel, message: string, ...args: unknown[]): void {
  if (LOG_LEVELS[level] < getCurrentLevel()) return;
  console.error(`[${new Date().toISOString()}] [${level}]`, message, ...args);
}

export const debug = (msg: string, ...args: unknown[]): void => log('DEBUG', msg, ...args);
export const info = (msg: string, ...args: unknown[]): void => log('INFO', msg, ...args);
export const warn = (msg: string, ...args: unknown[]): void => log('WARN', msg, ...args);
export const error = (msg: string, ...args: unknown[]): void => log('ERROR', msg, ...args);
