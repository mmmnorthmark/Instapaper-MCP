import type { Response } from "express";
import type { OAuthServerProvider, AuthorizationParams } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthTokens, OAuthTokenRevocationRequest } from "@modelcontextprotocol/sdk/shared/auth.js";
/**
 * Google OAuth Provider that proxies to Google while supporting MCP dynamic client registration
 */
declare class GoogleOAuthProvider implements OAuthServerProvider {
    clientsStore: OAuthRegisteredClientsStore;
    constructor();
    /**
     * Redirect to Google's authorization endpoint
     * We use our Google client credentials but preserve the MCP client's state
     */
    authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void>;
    /**
     * Return the code challenge for verification
     */
    challengeForAuthorizationCode(_client: OAuthClientInformationFull, authorizationCode: string): Promise<string>;
    /**
     * Exchange authorization code for tokens
     * This exchanges our code with Google's tokens
     */
    exchangeAuthorizationCode(_client: OAuthClientInformationFull, authorizationCode: string, _codeVerifier?: string, _redirectUri?: string, _resource?: URL): Promise<OAuthTokens>;
    /**
     * Exchange refresh token for new tokens
     */
    exchangeRefreshToken(_client: OAuthClientInformationFull, refreshToken: string, _scopes?: string[], _resource?: URL): Promise<OAuthTokens>;
    /**
     * Verify an access token
     */
    verifyAccessToken(token: string): Promise<AuthInfo>;
    /**
     * Revoke a token
     */
    revokeToken(_client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void>;
}
/**
 * Create a Google OAuth provider for MCP authentication
 */
export declare function createGoogleOAuthProvider(): GoogleOAuthProvider;
/**
 * Check if OAuth is configured (all required env vars present)
 */
export declare function isOAuthConfigured(): boolean;
/**
 * Handle the OAuth callback from Google.
 *
 * Security: the `state` query param is opaque from our perspective — Google
 * round-trips whatever we set in authorize(), but anyone can also forge a
 * /callback request with any state. We treat state as a *lookup key only*
 * into our server-side `authorizationCodes` map. The redirect URI and the
 * MCP client's original state are read from that map (server-trusted),
 * never from the state parameter itself. This prevents an open redirect via
 * a crafted state.
 *
 * Throws if `state` doesn't correspond to a stored authorization request —
 * the /callback route should return an HTTP 400 in that case.
 */
export declare function handleGoogleCallback(code: string, state: string): Promise<{
    redirectUrl: string;
    googleCode: string;
}>;
export {};
//# sourceMappingURL=googleOAuthProvider.d.ts.map