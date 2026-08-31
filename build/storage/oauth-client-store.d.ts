/**
 * Persistent store for dynamically registered OAuth clients.
 *
 * MCP clients (the Cloudflare portal, Inspector, claude.ai) register
 * themselves via /register and are then expected to keep working. On Cloud
 * Run with min-instances=0 an in-memory map loses every registration on the
 * next cold start, which shows up as the portal's stored admin credential
 * silently dying. Registrations never expire, so there is no TTL.
 */
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
export declare function getOAuthClient(clientId: string): Promise<OAuthClientInformationFull | undefined>;
export declare function setOAuthClient(clientId: string, client: OAuthClientInformationFull): Promise<void>;
export declare function deleteOAuthClient(clientId: string): Promise<boolean>;
/** Drop the memoized handle so a test can switch backends mid-process. */
export declare function _resetStoreForTests(): void;
//# sourceMappingURL=oauth-client-store.d.ts.map