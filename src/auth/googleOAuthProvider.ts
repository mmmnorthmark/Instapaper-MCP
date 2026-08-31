import type { Response } from "express";
import type {
  OAuthServerProvider,
  AuthorizationParams,
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokens,
  OAuthTokenRevocationRequest,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { randomUUID, randomBytes } from "crypto";
import {
  InvalidTokenError,
  InsufficientScopeError,
  InvalidGrantError,
  ServerError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { getOAuthClient, setOAuthClient } from "../storage/oauth-client-store.js";
import {
  getAuthorizationCode,
  setAuthorizationCode,
  deleteAuthorizationCode,
} from "../storage/oauth-code-store.js";
import { identityContext } from "./identityJwtVerifier.js";
import { debug, info, error as logError, warn } from "../logger.js";

// Cache for Client ID Metadata Documents (CIMD) - URL-based client_id
// Key is the client_id URL, value is the fetched metadata with expiry
const cimdCache = new Map<string, { client: OAuthClientInformationFull; expiresAt: number }>();
const CIMD_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Enforce the email allowlist set by ALLOWED_GOOGLE_EMAILS.
 *
 * This is THE gate every user passes, not an admin trapdoor. It runs inside
 * verifyAccessToken, which is before any role check, so an unlisted email
 * gets a 403 here and RBAC never executes. It follows that
 * ALLOWED_GOOGLE_EMAILS must equal the union of the three
 * IDENTITY_ROLE_*_EMAILS tiers: the allowlist decides who may connect, RBAC
 * decides what they may call. (mcp-on-gcp/ARCHITECTURE.md §0.)
 *
 * Read at call time so a redeploy with a new roster takes effect for both new
 * logins and existing tokens on their next request. An empty or unset
 * allowlist disables the gate entirely — never ship that to a public origin.
 *
 * Bypass: a request carrying a verified identity-gateway JWT was already
 * gated by that gateway's policy, so the env allowlist is skipped. Behind a
 * Cloudflare MCP portal this branch never fires — the portal does not forward
 * the Access JWT upstream, so every real caller arrives on the Google-bearer
 * path and meets the allowlist.
 */
function assertEmailAllowed(email: string | undefined): void {
  const gatewayIdentity = identityContext.getStore();
  if (gatewayIdentity) {
    if (email && email.toLowerCase() !== gatewayIdentity.email.toLowerCase()) {
      warn(
        `[OAuth] Gateway identity ${gatewayIdentity.email} != Google identity ${email}; trusting gateway identity`
      );
    }
    return;
  }

  const raw = process.env.ALLOWED_GOOGLE_EMAILS;
  if (!raw) return;

  const allowed = raw
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 0);
  if (allowed.length === 0) return;

  if (!email || !allowed.includes(email.toLowerCase())) {
    warn(`[OAuth] Denied: email ${email ?? "<none>"} not in ALLOWED_GOOGLE_EMAILS allowlist`);
    // Authenticated but not authorized → 403 via InsufficientScopeError.
    // (The MCP SDK's bearer-auth middleware maps this class to status 403.
    // No perfect-semantic class exists for "valid token but allowlist-denied";
    // this gets the right HTTP status, and the message clarifies the reason.)
    throw new InsufficientScopeError("User not authorized for this MCP server");
  }
}

/**
 * Check if a client_id is a URL (CIMD format)
 */
function isUrlClientId(clientId: string): boolean {
  try {
    const url = new URL(clientId);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Fetch and validate Client ID Metadata Document from URL
 * Per MCP spec: https://spec.modelcontextprotocol.io/specification/draft/basic/authorization
 */
async function fetchClientMetadata(clientIdUrl: string): Promise<OAuthClientInformationFull> {
  // Check cache first
  const cached = cimdCache.get(clientIdUrl);
  if (cached && cached.expiresAt > Date.now()) {
    debug(`Using cached CIMD for ${clientIdUrl}`);
    return cached.client;
  }

  debug(`Fetching CIMD from ${clientIdUrl}`);
  const response = await fetch(clientIdUrl, {
    headers: {
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch client metadata from ${clientIdUrl}: ${response.status}`);
  }

  const metadata = (await response.json()) as {
    client_id: string;
    client_name?: string;
    client_uri?: string;
    redirect_uris: string[];
    grant_types?: string[];
    response_types?: string[];
    token_endpoint_auth_method?: string;
    scope?: string;
  };

  // Validate that the client_id in the document matches the URL
  if (metadata.client_id !== clientIdUrl) {
    throw new Error(
      `Client ID mismatch: document says ${metadata.client_id}, but was fetched from ${clientIdUrl}`
    );
  }

  // Validate required fields
  if (!metadata.redirect_uris || metadata.redirect_uris.length === 0) {
    throw new Error("Client metadata must include redirect_uris");
  }

  // Build OAuthClientInformationFull from the metadata
  const client: OAuthClientInformationFull = {
    client_id: metadata.client_id,
    client_name: metadata.client_name,
    client_uri: metadata.client_uri,
    redirect_uris: metadata.redirect_uris,
    grant_types: metadata.grant_types || ["authorization_code", "refresh_token"],
    response_types: metadata.response_types || ["code"],
    token_endpoint_auth_method: metadata.token_endpoint_auth_method || "none",
    scope: metadata.scope,
    client_id_issued_at: Math.floor(Date.now() / 1000),
  };

  // Cache the result
  cimdCache.set(clientIdUrl, {
    client,
    expiresAt: Date.now() + CIMD_CACHE_TTL_MS,
  });

  debug(`Cached CIMD for ${clientIdUrl}, redirect_uris: ${metadata.redirect_uris.join(", ")}`);
  return client;
}

// Authorization codes + their associated data live in persistent storage
// (oauth-code-store) so /authorize, /callback, and /token all see the same
// entries even when Cloud Run cold-starts a new instance mid-flow.
//
// `redirectUri` and `state` are stored from the original authorize() request
// and considered server-trusted. The Google /callback handler uses these
// stored values, NOT the values decoded from the (attacker-influenceable)
// `state` query parameter — preventing open redirects via crafted state.

/**
 * Map Google's scope URLs to standard OAuth scope names
 */
function normalizeGoogleScopes(scopeString: string | undefined): string[] {
  if (!scopeString) return [];

  const googleScopes = scopeString.split(" ");
  const normalizedScopes: string[] = [];

  for (const scope of googleScopes) {
    // Map Google's URL-based scopes to standard names
    if (scope.includes("userinfo.email") || scope === "email") {
      normalizedScopes.push("email");
    }
    if (scope.includes("userinfo.profile") || scope === "profile") {
      normalizedScopes.push("profile");
    }
    if (scope.includes("openid") || scope === "openid") {
      normalizedScopes.push("openid");
    }
    // Also keep the original scope in case it's already normalized
    if (!scope.startsWith("https://")) {
      normalizedScopes.push(scope);
    }
  }

  // Deduplicate
  return [...new Set(normalizedScopes)];
}

/**
 * Verify a Google access token using Google's tokeninfo endpoint
 */
async function verifyGoogleAccessToken(token: string): Promise<AuthInfo> {
  const response = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`
  );

  if (!response.ok) {
    // Use InvalidTokenError so the SDK's bearer-auth middleware returns 401
    // (the correct OAuth response for token validation failure). Plain Error
    // gets caught as "unexpected" and returned as 500.
    throw new InvalidTokenError("Invalid or expired access token");
  }

  const tokenInfo = (await response.json()) as {
    aud: string;
    email?: string;
    email_verified?: string;
    expires_in?: string;
    scope?: string;
    sub?: string;
  };

  // Verify the token was issued for our Google client ID
  const expectedClientId = process.env.GOOGLE_CLIENT_ID;
  if (tokenInfo.aud !== expectedClientId) {
    throw new InvalidTokenError("Token was not issued for this application");
  }

  // Calculate expiration time
  const expiresIn = tokenInfo.expires_in ? parseInt(tokenInfo.expires_in, 10) : 3600;
  const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;

  // Enforce email allowlist before issuing AuthInfo — runs on every request,
  // so a deployment that tightens the list locks out existing sessions.
  assertEmailAllowed(tokenInfo.email);

  // Normalize Google's scopes to standard OAuth scope names
  const normalizedScopes = normalizeGoogleScopes(tokenInfo.scope);
  debug(`Token verified for ${tokenInfo.email}, scopes: ${normalizedScopes.join(", ")}`);

  return {
    token,
    clientId: tokenInfo.aud,
    scopes: normalizedScopes,
    expiresAt,
    extra: {
      email: tokenInfo.email,
      emailVerified: tokenInfo.email_verified === "true",
      sub: tokenInfo.sub,
    },
  };
}

/**
 * Persistent clients store with dynamic registration and CIMD support.
 * Dynamically registered clients are persisted via the oauth-client-store
 * (Keyv-backed, shares STORAGE_BACKEND config with session store).
 * CIMD (URL-based client_id) metadata is cached in-memory since it can
 * always be re-fetched from the client's published URL.
 */
class GoogleProxyClientsStore implements OAuthRegisteredClientsStore {
  async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    debug(`[OAuth] getClient called with client_id: ${clientId}`);

    // First check persistent store for dynamically registered clients
    const registered = await getOAuthClient(clientId);
    if (registered) {
      debug(`[OAuth] Found registered client: ${clientId}`);
      return registered;
    }

    // If client_id is a URL, try to fetch Client ID Metadata Document (CIMD)
    if (isUrlClientId(clientId)) {
      debug(`[OAuth] client_id is URL, fetching CIMD from: ${clientId}`);
      try {
        return await fetchClientMetadata(clientId);
      } catch (err) {
        logError(`[OAuth] Failed to fetch CIMD for ${clientId}:`, err);
        return undefined;
      }
    }

    debug(`[OAuth] Client not found and not a URL: ${clientId}`);
    return undefined;
  }

  async registerClient(
    clientMetadata: Omit<OAuthClientInformationFull, "client_id" | "client_id_issued_at">
  ): Promise<OAuthClientInformationFull> {
    const clientId = `mcp-${randomUUID()}`;
    const now = Math.floor(Date.now() / 1000);

    // Generate a client secret for confidential clients
    const needsSecret = clientMetadata.token_endpoint_auth_method !== "none";
    const clientSecret = needsSecret ? randomBytes(32).toString("hex") : undefined;

    const fullClient: OAuthClientInformationFull = {
      ...clientMetadata,
      client_id: clientId,
      client_id_issued_at: now,
      ...(clientSecret && {
        client_secret: clientSecret,
        client_secret_expires_at: 0, // Never expires
      }),
    };

    await setOAuthClient(clientId, fullClient);
    info(`[OAuth] Registered new MCP client: ${clientId}`);
    return fullClient;
  }
}

/**
 * Google OAuth Provider that proxies to Google while supporting MCP dynamic client registration
 */
class GoogleOAuthProvider implements OAuthServerProvider {
  clientsStore: OAuthRegisteredClientsStore;

  constructor() {
    this.clientsStore = new GoogleProxyClientsStore();
  }

  /**
   * Redirect to Google's authorization endpoint
   * We use our Google client credentials but preserve the MCP client's state
   */
  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response
  ): Promise<void> {
    const googleClientId = process.env.GOOGLE_CLIENT_ID;
    const serverUrl = process.env.MCP_SERVER_URL || "http://localhost:8787";

    if (!googleClientId) {
      throw new ServerError("GOOGLE_CLIENT_ID not configured");
    }

    // Generate our own authorization code that we'll exchange later
    const ourCode = randomUUID();

    // Store the code with the original request data — these are the
    // server-trusted values we'll use in handleGoogleCallback. We never
    // trust attributes carried in the `state` query param (Google round-trips
    // it verbatim, so anyone can craft a /callback request with any state).
    await setAuthorizationCode(ourCode, {
      clientId: client.client_id,
      codeChallenge: params.codeChallenge,
      redirectUri: params.redirectUri,
      state: params.state,
      scopes: params.scopes,
    });

    // Build Google authorization URL
    const googleAuthUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    googleAuthUrl.searchParams.set("client_id", googleClientId);
    googleAuthUrl.searchParams.set("response_type", "code");
    googleAuthUrl.searchParams.set("redirect_uri", `${serverUrl}/callback`);
    googleAuthUrl.searchParams.set("scope", "openid email profile");
    googleAuthUrl.searchParams.set("access_type", "offline");
    googleAuthUrl.searchParams.set("prompt", "consent");

    // Carry only the opaque `ourCode` lookup key in state. Everything we
    // need at /callback is stored server-side in `authorizationCodes`.
    googleAuthUrl.searchParams.set("state", ourCode);

    debug(`Redirecting to Google OAuth for client ${client.client_id}`);
    res.redirect(googleAuthUrl.toString());
  }

  /**
   * Return the code challenge for verification
   */
  async challengeForAuthorizationCode(
    _client: OAuthClientInformationFull,
    authorizationCode: string
  ): Promise<string> {
    const codeData = await getAuthorizationCode(authorizationCode);
    if (!codeData) {
      // Maps to OAuth 400 invalid_grant per RFC 6749 §5.2. Plain Error would
      // fall through to the SDK's generic 500 server_error, which OAuth
      // clients can't parse meaningfully.
      throw new InvalidGrantError("Authorization code not found");
    }
    return codeData.codeChallenge;
  }

  /**
   * Exchange authorization code for tokens
   * This exchanges our code with Google's tokens
   */
  async exchangeAuthorizationCode(
    _client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    _redirectUri?: string,
    _resource?: URL
  ): Promise<OAuthTokens> {
    const codeData = await getAuthorizationCode(authorizationCode);
    if (!codeData) {
      throw new InvalidGrantError("Authorization code not found or expired");
    }
    if (!codeData.googleCode) {
      // Code exists but /callback never recorded Google's code on it. Shouldn't
      // happen in a complete flow; treat as invalid grant.
      throw new InvalidGrantError("Authorization code is missing upstream exchange data");
    }

    const googleClientId = process.env.GOOGLE_CLIENT_ID;
    const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET;
    const serverUrl = process.env.MCP_SERVER_URL || "http://localhost:8787";

    if (!googleClientId || !googleClientSecret) {
      throw new ServerError("Google OAuth credentials not configured");
    }

    const params = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: googleClientId,
      client_secret: googleClientSecret,
      code: codeData.googleCode,
      redirect_uri: `${serverUrl}/callback`,
    });

    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });

    if (!response.ok) {
      const errBody = await response.text();
      logError("Google token exchange failed:", errBody);
      // Google rejects most often because the code is invalid/expired/already
      // used → invalid_grant (400). 5xx from Google means our server can't
      // complete → server_error (500).
      if (response.status >= 500) {
        throw new ServerError("Upstream token exchange unavailable");
      }
      throw new InvalidGrantError("Authorization code rejected by Google");
    }

    const tokens = (await response.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
      token_type: string;
      scope?: string;
    };

    // Clean up the authorization code
    await deleteAuthorizationCode(authorizationCode);

    return {
      access_token: tokens.access_token,
      token_type: tokens.token_type,
      expires_in: tokens.expires_in,
      refresh_token: tokens.refresh_token,
      scope: tokens.scope,
    };
  }

  /**
   * Exchange refresh token for new tokens
   */
  async exchangeRefreshToken(
    _client: OAuthClientInformationFull,
    refreshToken: string,
    _scopes?: string[],
    _resource?: URL
  ): Promise<OAuthTokens> {
    const googleClientId = process.env.GOOGLE_CLIENT_ID;
    const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET;

    if (!googleClientId || !googleClientSecret) {
      throw new ServerError("Google OAuth credentials not configured");
    }

    const params = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: googleClientId,
      client_secret: googleClientSecret,
      refresh_token: refreshToken,
    });

    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });

    if (!response.ok) {
      const errBody = await response.text();
      logError("Google token refresh failed:", errBody);
      if (response.status >= 500) {
        throw new ServerError("Upstream token refresh unavailable");
      }
      throw new InvalidGrantError("Refresh token invalid or revoked");
    }

    const tokens = (await response.json()) as {
      access_token: string;
      expires_in: number;
      token_type: string;
      scope?: string;
    };

    return {
      access_token: tokens.access_token,
      token_type: tokens.token_type,
      expires_in: tokens.expires_in,
      scope: tokens.scope,
    };
  }

  /**
   * Verify an access token
   */
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    return verifyGoogleAccessToken(token);
  }

  /**
   * Revoke a token
   */
  async revokeToken(
    _client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest
  ): Promise<void> {
    const params = new URLSearchParams({
      token: request.token,
    });

    const response = await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });

    if (!response.ok) {
      logError("Token revocation failed:", response.status);
    }
  }
}

