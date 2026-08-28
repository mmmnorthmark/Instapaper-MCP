/**
 * Runtime validation, normalization and response-shaping helpers.
 *
 * These are deliberately separate from the server wiring in index.ts so they
 * can be exercised directly by tests. MCP input schemas are advertisement
 * only; every tool argument is re-checked here before it reaches the API.
 */
export declare const MAX_LIST_LIMIT = 500;
export declare const DEFAULT_LIST_LIMIT = 25;
export declare const SENSITIVE_PRIVATE_SOURCE_LABELS: Set<string>;
export declare function readPositiveIntEnv(name: string, defaultValue: number): number;
export declare function getArguments(args: unknown): Record<string, unknown>;
export declare function optionalString(args: Record<string, unknown>, key: string, maxLength: number): string | undefined;
export declare function requireString(args: Record<string, unknown>, key: string, maxLength: number): string;
export declare function requireUrl(args: Record<string, unknown>, key: string): string;
export declare function optionalFolder(args: Record<string, unknown>, key: string): string | undefined;
export declare function requirePositiveInteger(args: Record<string, unknown>, key: string): number;
export declare function requireNonNegativeInteger(args: Record<string, unknown>, key: string): number;
export declare function optionalPositiveInteger(args: Record<string, unknown>, key: string): number | undefined;
export declare function optionalListLimit(args: Record<string, unknown>): number;
export declare function requireProgress(args: Record<string, unknown>): number;
export declare function requireBookmarkIds(args: Record<string, unknown>, maxItems: number): number[];
export declare function runLimited<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]>;
export declare function summarizeBookmark(bookmark: any): Record<string, unknown>;
export declare function summarizeBookmarks(bookmarks: any[]): Array<Record<string, unknown>>;
export declare function truncateText(text: string, maxLength: number): {
    text: string;
    truncated: boolean;
    originalLength: number;
    returnedLength: number;
};
export declare function assertSensitivePrivateUploadConfirmed(sourceLabel: string, args: Record<string, unknown>): void;
//# sourceMappingURL=validation.d.ts.map