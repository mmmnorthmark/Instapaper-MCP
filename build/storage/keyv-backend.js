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
import { debug, info, error } from '../logger.js';
export function getBackendType() {
    const backend = process.env.STORAGE_BACKEND?.toLowerCase();
    if (backend === 'sqlite' || backend === 'firestore')
        return backend;
    return 'memory';
}
/**
 * Build a Keyv instance on the configured backend.
 *
 * `collectionEnvVar` names the env var holding the Firestore collection for
 * this store; `defaultCollection` is used when it is unset. A misconfigured
 * firestore backend falls back to memory with a loud error rather than
 * throwing, so a bad env var degrades the service instead of failing every
 * request at startup.
 */
export async function createKeyv(label, namespace, collectionEnvVar, defaultCollection, ttlMs) {
    const backend = getBackendType();
    info(`Initializing ${label} with backend: ${backend}`);
    switch (backend) {
        case 'sqlite': {
            const sqlitePath = process.env.STORAGE_SQLITE_PATH || './data/oauth.sqlite';
            debug(`${label}: sqlite at ${sqlitePath}`);
            const KeyvSqlite = (await import('@keyv/sqlite')).default;
            return new Keyv({
                store: new KeyvSqlite(`sqlite://${sqlitePath}`),
                namespace,
                ttl: ttlMs,
            });
        }
        case 'firestore': {
            const projectId = process.env.FIRESTORE_PROJECT_ID;
            const collection = process.env[collectionEnvVar] || defaultCollection;
            if (!projectId) {
                error(`${label}: FIRESTORE_PROJECT_ID is required for the firestore backend. Falling back to memory — OAuth state will NOT survive a cold start.`);
                return new Keyv({ namespace, ttl: ttlMs });
            }
            debug(`${label}: firestore project=${projectId} collection=${collection}`);
            const KeyvFirestore = (await import('keyv-firestore')).default;
            return new Keyv({
                store: new KeyvFirestore({ projectId, collection }),
                namespace,
                ttl: ttlMs,
            });
        }
        case 'memory':
        default:
            debug(`${label}: in-memory (does not persist across restarts)`);
            return new Keyv({ namespace, ttl: ttlMs });
    }
}
//# sourceMappingURL=keyv-backend.js.map