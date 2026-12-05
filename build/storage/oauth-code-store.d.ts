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
export interface AuthorizationCodeData {
    clientId: string;
    codeChallenge: string;
    redirectUri: string;
    state?: string;
    scopes?: string[];
    /**
     * Google's own authorization code, attached during /callback. It is a field
     * on an entry keyed by our internal UUID rather than the key itself:
     * Google's codes contain '/', which Firestore rejects in a document path.
     */
    googleCode?: string;
}
export declare function getAuthorizationCode(key: string): Promise<AuthorizationCodeData | undefined>;
export declare function setAuthorizationCode(key: string, data: AuthorizationCodeData): Promise<void>;
export declare function deleteAuthorizationCode(key: string): Promise<boolean>;
/** Drop the memoized handle so a test can switch backends mid-process. */
export declare function _resetStoreForTests(): void;
//# sourceMappingURL=oauth-code-store.d.ts.map