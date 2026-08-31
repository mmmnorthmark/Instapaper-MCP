/**
 * Per-tool risk profile — the single source of truth for what a tool does to
 * data, and therefore for the access decision made about it.
 *
 * `role` is the minimum tier required to call the tool; the CallTool handler
 * in src/mcp-server.ts consults getToolRisk(name).role and hands it to
 * roleAuthz.requireRole(). The other four fields mirror the MCP
 * ToolAnnotations hints and are emitted to clients so they can drive
 * confirmation prompts. Annotations are HINTS per the MCP spec, not controls
 * — enforcement is the role gate, which runs server-side and never consults
 * them.
 *
 * Role tiers (higher satisfies lower): admin > writer > reader
 *   reader → only reads: browse the list, search, pull article text and
 *            highlights, list folders.
 *   writer → mutates the reading list non-destructively. Every writer tool
 *            here is reversible: star/unstar, archive/unarchive, move,
 *            progress, folder creation and ordering, adding a bookmark or a
 *            highlight. Nothing is lost.
 *   admin  → the three deletes, which are irreversible against a live
 *            Instapaper account, plus anything unclassified.
 *
 * The deletes carry a second, independent gate: INSTAPAPER_ENABLE_DESTRUCTIVE_TOOLS
 * must be true or they refuse regardless of caller role (see
 * assertDestructiveToolsEnabled). Role and kill-switch are deliberately
 * separate — the kill switch is per-deployment, the role is per-caller.
 *
 * NOTE ON THE ACCOUNT MODEL: this server holds one set of Instapaper
 * credentials for one account. RBAC decides which callers may invoke which
 * tools; it does not partition the data. Every authorized caller reads and
 * writes the same Instapaper library.
 *
 * Invariant (enforced by tests/tool-risk.test.js): every registered tool has
 * an entry, no dead rows, and readOnly === true implies role === 'reader'
 * and destructive === false.
 */

import type { Role } from '../auth/roleAuthz.js';

export interface ToolRisk {
  /** Minimum role tier required to call this tool. */
  role: Role;
  /** True when the tool does not modify its environment. */
  readOnly: boolean;
  /** True when a modification is destructive rather than additive. Only meaningful when readOnly is false. */
  destructive: boolean;
  /** True when repeated calls with identical arguments have no additional effect. */
  idempotent: boolean;
  /** True when the tool reaches entities outside this server's immediate domain. */
  openWorld: boolean;
}

/** A pure read: no mutation, repeatable, closed world. */
const read: ToolRisk = {
  role: 'reader',
  readOnly: true,
  destructive: false,
  idempotent: true,
  openWorld: false,
};

/** An additive or in-place update: mutates, but nothing is lost. */
const write: ToolRisk = {
  role: 'writer',
  readOnly: false,
  destructive: false,
  idempotent: false,
  openWorld: false,
};

/** A state-setting update: applying it twice leaves the same state. */
const setState: ToolRisk = { ...write, idempotent: true };

/** An irreversible removal. Admin only, and separately kill-switched. */
const destroy: ToolRisk = {
  role: 'admin',
  readOnly: false,
  destructive: true,
  idempotent: true,
  openWorld: false,
};

export const TOOL_RISK: Readonly<Record<string, ToolRisk>> = {
  // ===== discovery & reading =====
  list_bookmarks: read,
  search_bookmarks: read,
  get_article_content: read,
  get_articles_content_bulk: read,
  list_highlights: read,
  list_folders: read,

  // ===== saving =====
  // Hands Instapaper a URL to go and fetch from the open web, so this one
  // genuinely reaches outside the server's domain.
  add_bookmark: { ...write, openWorld: true },
  // Content is uploaded by the caller; Instapaper fetches nothing. Also
  // requires explicit confirmation when the source label looks sensitive
  // (assertSensitivePrivateUploadConfirmed).
  add_private_bookmark: write,

  // ===== per-bookmark state =====
  star_bookmark: setState,
  unstar_bookmark: setState,
  archive_bookmark: setState,
  unarchive_bookmark: setState,
  move_bookmark: setState,
  update_read_progress: setState,

  // ===== bulk state (same semantics, capped fan-out) =====
  move_bookmarks_bulk: setState,
  star_bookmarks_bulk: setState,
  unstar_bookmarks_bulk: setState,
  archive_bookmarks_bulk: setState,
  unarchive_bookmarks_bulk: setState,
  update_read_progress_bulk: setState,

  // ===== folders =====
  create_folder: write,
  // Structural but reversible: re-applying an order yields the same order.
  reorder_folders: setState,

  // ===== highlights =====
  // Not idempotent: each call adds another highlight at the same position.
  add_highlight: write,

  // ===== deletes — irreversible, admin only =====
  delete_bookmark: destroy,
  delete_folder: destroy,
  delete_highlight: destroy,
};

/**
 * Applied to any tool missing from TOOL_RISK. Deny-by-default: an
 * unclassified tool is assumed to be an irreversible mutation, so it
 * requires admin rather than falling through to a permissive writer.
 */
export const UNKNOWN_TOOL_RISK: ToolRisk = {
  role: 'admin',
  readOnly: false,
  destructive: true,
  idempotent: false,
  openWorld: true,
};

export function getToolRisk(toolName: string): ToolRisk {
  return TOOL_RISK[toolName] ?? UNKNOWN_TOOL_RISK;
}
