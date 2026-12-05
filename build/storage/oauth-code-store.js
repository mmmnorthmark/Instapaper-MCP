/**
 * Persistent store for in-flight OAuth authorization codes.
 *
 * /authorize, /callback and /token are three separate requests and Cloud Run
 * is free to route them to three different instances. An in-memory map
 * therefore produces intermittent "Invalid OAuth callback" 400s and /token
 * invalid_grant failures after a perfectly good sign-in.
 *
 * Entries are short-lived: Google authorization codes expire in ~10 minutes,
 * so a 15-minute TTL leaves margin without keeping spent codes around.
 */
import { createKeyv } from './keyv-backend.js';
import { debug, error } from '../logger.js';
const NAMESPACE = 'articles-oauth-codes';
const TTL_MS = 15 * 60 * 1000;
let store = null;
async function getStore() {
    if (!store) {
        store = await createKeyv('OAuth auth-code store', NAMESPACE, 'OAUTH_CODES_COLLECTION', 'articles-oauth-codes', TTL_MS);
        store.on('error', (err) => error(`OAuth auth-code store error: ${err.message}`));
    }
    return store;
}
export async function getAuthorizationCode(key) {
    const keyv = await getStore();
    return keyv.get(key);
}
export async function setAuthorizationCode(key, data) {
    const keyv = await getStore();
    await keyv.set(key, data, TTL_MS);
    debug(`Stored authorization code entry: ${key}`);
}
export async function deleteAuthorizationCode(key) {
    const keyv = await getStore();
    return keyv.delete(key);
}
/** Drop the memoized handle so a test can switch backends mid-process. */
export function _resetStoreForTests() {
    store = null;
}
//# sourceMappingURL=oauth-code-store.js.map