/**
 * Runtime validation, normalization and response-shaping helpers.
 *
 * These are deliberately separate from the server wiring in index.ts so they
 * can be exercised directly by tests. MCP input schemas are advertisement
 * only; every tool argument is re-checked here before it reaches the API.
 */

export const MAX_LIST_LIMIT = 500;
export const DEFAULT_LIST_LIMIT = 25;

export const SENSITIVE_PRIVATE_SOURCE_LABELS = new Set(['email', 'slack', 'notebook', 'clipped-text']);

export function readPositiveIntEnv(name: string, defaultValue: number): number {
  const rawValue = process.env[name];
  if (!rawValue) return defaultValue;

  const value = Number(rawValue);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }

  return value;
}

export function getArguments(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return {};
  }

  return args as Record<string, unknown>;
}

export function optionalString(
  args: Record<string, unknown>,
  key: string,
  maxLength: number
): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new Error(`${key} must be a string`);
  }
  if (value.length > maxLength) {
    throw new Error(`${key} must be ${maxLength} characters or fewer`);
  }

  return value;
}

export function requireString(
  args: Record<string, unknown>,
  key: string,
  maxLength: number
): string {
  const value = optionalString(args, key, maxLength);
  if (!value) {
    throw new Error(`${key} is required`);
  }

  return value;
}

export function requireUrl(args: Record<string, unknown>, key: string): string {
  const value = requireString(args, key, 4000);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${key} must be a valid URL`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${key} must use http or https`);
  }

  return value;
}

export function optionalFolder(args: Record<string, unknown>, key: string): string | undefined {
  const value = optionalString(args, key, 120);
  if (!value) return undefined;
  if (!/^(unread|archive|starred|\d+)$/.test(value)) {
    throw new Error(`${key} must be unread, archive, starred, or a numeric folder ID`);
  }

  return value;
}

export function requirePositiveInteger(args: Record<string, unknown>, key: string): number {
  const value = args[key];
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new Error(`${key} must be a positive integer`);
  }

  return value as number;
}

export function requireNonNegativeInteger(args: Record<string, unknown>, key: string): number {
  const value = args[key];
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error(`${key} must be a non-negative integer`);
  }

  return value as number;
}

export function optionalPositiveInteger(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  return requirePositiveInteger(args, key);
}

export function optionalListLimit(args: Record<string, unknown>): number {
  const value = args.limit;
  if (value === undefined || value === null) return DEFAULT_LIST_LIMIT;
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > MAX_LIST_LIMIT) {
    throw new Error(`limit must be an integer from 1 to ${MAX_LIST_LIMIT}`);
  }

  return value as number;
}

export function requireProgress(args: Record<string, unknown>): number {
  const value = args.progress;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error('progress must be a finite number from 0 to 1');
  }

  return value;
}

export function requireBookmarkIds(
  args: Record<string, unknown>,
  maxItems: number
): number[] {
  const value = args.bookmark_ids;
  if (!Array.isArray(value)) {
    throw new Error('bookmark_ids must be an array');
  }
  if (value.length < 1) {
    throw new Error('bookmark_ids must contain at least one ID');
  }
  if (value.length > maxItems) {
    throw new Error(`bookmark_ids must contain ${maxItems} IDs or fewer`);
  }

  const deduped = Array.from(new Set(value));
  for (const id of deduped) {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new Error('bookmark_ids must contain only positive integers');
    }
  }

  return deduped;
}

export async function runLimited<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await worker(items[currentIndex]);
    }
  }

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

export function summarizeBookmark(bookmark: any): Record<string, unknown> {
  return {
    bookmark_id: bookmark.bookmark_id,
    title: bookmark.title,
    url: bookmark.url,
    description: bookmark.description,
    time: bookmark.time,
    starred: bookmark.starred,
    folder: bookmark.folder,
    progress: bookmark.progress,
    private_source: bookmark.private_source,
  };
}

export function summarizeBookmarks(bookmarks: any[]): Array<Record<string, unknown>> {
  return bookmarks.map(summarizeBookmark);
}

export function truncateText(text: string, maxLength: number): {
  text: string;
  truncated: boolean;
  originalLength: number;
  returnedLength: number;
} {
  if (text.length <= maxLength) {
    return {
      text,
      truncated: false,
      originalLength: text.length,
      returnedLength: text.length,
    };
  }

  return {
    text: text.slice(0, maxLength),
    truncated: true,
    originalLength: text.length,
    returnedLength: maxLength,
  };
}

export function assertSensitivePrivateUploadConfirmed(
  sourceLabel: string,
  args: Record<string, unknown>
): void {
  if (SENSITIVE_PRIVATE_SOURCE_LABELS.has(sourceLabel.toLowerCase()) && args.confirm_sensitive !== true) {
    throw new Error(`Private bookmark source "${sourceLabel}" may contain sensitive content. Set confirm_sensitive=true to upload it to Instapaper.`);
  }
}
