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

import { InsufficientScopeError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { Identity } from "./identityJwtVerifier.js";

export type Role = "admin" | "writer" | "reader";

// Higher number = more privileged. admin (3) ≥ writer (2) ≥ reader (1).
const ROLE_TIER: Record<Role, number> = {
  admin: 3,
  writer: 2,
  reader: 1,
};

function parseGroupList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((g) => g.trim())
    .filter((g) => g.length > 0);
}

function parseEmailList(raw: string | undefined): string[] {
  return parseGroupList(raw).map((email) => email.toLowerCase());
}

interface RoleConfig {
  admin: string[];
  writer: string[];
  reader: string[];
  /** Email allowlists per tier — lowercased, trimmed. */
  adminEmails: string[];
  writerEmails: string[];
  readerEmails: string[];
}

function loadConfig(): RoleConfig {
  return {
    admin: parseGroupList(process.env.IDENTITY_ROLE_ADMIN_GROUPS),
    writer: parseGroupList(process.env.IDENTITY_ROLE_WRITER_GROUPS),
    reader: parseGroupList(process.env.IDENTITY_ROLE_READER_GROUPS),
    adminEmails: parseEmailList(process.env.IDENTITY_ROLE_ADMIN_EMAILS),
    writerEmails: parseEmailList(process.env.IDENTITY_ROLE_WRITER_EMAILS),
    readerEmails: parseEmailList(process.env.IDENTITY_ROLE_READER_EMAILS),
  };
}

function isRbacConfigured(config: RoleConfig): boolean {
  return (
    config.admin.length > 0 ||
    config.writer.length > 0 ||
    config.reader.length > 0 ||
    config.adminEmails.length > 0 ||
    config.writerEmails.length > 0 ||
    config.readerEmails.length > 0
  );
}

/**
 * Resolve the HIGHEST role the user qualifies for from their group
 * memberships, given the current env-var configuration. Returns null if
 * the user matches no configured role group.
 *
 * Higher-tier matches win: a user in both an admin group and a reader
 * group resolves to `admin`.
 */
export function getRoleFromGroups(groups: string[]): Role | null {
  const config = loadConfig();
  const inSet = (set: string[]): boolean =>
    set.some((g) => groups.includes(g));

  if (inSet(config.admin)) return "admin";
  if (inSet(config.writer)) return "writer";
  if (inSet(config.reader)) return "reader";
  return null;
}

/**
 * Resolve a role from the email allowlists (IDENTITY_ROLE_*_EMAILS).
 * Comparison is lowercase/trimmed on both sides. Highest tier wins.
 */
export function getRoleFromEmail(email: string): Role | null {
  const config = loadConfig();
  const needle = email.trim().toLowerCase();
  if (config.adminEmails.includes(needle)) return "admin";
  if (config.writerEmails.includes(needle)) return "writer";
  if (config.readerEmails.includes(needle)) return "reader";
  return null;
}

/**
 * Full identity resolution: groups first, then email; when both match,
 * the HIGHEST tier wins (admin > writer > reader). Null when the
 * identity matches no configured list.
 */
export function getRoleForIdentity(identity: Identity): Role | null {
  const fromGroups = getRoleFromGroups(identity.groups);
  const fromEmail = getRoleFromEmail(identity.email);
  if (!fromGroups) return fromEmail;
  if (!fromEmail) return fromGroups;
  return ROLE_TIER[fromGroups] >= ROLE_TIER[fromEmail] ? fromGroups : fromEmail;
}

/** True when ANY of the six role lists is configured (RBAC is on). */
export function isRbacEnabled(): boolean {
  return isRbacConfigured(loadConfig());
}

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
export function requireRole(
  required: Role,
  identity: Identity | null,
  toolName?: string
): void {
  const config = loadConfig();
  if (!isRbacConfigured(config)) return;

  const where = toolName ? `Tool '${toolName}'` : `This operation`;

  if (!identity) {
    throw new InsufficientScopeError(
      `${where} requires role '${required}'; no identity on this request`
    );
  }

  const actual = getRoleForIdentity(identity);
  if (!actual) {
    // Fail closed: role lists ARE configured and this identity matches
    // none of them — no tools, with an actionable message.
    throw new InsufficientScopeError(
      `${where} requires role '${required}'; no role is configured for ${identity.email}. ` +
        `Add the email to IDENTITY_ROLE_{ADMIN,WRITER,READER}_EMAILS (or a mapped group) ` +
        `on this deployment.`
    );
  }
  if (ROLE_TIER[actual] < ROLE_TIER[required]) {
    throw new InsufficientScopeError(
      `${where} requires role '${required}'; you are '${actual}'`
    );
  }
}
