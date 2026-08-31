/**
 * Role-based per-tool authorization, layered on top of identity-gateway
 * group memberships OR per-tier email allowlists.
 *
 * Role tiers (highest → lowest):
 *   admin  > writer > reader
 *
 * Higher tiers satisfy any lower-tier requirement (admin can call
 * writer/reader tools; writer can call reader tools).
 *
 * Configuration (env vars, read at call time so redeploys propagate
 * without a restart):
 *   IDENTITY_ROLE_ADMIN_GROUPS   Comma-separated group names → `admin`.
 *   IDENTITY_ROLE_WRITER_GROUPS  Comma-separated group names → `writer`.
 *   IDENTITY_ROLE_READER_GROUPS  Comma-separated group names → `reader`.
 *   IDENTITY_ROLE_ADMIN_EMAILS   Comma-separated emails → `admin`.
 *   IDENTITY_ROLE_WRITER_EMAILS  Comma-separated emails → `writer`.
 *   IDENTITY_ROLE_READER_EMAILS  Comma-separated emails → `reader`.
 *
 * Email allowlists exist because our Cloudflare MCP portal does NOT forward
 * Cf-Access-Jwt-Assertion upstream: callers arrive through the Google OAuth
 * broker with a verified email and NO groups. Group-only RBAC would 403 every
 * such caller, so the email tiers are how RBAC is actually driven in prod.
 * Comparison is lowercase/trimmed on both sides.
 *
 * If NONE of the six lists is configured, requireRole is a no-op (RBAC not in
 * use, allow all). This preserves the existing behavior of deployments that
 * have no identity gateway and no email roster to drive RBAC from. Once ANY
 * list is set, RBAC is on and fails closed: an identity matching no list gets
 * no tools.
 *
 * Throws InsufficientScopeError on denial — the MCP SDK's bearer-auth
 * middleware maps that to HTTP 403 with a clear reason in the message.
 */
import type { Identity } from "./identityJwtVerifier.js";
export type Role = "admin" | "writer" | "reader";
/**
 * Resolve the HIGHEST role the user qualifies for from their group
 * memberships, given the current env-var configuration. Returns null if
 * the user matches no configured role group.
 *
 * Higher-tier matches win: a user in both an admin group and a reader
 * group resolves to `admin`.
 */
export declare function getRoleFromGroups(groups: string[]): Role | null;
/**
 * Resolve a role from the email allowlists (IDENTITY_ROLE_*_EMAILS).
 * Comparison is lowercase/trimmed on both sides. Highest tier wins.
 */
export declare function getRoleFromEmail(email: string): Role | null;
/**
 * Full identity resolution: groups first, then email; when both match,
 * the HIGHEST tier wins (admin > writer > reader). Null when the
 * identity matches no configured list.
 */
export declare function getRoleForIdentity(identity: Identity): Role | null;
/** True when ANY of the six role lists is configured (RBAC is on). */
export declare function isRbacEnabled(): boolean;
/**
 * Enforce a minimum role for the current request.
 *
 * Behavior:
 * - If NO role lists are configured anywhere (RBAC not in use), no-op and
 *   allow the call. Preserves existing behavior for deployments that don't
 *   run an identity gateway or don't want RBAC.
 * - Otherwise: throw InsufficientScopeError (→ HTTP 403) if identity is
 *   null, if the identity matches no configured list (fail closed), or if
 *   the user's resolved role is lower than `required`.
 *
 * The InsufficientScopeError message includes the required role and the
 * user's current role for actionable debugging.
 */
export declare function requireRole(required: Role, identity: Identity | null, toolName?: string): void;
//# sourceMappingURL=roleAuthz.d.ts.map