/**
 * Create a Google OAuth provider for MCP authentication
 */
export function createGoogleOAuthProvider(): GoogleOAuthProvider {
  return new GoogleOAuthProvider();
}

/**
 * Check if OAuth is configured (all required env vars present)
 */
export function isOAuthConfigured(): boolean {
  return !!(
    process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_SECRET &&
    process.env.MCP_SERVER_URL
  );
}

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
export async function handleGoogleCallback(
  code: string,
  state: string
): Promise<{ redirectUrl: string; googleCode: string }> {
  const ourCode = state;
  const codeData = await getAuthorizationCode(ourCode);
  if (!codeData) {
    throw new Error("Invalid or expired authorization state");
  }

  // Attach Google's authorization code to the existing entry. We do NOT
  // re-key the entry by Google's code — Google codes contain '/' which
  // Firestore parses as a path separator and rejects. Keeping the entry
  // keyed by our opaque UUID is also cleaner: the code we hand back to the
  // MCP client is our own, not a leak of Google's internal authorization
  // code structure.
  await setAuthorizationCode(ourCode, { ...codeData, googleCode: code });

  // Build the redirect URL back to the MCP client using the redirect URI
  // we stored when authorize() was first called. This is the same URI the
  // SDK already validated against the registered client, so we know it's
  // trusted.
  const redirectUrl = new URL(codeData.redirectUri);
  redirectUrl.searchParams.set("code", ourCode);
  if (codeData.state) {
    redirectUrl.searchParams.set("state", codeData.state);
  }

  return { redirectUrl: redirectUrl.toString(), googleCode: code };
}
