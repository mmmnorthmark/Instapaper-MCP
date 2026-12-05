/**
 * Shared Keyv backend selection for the OAuth stores.
 *
 * Backends:
 *   memory     — default; fine locally, WRONG on Cloud Run (see below)
 *   sqlite     — local file persistence; @keyv/sqlite is a devDependency, so
 *                this backend is available in development and tests only
 *   firestore  — the Cloud Run backend
 *
 * On Cloud Run with min-instances=0 an in-memory store loses every registered
 * OAuth client on each cold start, which silently kills the MCP portal's
 * stored admin credential. Firestore persistence is mandatory there, not an
 * optimization. (mcp-on-gcp/ARCHITECTURE.md §3; the tableau outage 2026-07-24.)
 *
 * Both optional backends are imported dynamically so selecting one backend
 * never requires the other's package to be installed.
 *
 * Environment:
 *   STORAGE_BACKEND          "memory" | "sqlite" | "firestore" (default memory)
 *   STORAGE_SQLITE_PATH      sqlite file path (default ./data/oauth.sqlite)
 *   FIRESTORE_PROJECT_ID     GCP project; required for the firestore backend
 */
import Keyv from 'keyv';
export type StorageBackend = 'memory' | 'sqlite' | 'firestore';
export declare function getBackendType(): StorageBackend;
/**
 * Build a Keyv instance on the configured backend.
 *
 * `collectionEnvVar` names the env var holding the Firestore collection for
 * this store; `defaultCollection` is used when it is unset. A misconfigured
 * firestore backend falls back to memory with a loud error rather than
 * throwing, so a bad env var degrades the service instead of failing every
 * request at startup.
 */
export declare function createKeyv<T>(label: string, namespace: string, collectionEnvVar: string, defaultCollection: string, ttlMs?: number): Promise<Keyv<T>>;
//# sourceMappingURL=keyv-backend.d.ts.map