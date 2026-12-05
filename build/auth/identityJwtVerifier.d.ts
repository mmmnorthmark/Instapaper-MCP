/**
 * Identity-gateway JWT verifier — provider-agnostic identity passthrough.
 *
 * When traffic flows through a trusted identity gateway (Cloudflare Access,
 * AWS Cognito, Auth0, Tailscale, a future MCP gateway, etc.), the gateway
 * injects a signed JWT header with the end-user's identity. Verifying it
 * lets us trust that the gateway has already gated the request against its
 * policy and bypass the env-var-managed ALLOWED_GOOGLE_EMAILS for those
 * users.
 *
 * Direct connections (no gateway JWT) fall through to ALLOWED_GOOGLE_EMAILS,
 * which serves as an admin-only trapdoor for debugging without the gateway.
 *
 * Configuration (env vars, read at call time):
 *   IDENTITY_HEADER         Header name carrying the JWT (default:
 *                           "cf-access-jwt-assertion").
 *   IDENTITY_JWKS_URL       Full URL of the gateway's JWKS endpoint.
 *   IDENTITY_ISSUER         Expected `iss` claim value.
 *   IDENTITY_AUDIENCE       Expected `aud` claim value.
 *   IDENTITY_EMAIL_CLAIM    Claim name carrying the user's email (default:
 *                           "email").
 *   IDENTITY_GROUPS_CLAIM   Claim name carrying group memberships as a
 *                           string array (default: "groups").
 *
 * Cloudflare Access back-compat: if the IDENTITY_* vars above are not set
 * but CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD are, the verifier derives the
 * Cloudflare-specific JWKS URL / issuer / audience automatically and keeps
 * the default `cf-access-jwt-assertion` header. Existing Cloudflare
 * deployments continue to work without any env-var changes.
 *
 * Feature is disabled (returns null without errors) when neither
 * IDENTITY_JWKS_URL nor CF_ACCESS_TEAM_DOMAIN is set.
 *
 * Vendor presets (IDENTITY_PROXY) — each sets the header + verification
 * defaults for a proxy; explicit IDENTITY_* vars always override:
 *   cloudflare    Cf-Access-Jwt-Assertion, RS256 JWKS at
 *                 https://<CF_ACCESS_TEAM_DOMAIN>.cloudflareaccess.com/cdn-cgi/access/certs,
 *                 aud from CF_ACCESS_AUD.
 *   gcp-iap       x-goog-iap-jwt-assertion, ES256 JWK at
 *                 https://www.gstatic.com/iap/verify/public_key-jwk,
 *                 iss https://cloud.google.com/iap, aud from
 *                 IDENTITY_AUDIENCE (/projects/NUM/... form), 30s clock
 *                 tolerance per Google's guidance.
 *   aws-alb       x-amzn-oidc-data, ES256, per-kid PEM key from
 *                 https://public-keys.auth.elb.<IDENTITY_AWS_REGION>.amazonaws.com/<kid>.
 *                 ALB pads its base64url segments (documented) — padding
 *                 is stripped before verification. The JWT header's
 *                 `signer` field is checked against IDENTITY_AWS_ALB_ARN
 *                 when set (AWS docs say you MUST verify it; a warning is
 *                 logged when unset). No aud claim exists; iss is checked
 *                 only when IDENTITY_ISSUER is set.
 *   oauth2-proxy  PLAIN X-Forwarded-Email / X-Forwarded-Groups headers —
 *                 UNSIGNED. Honored only when
 *                 TRUST_UNSIGNED_PROXY_HEADERS=true is also set: anyone
 *                 who can reach the origin directly can forge these, so
 *                 this mode is for private-network topologies where ONLY
 *                 the proxy can reach the server. Never expose such a
 *                 deployment to the public internet.
 *   custom/unset  The generic four-knob behavior above, unchanged.
 */
import { AsyncLocalStorage } from "node:async_hooks";
export interface Identity {
    email: string;
    sub: string;
    groups: string[];
}
export declare const identityContext: AsyncLocalStorage<Identity>;
export type IdentityProxyPreset = "cloudflare" | "gcp-iap" | "aws-alb" | "oauth2-proxy" | "custom";
export declare function getIdentityProxyPreset(): IdentityProxyPreset;
/**
 * Resolve the configured header name (lowercased) carrying the gateway JWT.
 * Defaults to `cf-access-jwt-assertion` for back-compat with Cloudflare.
 */
export declare function getIdentityHeaderName(): string;
/**
 * Verify an identity-gateway JWT. Returns the verified identity or null if
 * anything fails (signature, expiry, audience, issuer, missing config,
 * missing claims). Never throws — callers should treat null as "no trusted
 * gateway context for this request."
 */
export declare function verifyIdentityJwt(jwt: string): Promise<Identity | null>;
type HeaderBag = Record<string, string | string[] | undefined>;
/**
 * Resolve a proxy-forwarded identity from a request's headers. This is
 * the preferred entry point: it picks the right header for the active
 * IDENTITY_PROXY preset and handles the unsigned oauth2-proxy mode,
 * which has no JWT for verifyIdentityJwt() to verify.
 */
export declare function identityFromHeaders(headers: HeaderBag): Promise<Identity | null>;
/**
 * Test-only: reset the cached JWKS so tests with stubbed env vars start clean.
 * Production code should never call this.
 */
export declare function _resetJwksCacheForTests(): void;
export {};
//# sourceMappingURL=identityJwtVerifier.d.ts.map