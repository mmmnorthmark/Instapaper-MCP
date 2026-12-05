/**
 * Persistent store for dynamically registered OAuth clients.
 *
 * MCP clients (the Cloudflare portal, Inspector, claude.ai) register
 * themselves via /register and are then expected to keep working. On Cloud
 * Run with min-instances=0 an in-memory map loses every registration on the
 * next cold start, which shows up as the portal's stored admin credential
 * silently dying. Registrations never expire, so there is no TTL.
 */
import { createKeyv } from './keyv-backend.js';
import { debug, error } from '../logger.js';
const NAMESPACE = 'articles-oauth-clients';
let store = null;
async function getStore() {
    if (!store) {
        store = await createKeyv('OAuth client store', NAMESPACE, 'OAUTH_CLIENTS_COLLECTION', 'articles-oauth-clients');
        store.on('error', (err) => error(`OAuth client store error: ${err.message}`));
    }
    return store;
}
export async function getOAuthClient(clientId) {
    const keyv = await getStore();
    const client = await keyv.get(clientId);
    if (client)
        debug(`Retrieved registered OAuth client: ${clientId}`);
    return client;
}
export async function setOAuthClient(clientId, client) {
    const keyv = await getStore();
    await keyv.set(clientId, client);
    debug(`Stored OAuth client: ${clientId}`);
}
export async function deleteOAuthClient(clientId) {
    const keyv = await getStore();
    const deleted = await keyv.delete(clientId);
    debug(`Deleted OAuth client ${clientId}: ${deleted}`);
    return deleted;
}
/** Drop the memoized handle so a test can switch backends mid-process. */
export function _resetStoreForTests() {
    store = null;
}
//# sourceMappingURL=oauth-client-store.js.map