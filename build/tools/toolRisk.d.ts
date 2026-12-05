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
export declare const TOOL_RISK: Readonly<Record<string, ToolRisk>>;
/**
 * Applied to any tool missing from TOOL_RISK. Deny-by-default: an
 * unclassified tool is assumed to be an irreversible mutation, so it
 * requires admin rather than falling through to a permissive writer.
 */
export declare const UNKNOWN_TOOL_RISK: ToolRisk;
export declare function getToolRisk(toolName: string): ToolRisk;
//# sourceMappingURL=toolRisk.d.ts.map