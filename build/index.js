#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, ListResourcesRequestSchema, ReadResourceRequestSchema, ListPromptsRequestSchema, GetPromptRequestSchema, } from '@modelcontextprotocol/sdk/types.js';
import { InstapaperClient } from './instapaper-client.js';
import * as dotenv from 'dotenv';
// Load environment variables
dotenv.config();
const MAX_LIST_LIMIT = 500;
const DEFAULT_LIST_LIMIT = 25;
const MAX_BULK_ITEMS = readPositiveIntEnv('INSTAPAPER_MAX_BULK_ITEMS', 25);
const MAX_BULK_CONTENT_ITEMS = readPositiveIntEnv('INSTAPAPER_MAX_BULK_CONTENT_ITEMS', 5);
const MAX_CONCURRENCY = readPositiveIntEnv('INSTAPAPER_MAX_CONCURRENCY', 5);
const MAX_QUERY_LENGTH = readPositiveIntEnv('INSTAPAPER_MAX_QUERY_LENGTH', 200);
const MAX_TITLE_LENGTH = readPositiveIntEnv('INSTAPAPER_MAX_TITLE_LENGTH', 500);
const MAX_DESCRIPTION_LENGTH = readPositiveIntEnv('INSTAPAPER_MAX_DESCRIPTION_LENGTH', 2000);
const MAX_PRIVATE_CONTENT_LENGTH = readPositiveIntEnv('INSTAPAPER_MAX_PRIVATE_CONTENT_LENGTH', 200000);
const MAX_HIGHLIGHT_TEXT_LENGTH = readPositiveIntEnv('INSTAPAPER_MAX_HIGHLIGHT_TEXT_LENGTH', 5000);
const MAX_SOURCE_LABEL_LENGTH = readPositiveIntEnv('INSTAPAPER_MAX_SOURCE_LABEL_LENGTH', 80);
const INSTAPAPER_REQUEST_TIMEOUT_MS = readPositiveIntEnv('INSTAPAPER_REQUEST_TIMEOUT_MS', 15000);
const MAX_ARTICLE_CONTENT_LENGTH = readPositiveIntEnv('INSTAPAPER_MAX_ARTICLE_CONTENT_LENGTH', 100000);
const ENABLE_ARCHIVE_RESOURCE = process.env.INSTAPAPER_ENABLE_ARCHIVE_RESOURCE === 'true';
function readPositiveIntEnv(name, defaultValue) {
    const rawValue = process.env[name];
    if (!rawValue)
        return defaultValue;
    const value = Number(rawValue);
    if (!Number.isSafeInteger(value) || value < 1) {
        throw new Error(`${name} must be a positive integer`);
    }
    return value;
}
function getArguments(args) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
        return {};
    }
    return args;
}
function optionalString(args, key, maxLength) {
    const value = args[key];
    if (value === undefined || value === null)
        return undefined;
    if (typeof value !== 'string') {
        throw new Error(`${key} must be a string`);
    }
    if (value.length > maxLength) {
        throw new Error(`${key} must be ${maxLength} characters or fewer`);
    }
    return value;
}
function requireString(args, key, maxLength) {
    const value = optionalString(args, key, maxLength);
    if (!value) {
        throw new Error(`${key} is required`);
    }
    return value;
}
function requireUrl(args, key) {
    const value = requireString(args, key, 4000);
    let parsed;
    try {
        parsed = new URL(value);
    }
    catch {
        throw new Error(`${key} must be a valid URL`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`${key} must use http or https`);
    }
    return value;
}
function optionalFolder(args, key) {
    const value = optionalString(args, key, 120);
    if (!value)
        return undefined;
    if (!/^(unread|archive|starred|\d+)$/.test(value)) {
        throw new Error(`${key} must be unread, archive, starred, or a numeric folder ID`);
    }
    return value;
}
function requirePositiveInteger(args, key) {
    const value = args[key];
    if (!Number.isSafeInteger(value) || value < 1) {
        throw new Error(`${key} must be a positive integer`);
    }
    return value;
}
function optionalPositiveInteger(args, key) {
    const value = args[key];
    if (value === undefined || value === null)
        return undefined;
    return requirePositiveInteger(args, key);
}
function optionalListLimit(args) {
    const value = args.limit;
    if (value === undefined || value === null)
        return DEFAULT_LIST_LIMIT;
    if (!Number.isSafeInteger(value) || value < 1 || value > MAX_LIST_LIMIT) {
        throw new Error(`limit must be an integer from 1 to ${MAX_LIST_LIMIT}`);
    }
    return value;
}
function requireProgress(args) {
    const value = args.progress;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
        throw new Error('progress must be a finite number from 0 to 1');
    }
    return value;
}
function requireBookmarkIds(args, maxItems) {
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
async function runLimited(items, limit, worker) {
    const results = [];
    let nextIndex = 0;
    async function runWorker() {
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
function summarizeBookmark(bookmark) {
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
function summarizeBookmarks(bookmarks) {
    return bookmarks.map(summarizeBookmark);
}
function truncateText(text, maxLength) {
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
// Validate required environment variables
const requiredEnvVars = [
    'INSTAPAPER_CONSUMER_KEY',
    'INSTAPAPER_CONSUMER_SECRET',
    'INSTAPAPER_USERNAME',
    'INSTAPAPER_PASSWORD',
];
for (const envVar of requiredEnvVars) {
    if (!process.env[envVar]) {
        throw new Error(`Missing required environment variable: ${envVar}`);
    }
}
// Initialize Instapaper client
const client = new InstapaperClient({
    consumerKey: process.env.INSTAPAPER_CONSUMER_KEY,
    consumerSecret: process.env.INSTAPAPER_CONSUMER_SECRET,
    username: process.env.INSTAPAPER_USERNAME,
    password: process.env.INSTAPAPER_PASSWORD,
    requestTimeoutMs: INSTAPAPER_REQUEST_TIMEOUT_MS,
});
// Create MCP server
const server = new Server({
    name: 'instapaper-mcp-server',
    version: '1.0.0',
}, {
    capabilities: {
        tools: {},
        resources: {},
        prompts: {},
    },
});
/**
 * TOOLS - Actions Claude can take
 * Organized by frequency of use for optimal LLM discovery
 */
server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
        tools: [
            // ========== DISCOVERY & READING (Most Frequently Used) ==========
            {
                name: 'list_bookmarks',
                description: 'List bookmarks from a specific folder or search results. Retrieve unread, archived, or starred articles with optional limit. This is the primary way to browse your reading list. Supports filtering by folder, limit, and sync parameters for efficient bulk data retrieval.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        folder: {
                            type: 'string',
                            description: 'Folder to list from: "unread" (default), "archive", "starred", or a folder_id',
                        },
                        limit: {
                            type: 'number',
                            description: 'Maximum number of bookmarks to return (1-500, default 25)',
                            minimum: 1,
                            maximum: MAX_LIST_LIMIT,
                        },
                        have: {
                            type: 'string',
                            description: 'Optional: comma-separated bookmark IDs you already have for sync optimization',
                        },
                    },
                    required: [],
                },
            },
            {
                name: 'search_bookmarks',
                description: 'Find bookmarks by searching through titles, URLs, and descriptions. Supports optional filtering by folder (use "unread", "archive", "starred", or a specific folder_id) and result limits. Useful for discovering articles on specific topics or finding previously saved content.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        query: {
                            type: 'string',
                            description: 'Search query',
                            maxLength: MAX_QUERY_LENGTH,
                        },
                        folder: {
                            type: 'string',
                            description: 'Optional folder to search in (unread, archive, starred, or folder_id)',
                        },
                        limit: {
                            type: 'number',
                            description: 'Maximum number of results (default 25)',
                            default: 25,
                            minimum: 1,
                            maximum: MAX_LIST_LIMIT,
                        },
                    },
                    required: ['query'],
                },
            },
            {
                name: 'get_article_content',
                description: 'Retrieve the complete text content of a single article. Use this to analyze, summarize, or process the full article text. Requires a bookmark ID. Returns the article as plain text.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_id: {
                            type: 'number',
                            description: 'ID of the bookmark to fetch content for',
                        },
                    },
                    required: ['bookmark_id'],
                },
            },
            {
                name: 'get_articles_content_bulk',
                description: 'Fetch the complete text of multiple articles simultaneously for efficient bulk analysis. Provide an array of bookmark IDs. Articles are retrieved in parallel for best performance. Each article is returned with its ID, content, or error status. Ideal for synthesizing information across multiple sources, comparing perspectives, or comprehensive research analysis.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_ids: {
                            type: 'array',
                            minItems: 1,
                            maxItems: MAX_BULK_CONTENT_ITEMS,
                            items: {
                                type: 'number',
                                minimum: 1,
                            },
                            description: 'Array of bookmark IDs to fetch content for',
                        },
                    },
                    required: ['bookmark_ids'],
                },
            },
            {
                name: 'list_highlights',
                description: 'Retrieve all highlights/excerpts saved from a specific article. Shows all the important passages you have highlighted in that bookmark, useful for reviewing key points and important takeaways.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_id: {
                            type: 'number',
                            description: 'ID of the bookmark',
                        },
                    },
                    required: ['bookmark_id'],
                },
            },
            // ========== QUICK ACTIONS (Frequently Used) ==========
            {
                name: 'add_bookmark',
                description: 'Save an article or web page to Instapaper. Use this when the user wants to save a URL for later reading. Returns the bookmark ID, title, and URL. You can optionally provide a title, description/notes, and a folder ID to organize the article.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        url: {
                            type: 'string',
                            description: 'URL of the article to save',
                            maxLength: 4000,
                        },
                        title: {
                            type: 'string',
                            description: 'Optional title for the bookmark',
                            maxLength: MAX_TITLE_LENGTH,
                        },
                        description: {
                            type: 'string',
                            description: 'Optional description or notes about the article',
                            maxLength: MAX_DESCRIPTION_LENGTH,
                        },
                        folder_id: {
                            type: 'number',
                            description: 'Optional folder ID to save the bookmark in',
                        },
                    },
                    required: ['url'],
                },
            },
            {
                name: 'add_private_bookmark',
                description: 'Save private content without a URL to Instapaper (e.g., from emails, notebooks, clipped text, Slack messages). Private bookmarks are not shared and don\'t have URLs. Perfect for personal notes, clipped content, or information from sources without URLs. Requires HTML content to be provided.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        content: {
                            type: 'string',
                            description: 'HTML content of the private bookmark. Can be plain text or HTML.',
                            maxLength: MAX_PRIVATE_CONTENT_LENGTH,
                        },
                        title: {
                            type: 'string',
                            description: 'Optional title for the bookmark',
                            maxLength: MAX_TITLE_LENGTH,
                        },
                        description: {
                            type: 'string',
                            description: 'Optional description or notes',
                            maxLength: MAX_DESCRIPTION_LENGTH,
                        },
                        source_label: {
                            type: 'string',
                            description: 'Source label for this private bookmark (e.g., "email", "notebook", "slack", "clipped-text")',
                            maxLength: MAX_SOURCE_LABEL_LENGTH,
                        },
                        folder_id: {
                            type: 'number',
                            description: 'Optional folder ID to save the bookmark in',
                        },
                    },
                    required: ['content', 'source_label'],
                },
            },
            {
                name: 'star_bookmark',
                description: 'Mark a bookmark as starred/important. Starring articles highlights them in your Instapaper library and helps you track your favorite or most valuable reads.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_id: {
                            type: 'number',
                            description: 'ID of the bookmark to star',
                        },
                    },
                    required: ['bookmark_id'],
                },
            },
            {
                name: 'unstar_bookmark',
                description: 'Remove the star from a bookmark. Use this when an article is no longer a favorite or needs to be deprioritized in your library.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_id: {
                            type: 'number',
                            description: 'ID of the bookmark to unstar',
                        },
                    },
                    required: ['bookmark_id'],
                },
            },
            {
                name: 'archive_bookmark',
                description: 'Move a bookmark to the archive. Archiving removes articles from your unread queue without deleting them, useful for marking articles as done or temporarily hiding them. The bookmark can be unarchived later.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_id: {
                            type: 'number',
                            description: 'ID of the bookmark to archive',
                        },
                    },
                    required: ['bookmark_id'],
                },
            },
            {
                name: 'unarchive_bookmark',
                description: 'Restore a bookmark from the archive back to your unread list. Use this to bring back articles you want to read or reconsider.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_id: {
                            type: 'number',
                            description: 'ID of the bookmark to unarchive',
                        },
                    },
                    required: ['bookmark_id'],
                },
            },
            {
                name: 'move_bookmark',
                description: 'Organize a bookmark by moving it to a specific folder. Use this to categorize articles (e.g., move research articles to a "UX Research" folder). Requires both the bookmark ID and target folder ID.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_id: {
                            type: 'number',
                            description: 'ID of the bookmark to move',
                        },
                        folder_id: {
                            type: 'number',
                            description: 'ID of the destination folder',
                        },
                    },
                    required: ['bookmark_id', 'folder_id'],
                },
            },
            {
                name: 'move_bookmarks_bulk',
                description: 'Move multiple bookmarks to the same folder in parallel. While Instapaper API only supports single moves, this tool batches them efficiently using parallel requests. Ideal for organizing large sets of articles after search or bulk discovery. Returns success count and any failures.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_ids: {
                            type: 'array',
                            minItems: 1,
                            maxItems: MAX_BULK_ITEMS,
                            items: {
                                type: 'number',
                                minimum: 1,
                            },
                            description: 'Array of bookmark IDs to move',
                        },
                        folder_id: {
                            type: 'number',
                            description: 'ID of the destination folder for all bookmarks',
                        },
                    },
                    required: ['bookmark_ids', 'folder_id'],
                },
            },
            {
                name: 'star_bookmarks_bulk',
                description: 'Mark multiple bookmarks as starred in parallel. Use this to quickly highlight a set of important articles you want to track or prioritize. Returns success count and any failures.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_ids: {
                            type: 'array',
                            minItems: 1,
                            maxItems: MAX_BULK_ITEMS,
                            items: {
                                type: 'number',
                                minimum: 1,
                            },
                            description: 'Array of bookmark IDs to star',
                        },
                    },
                    required: ['bookmark_ids'],
                },
            },
            {
                name: 'unstar_bookmarks_bulk',
                description: 'Remove stars from multiple bookmarks in parallel. Use this to deprioritize a group of articles at once. Returns success count and any failures.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_ids: {
                            type: 'array',
                            minItems: 1,
                            maxItems: MAX_BULK_ITEMS,
                            items: {
                                type: 'number',
                                minimum: 1,
                            },
                            description: 'Array of bookmark IDs to unstar',
                        },
                    },
                    required: ['bookmark_ids'],
                },
            },
            {
                name: 'archive_bookmarks_bulk',
                description: 'Move multiple bookmarks to archive in parallel. Use this to quickly mark a set of articles as done or hide them from your unread queue. Returns success count and any failures.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_ids: {
                            type: 'array',
                            minItems: 1,
                            maxItems: MAX_BULK_ITEMS,
                            items: {
                                type: 'number',
                                minimum: 1,
                            },
                            description: 'Array of bookmark IDs to archive',
                        },
                    },
                    required: ['bookmark_ids'],
                },
            },
            {
                name: 'unarchive_bookmarks_bulk',
                description: 'Restore multiple bookmarks from archive in parallel. Use this to bring back a group of articles to your unread list. Returns success count and any failures.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_ids: {
                            type: 'array',
                            minItems: 1,
                            maxItems: MAX_BULK_ITEMS,
                            items: {
                                type: 'number',
                                minimum: 1,
                            },
                            description: 'Array of bookmark IDs to unarchive',
                        },
                    },
                    required: ['bookmark_ids'],
                },
            },
            {
                name: 'update_read_progress_bulk',
                description: 'Update reading progress for multiple bookmarks in parallel. Useful for batch-updating progress on a set of related articles or bulk-marking articles as read. Progress ranges from 0.0 (not started) to 1.0 (finished). Returns success count and any failures.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_ids: {
                            type: 'array',
                            minItems: 1,
                            maxItems: MAX_BULK_ITEMS,
                            items: {
                                type: 'number',
                                minimum: 1,
                            },
                            description: 'Array of bookmark IDs to update',
                        },
                        progress: {
                            type: 'number',
                            description: 'Reading progress as a decimal (0.0 = not started, 1.0 = finished)',
                            minimum: 0,
                            maximum: 1,
                        },
                    },
                    required: ['bookmark_ids', 'progress'],
                },
            },
            // ========== FOLDER MANAGEMENT ==========
            {
                name: 'list_folders',
                description: 'Retrieve all folders in your Instapaper account. This shows custom folders you have created for organizing articles. Returns folder names, IDs, and positions.',
                inputSchema: {
                    type: 'object',
                    properties: {},
                },
            },
            {
                name: 'create_folder',
                description: 'Create a new folder for organizing bookmarks. Provide a folder name/title. Folders help categorize articles by topic, project, or any organizational system you prefer.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        title: {
                            type: 'string',
                            description: 'Name of the folder to create',
                            maxLength: MAX_TITLE_LENGTH,
                        },
                    },
                    required: ['title'],
                },
            },
            {
                name: 'delete_folder',
                description: 'Remove a folder from your Instapaper account. When a folder is deleted, all bookmarks in it are automatically moved to the unread section. Use this to clean up unused folders.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        folder_id: {
                            type: 'number',
                            description: 'ID of the folder to delete',
                        },
                    },
                    required: ['folder_id'],
                },
            },
            {
                name: 'reorder_folders',
                description: 'Reorder your folders in a custom sequence. Provide an array of folder IDs with their desired positions. This helps organize your folder structure for better workflow.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        folder_order: {
                            type: 'array',
                            minItems: 1,
                            maxItems: MAX_BULK_ITEMS,
                            items: {
                                type: 'object',
                                properties: {
                                    folder_id: {
                                        type: 'number',
                                        description: 'The folder ID',
                                    },
                                    position: {
                                        type: 'number',
                                        description: 'The desired position (1 = first)',
                                    },
                                },
                                required: ['folder_id', 'position'],
                            },
                            description: 'Array of folder ID and position pairs',
                        },
                    },
                    required: ['folder_order'],
                },
            },
            // ========== HIGHLIGHTS MANAGEMENT ==========
            {
                name: 'add_highlight',
                description: 'Add a highlight (excerpt) to an article. Specify the text to highlight and its position in the article. Use this to mark important passages, quotes, or key insights for later reference.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_id: {
                            type: 'number',
                            description: 'ID of the bookmark',
                        },
                        text: {
                            type: 'string',
                            description: 'Text to highlight',
                            maxLength: MAX_HIGHLIGHT_TEXT_LENGTH,
                        },
                        position: {
                            type: 'number',
                            description: 'Position in the article (character offset)',
                        },
                    },
                    required: ['bookmark_id', 'text', 'position'],
                },
            },
            {
                name: 'delete_highlight',
                description: 'Remove a specific highlight from an article. Use this to clean up highlights or remove excerpts you no longer need.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        highlight_id: {
                            type: 'number',
                            description: 'ID of the highlight to delete',
                        },
                    },
                    required: ['highlight_id'],
                },
            },
            // ========== ADVANCED OPERATIONS ==========
            {
                name: 'update_read_progress',
                description: 'Track reading progress on a bookmark. Provide a progress value between 0.0 (not started) and 1.0 (finished). Useful for tracking where you left off in long articles or research papers.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_id: {
                            type: 'number',
                            description: 'ID of the bookmark',
                        },
                        progress: {
                            type: 'number',
                            description: 'Reading progress as a decimal (0.0 = not started, 1.0 = finished)',
                            minimum: 0,
                            maximum: 1,
                        },
                    },
                    required: ['bookmark_id', 'progress'],
                },
            },
            {
                name: 'delete_bookmark',
                description: 'Permanently remove a bookmark from Instapaper. This action cannot be undone. Use this when the user wants to delete an article they no longer need.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        bookmark_id: {
                            type: 'number',
                            description: 'ID of the bookmark to delete',
                        },
                    },
                    required: ['bookmark_id'],
                },
            },
        ],
    };
});
server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
        const { name, arguments: args } = request.params;
        const typedArgs = getArguments(args);
        switch (name) {
            case 'list_bookmarks': {
                const bookmarks = await client.listBookmarks({
                    folder: optionalFolder(typedArgs, 'folder'),
                    limit: optionalListLimit(typedArgs),
                    have: optionalString(typedArgs, 'have', 4000),
                });
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                total: bookmarks.length,
                                bookmarks: summarizeBookmarks(bookmarks),
                            }, null, 2),
                        },
                    ],
                };
            }
            case 'add_bookmark': {
                const bookmark = await client.addBookmark(requireUrl(typedArgs, 'url'), {
                    title: optionalString(typedArgs, 'title', MAX_TITLE_LENGTH),
                    description: optionalString(typedArgs, 'description', MAX_DESCRIPTION_LENGTH),
                    folder_id: optionalPositiveInteger(typedArgs, 'folder_id'),
                });
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                success: true,
                                bookmark: summarizeBookmark(bookmark),
                            }, null, 2),
                        },
                    ],
                };
            }
            case 'add_private_bookmark': {
                const bookmark = await client.addPrivateBookmark(requireString(typedArgs, 'content', MAX_PRIVATE_CONTENT_LENGTH), {
                    title: optionalString(typedArgs, 'title', MAX_TITLE_LENGTH),
                    description: optionalString(typedArgs, 'description', MAX_DESCRIPTION_LENGTH),
                    source_label: requireString(typedArgs, 'source_label', MAX_SOURCE_LABEL_LENGTH),
                    folder_id: optionalPositiveInteger(typedArgs, 'folder_id'),
                });
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                success: true,
                                bookmark_id: bookmark.bookmark_id,
                                bookmark: summarizeBookmark(bookmark),
                                message: 'Private bookmark saved successfully',
                            }, null, 2),
                        },
                    ],
                };
            }
            case 'delete_bookmark': {
                await client.deleteBookmark(requirePositiveInteger(typedArgs, 'bookmark_id'));
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ success: true, message: 'Bookmark deleted' }),
                        },
                    ],
                };
            }
            case 'archive_bookmark': {
                const bookmark = await client.archiveBookmark(requirePositiveInteger(typedArgs, 'bookmark_id'));
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ success: true, bookmark: summarizeBookmark(bookmark) }, null, 2),
                        },
                    ],
                };
            }
            case 'unarchive_bookmark': {
                const bookmark = await client.unarchiveBookmark(requirePositiveInteger(typedArgs, 'bookmark_id'));
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ success: true, bookmark: summarizeBookmark(bookmark) }, null, 2),
                        },
                    ],
                };
            }
            case 'star_bookmark': {
                const bookmark = await client.starBookmark(requirePositiveInteger(typedArgs, 'bookmark_id'));
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ success: true, bookmark: summarizeBookmark(bookmark) }, null, 2),
                        },
                    ],
                };
            }
            case 'unstar_bookmark': {
                const bookmark = await client.unstarBookmark(requirePositiveInteger(typedArgs, 'bookmark_id'));
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ success: true, bookmark: summarizeBookmark(bookmark) }, null, 2),
                        },
                    ],
                };
            }
            case 'move_bookmark': {
                const bookmark = await client.moveBookmark(requirePositiveInteger(typedArgs, 'bookmark_id'), requirePositiveInteger(typedArgs, 'folder_id'));
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ success: true, bookmark: summarizeBookmark(bookmark) }, null, 2),
                        },
                    ],
                };
            }
            case 'move_bookmarks_bulk': {
                const bookmarkIds = requireBookmarkIds(typedArgs, MAX_BULK_ITEMS);
                const folderId = requirePositiveInteger(typedArgs, 'folder_id');
                const results = {};
                await runLimited(bookmarkIds, MAX_CONCURRENCY, async (id) => {
                    try {
                        await client.moveBookmark(id, folderId);
                        results[id] = { success: true };
                    }
                    catch (error) {
                        results[id] = {
                            error: error instanceof Error ? error.message : 'Unknown error',
                        };
                    }
                });
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                total: bookmarkIds.length,
                                moved: Object.values(results).filter((r) => 'success' in r).length,
                                failed: Object.values(results).filter((r) => 'error' in r).length,
                                folder_id: folderId,
                                results,
                            }, null, 2),
                        },
                    ],
                };
            }
            case 'star_bookmarks_bulk': {
                const bookmarkIds = requireBookmarkIds(typedArgs, MAX_BULK_ITEMS);
                const results = {};
                await runLimited(bookmarkIds, MAX_CONCURRENCY, async (id) => {
                    try {
                        await client.starBookmark(id);
                        results[id] = { success: true };
                    }
                    catch (error) {
                        results[id] = {
                            error: error instanceof Error ? error.message : 'Unknown error',
                        };
                    }
                });
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                total: bookmarkIds.length,
                                starred: Object.values(results).filter((r) => 'success' in r).length,
                                failed: Object.values(results).filter((r) => 'error' in r).length,
                                results,
                            }, null, 2),
                        },
                    ],
                };
            }
            case 'unstar_bookmarks_bulk': {
                const bookmarkIds = requireBookmarkIds(typedArgs, MAX_BULK_ITEMS);
                const results = {};
                await runLimited(bookmarkIds, MAX_CONCURRENCY, async (id) => {
                    try {
                        await client.unstarBookmark(id);
                        results[id] = { success: true };
                    }
                    catch (error) {
                        results[id] = {
                            error: error instanceof Error ? error.message : 'Unknown error',
                        };
                    }
                });
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                total: bookmarkIds.length,
                                unstarred: Object.values(results).filter((r) => 'success' in r).length,
                                failed: Object.values(results).filter((r) => 'error' in r).length,
                                results,
                            }, null, 2),
                        },
                    ],
                };
            }
            case 'archive_bookmarks_bulk': {
                const bookmarkIds = requireBookmarkIds(typedArgs, MAX_BULK_ITEMS);
                const results = {};
                await runLimited(bookmarkIds, MAX_CONCURRENCY, async (id) => {
                    try {
                        await client.archiveBookmark(id);
                        results[id] = { success: true };
                    }
                    catch (error) {
                        results[id] = {
                            error: error instanceof Error ? error.message : 'Unknown error',
                        };
                    }
                });
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                total: bookmarkIds.length,
                                archived: Object.values(results).filter((r) => 'success' in r).length,
                                failed: Object.values(results).filter((r) => 'error' in r).length,
                                results,
                            }, null, 2),
                        },
                    ],
                };
            }
            case 'unarchive_bookmarks_bulk': {
                const bookmarkIds = requireBookmarkIds(typedArgs, MAX_BULK_ITEMS);
                const results = {};
                await runLimited(bookmarkIds, MAX_CONCURRENCY, async (id) => {
                    try {
                        await client.unarchiveBookmark(id);
                        results[id] = { success: true };
                    }
                    catch (error) {
                        results[id] = {
                            error: error instanceof Error ? error.message : 'Unknown error',
                        };
                    }
                });
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                total: bookmarkIds.length,
                                unarchived: Object.values(results).filter((r) => 'success' in r).length,
                                failed: Object.values(results).filter((r) => 'error' in r).length,
                                results,
                            }, null, 2),
                        },
                    ],
                };
            }
            case 'update_read_progress_bulk': {
                const bookmarkIds = requireBookmarkIds(typedArgs, MAX_BULK_ITEMS);
                const progress = requireProgress(typedArgs);
                const results = {};
                await runLimited(bookmarkIds, MAX_CONCURRENCY, async (id) => {
                    try {
                        await client.updateReadProgress(id, progress);
                        results[id] = { success: true };
                    }
                    catch (error) {
                        results[id] = {
                            error: error instanceof Error ? error.message : 'Unknown error',
                        };
                    }
                });
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                total: bookmarkIds.length,
                                updated: Object.values(results).filter((r) => 'success' in r).length,
                                failed: Object.values(results).filter((r) => 'error' in r).length,
                                progress,
                                results,
                            }, null, 2),
                        },
                    ],
                };
            }
            case 'update_read_progress': {
                const progress = requireProgress(typedArgs);
                await client.updateReadProgress(requirePositiveInteger(typedArgs, 'bookmark_id'), progress);
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ success: true, progress }, null, 2),
                        },
                    ],
                };
            }
            case 'list_folders': {
                const folders = await client.listFolders();
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ folders }, null, 2),
                        },
                    ],
                };
            }
            case 'create_folder': {
                const folder = await client.addFolder(requireString(typedArgs, 'title', MAX_TITLE_LENGTH));
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ success: true, folder }, null, 2),
                        },
                    ],
                };
            }
            case 'delete_folder': {
                await client.deleteFolder(requirePositiveInteger(typedArgs, 'folder_id'));
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ success: true, message: 'Folder deleted' }),
                        },
                    ],
                };
            }
            case 'reorder_folders': {
                const folderOrderValue = typedArgs.folder_order;
                if (!Array.isArray(folderOrderValue) || folderOrderValue.length < 1 || folderOrderValue.length > MAX_BULK_ITEMS) {
                    throw new Error(`folder_order must contain 1 to ${MAX_BULK_ITEMS} entries`);
                }
                const folderOrder = folderOrderValue.map((item) => {
                    const itemArgs = getArguments(item);
                    return {
                        folder_id: requirePositiveInteger(itemArgs, 'folder_id'),
                        position: requirePositiveInteger(itemArgs, 'position'),
                    };
                });
                const folders = await client.reorderFolders(folderOrder);
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ success: true, folders }, null, 2),
                        },
                    ],
                };
            }
            case 'add_highlight': {
                const highlight = await client.addHighlight(requirePositiveInteger(typedArgs, 'bookmark_id'), requireString(typedArgs, 'text', MAX_HIGHLIGHT_TEXT_LENGTH), requirePositiveInteger(typedArgs, 'position'));
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ success: true, highlight }, null, 2),
                        },
                    ],
                };
            }
            case 'list_highlights': {
                const highlights = await client.listHighlights(requirePositiveInteger(typedArgs, 'bookmark_id'));
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ highlights }, null, 2),
                        },
                    ],
                };
            }
            case 'delete_highlight': {
                await client.deleteHighlight(requirePositiveInteger(typedArgs, 'highlight_id'));
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ success: true, message: 'Highlight deleted' }),
                        },
                    ],
                };
            }
            case 'search_bookmarks': {
                const bookmarks = await client.listBookmarks({
                    folder: optionalFolder(typedArgs, 'folder'),
                    limit: optionalListLimit(typedArgs),
                });
                // Simple client-side search (Instapaper API doesn't have built-in search)
                const query = requireString(typedArgs, 'query', MAX_QUERY_LENGTH).toLowerCase();
                const filtered = bookmarks.filter((b) => b.title.toLowerCase().includes(query) ||
                    b.url.toLowerCase().includes(query) ||
                    (b.description && b.description.toLowerCase().includes(query)));
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                query: typedArgs.query,
                                results: filtered.length,
                                bookmarks: summarizeBookmarks(filtered),
                            }, null, 2),
                        },
                    ],
                };
            }
            case 'get_article_content': {
                const content = truncateText(await client.getArticleText(requirePositiveInteger(typedArgs, 'bookmark_id')), MAX_ARTICLE_CONTENT_LENGTH);
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify(content, null, 2),
                        },
                    ],
                };
            }
            case 'get_articles_content_bulk': {
                const bookmarkIds = requireBookmarkIds(typedArgs, MAX_BULK_CONTENT_ITEMS);
                const results = {};
                await runLimited(bookmarkIds, MAX_CONCURRENCY, async (id) => {
                    try {
                        const content = truncateText(await client.getArticleText(id), MAX_ARTICLE_CONTENT_LENGTH);
                        results[id] = content;
                    }
                    catch (error) {
                        results[id] = {
                            error: error instanceof Error ? error.message : 'Unknown error',
                        };
                    }
                });
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                total: bookmarkIds.length,
                                fetched: Object.values(results).filter((r) => !('error' in r)).length,
                                failed: Object.values(results).filter((r) => 'error' in r).length,
                                articles: results,
                            }, null, 2),
                        },
                    ],
                };
            }
            default:
                throw new Error(`Unknown tool: ${name}`);
        }
    }
    catch (error) {
        return {
            content: [
                {
                    type: 'text',
                    text: JSON.stringify({
                        error: error instanceof Error ? error.message : 'Unknown error',
                    }),
                },
            ],
            isError: true,
        };
    }
});
/**
 * RESOURCES - Data Claude can read
 */
server.setRequestHandler(ListResourcesRequestSchema, async () => {
    const resources = [
        {
            uri: 'instapaper://bookmarks/unread',
            name: 'Unread Bookmarks',
            description: 'Unread article metadata in your Instapaper account',
            mimeType: 'application/json',
        },
        {
            uri: 'instapaper://bookmarks/starred',
            name: 'Starred Bookmarks',
            description: 'Starred article metadata',
            mimeType: 'application/json',
        },
        {
            uri: 'instapaper://folders',
            name: 'Folders',
            description: 'List of all folders',
            mimeType: 'application/json',
        },
    ];
    if (ENABLE_ARCHIVE_RESOURCE) {
        resources.splice(1, 0, {
            uri: 'instapaper://bookmarks/archive',
            name: 'Archived Bookmarks',
            description: 'Archived article metadata',
            mimeType: 'application/json',
        });
    }
    return {
        resources,
    };
});
server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    try {
        const uri = request.params.uri.toString();
        if (uri === 'instapaper://bookmarks/unread') {
            const bookmarks = await client.listBookmarks({ folder: 'unread' });
            return {
                contents: [
                    {
                        uri,
                        mimeType: 'application/json',
                        text: JSON.stringify(summarizeBookmarks(bookmarks), null, 2),
                    },
                ],
            };
        }
        if (uri === 'instapaper://bookmarks/archive') {
            if (!ENABLE_ARCHIVE_RESOURCE) {
                throw new Error('Archive resource is disabled');
            }
            const bookmarks = await client.listBookmarks({ folder: 'archive' });
            return {
                contents: [
                    {
                        uri,
                        mimeType: 'application/json',
                        text: JSON.stringify(summarizeBookmarks(bookmarks), null, 2),
                    },
                ],
            };
        }
        if (uri === 'instapaper://bookmarks/starred') {
            const bookmarks = await client.listBookmarks({ folder: 'starred' });
            return {
                contents: [
                    {
                        uri,
                        mimeType: 'application/json',
                        text: JSON.stringify(summarizeBookmarks(bookmarks), null, 2),
                    },
                ],
            };
        }
        if (uri === 'instapaper://folders') {
            const folders = await client.listFolders();
            return {
                contents: [
                    {
                        uri,
                        mimeType: 'application/json',
                        text: JSON.stringify(folders, null, 2),
                    },
                ],
            };
        }
        // Handle folder-specific resources: instapaper://folder/{folder_id}
        if (uri.startsWith('instapaper://folder/')) {
            const folderId = uri.split('/').pop();
            if (!folderId || !/^\d+$/.test(folderId)) {
                throw new Error('Folder resource requires a numeric folder ID');
            }
            const bookmarks = await client.listBookmarks({ folder: folderId });
            return {
                contents: [
                    {
                        uri,
                        mimeType: 'application/json',
                        text: JSON.stringify(summarizeBookmarks(bookmarks), null, 2),
                    },
                ],
            };
        }
        // Handle article text: instapaper://article/{bookmark_id}
        if (uri.startsWith('instapaper://article/')) {
            const bookmarkIdText = uri.split('/').pop();
            if (!bookmarkIdText || !/^\d+$/.test(bookmarkIdText)) {
                throw new Error('Article resource requires a numeric bookmark ID');
            }
            const bookmarkId = Number(bookmarkIdText);
            if (!Number.isSafeInteger(bookmarkId) || bookmarkId < 1) {
                throw new Error('Article resource requires a positive bookmark ID');
            }
            const text = truncateText(await client.getArticleText(bookmarkId), MAX_ARTICLE_CONTENT_LENGTH);
            return {
                contents: [
                    {
                        uri,
                        mimeType: 'application/json',
                        text: JSON.stringify(text, null, 2),
                    },
                ],
            };
        }
        throw new Error(`Unknown resource URI: ${uri}`);
    }
    catch (error) {
        throw new Error(`Failed to read resource: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
});
/**
 * PROMPTS - Reusable workflows
 */
server.setRequestHandler(ListPromptsRequestSchema, async () => {
    return {
        prompts: [
            {
                name: 'weekly_reading_digest',
                description: 'Generate a weekly digest of unread articles organized by topic',
            },
            {
                name: 'recommend_next_read',
                description: 'Suggest which article to read next based on interests and starred content',
            },
            {
                name: 'research_synthesis',
                description: 'Synthesize insights from articles on a specific topic',
                arguments: [
                    {
                        name: 'topic',
                        description: 'The research topic to synthesize',
                        required: true,
                    },
                ],
            },
            {
                name: 'organize_backlog',
                description: 'Suggest how to organize unread articles into folders',
            },
            {
                name: 'archive_candidates',
                description: 'Identify old unread articles that might be worth archiving',
            },
            {
                name: 'save_as_private_bookmark',
                description: 'Guidelines for saving content to private bookmarks (emails, notes, clipped text, etc.)',
            },
        ],
    };
});
server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const typedArgs = args;
    switch (name) {
        case 'weekly_reading_digest':
            return {
                messages: [
                    {
                        role: 'user',
                        content: {
                            type: 'text',
                            text: 'Please analyze my unread Instapaper articles and create a weekly reading digest. Group articles by topic, highlight the most important ones, and suggest a reading order.',
                        },
                    },
                ],
            };
        case 'recommend_next_read':
            return {
                messages: [
                    {
                        role: 'user',
                        content: {
                            type: 'text',
                            text: 'Based on my starred articles and reading history, recommend which unread article I should read next and explain why it would be valuable.',
                        },
                    },
                ],
            };
        case 'research_synthesis':
            if (!typedArgs?.topic) {
                throw new Error('Topic argument is required');
            }
            return {
                messages: [
                    {
                        role: 'user',
                        content: {
                            type: 'text',
                            text: `Please find all articles in my Instapaper related to "${typedArgs.topic}" and provide a comprehensive synthesis of the key insights, themes, and practical takeaways.`,
                        },
                    },
                ],
            };
        case 'organize_backlog':
            return {
                messages: [
                    {
                        role: 'user',
                        content: {
                            type: 'text',
                            text: 'Review my unread articles and suggest a folder organization system. Propose folder names and which articles should go in each folder.',
                        },
                    },
                ],
            };
        case 'archive_candidates':
            return {
                messages: [
                    {
                        role: 'user',
                        content: {
                            type: 'text',
                            text: 'Identify unread articles that are older than 3 months or seem less relevant now. Suggest which ones to archive and which to keep.',
                        },
                    },
                ],
            };
        case 'save_as_private_bookmark':
            return {
                messages: [
                    {
                        role: 'user',
                        content: {
                            type: 'text',
                            text: `You have access to the add_private_bookmark tool for saving content from LLMs and generated text to Instapaper.

WHEN TO USE add_private_bookmark:
- Saving AI-generated content (summaries, analyses, notes you create)
- Saving email subscriptions or newsletters (source: "email")
- Saving personal notes or research (source: "notebook")
- Saving Slack messages or team communications (source: "slack")
- Saving clipped text or snippets (source: "clipped-text")
- Saving any URL-less content you want to preserve

WHEN TO USE add_bookmark instead:
- Saving web articles or web pages (these have URLs)
- Saving content from websites
- Saving any content where you have an HTTP/HTTPS URL

KEY DIFFERENCES:
- add_bookmark: Requires a URL, for web content
- add_private_bookmark: No URL needed, for personal/generated content

BEST PRACTICES FOR LLM-GENERATED CONTENT:
1. When you create a summary, analysis, or generated text: Use add_private_bookmark to save it
2. Set source_label to something descriptive like "generated", "summary", "notes", "analysis"
3. Include a meaningful title that describes what was generated
4. Add a description explaining the context
5. This creates an archived record of your AI interactions

EXAMPLE USAGE:
If you've generated a research summary, save it with:
  - content: The full generated text/HTML
  - title: "Research Summary: [Topic]"
  - source_label: "generated" or "analysis"
  - description: "Generated by AI on [date] for [purpose]"

This helps you maintain a searchable archive of all your generated insights and analyses.`,
                        },
                    },
                ],
            };
        default:
            throw new Error(`Unknown prompt: ${name}`);
    }
});
/**
 * Start the server
 */
async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error('Instapaper MCP Server running on stdio');
    console.error('Authenticating with Instapaper...');
    try {
        await client.authenticate();
        console.error('Successfully authenticated with Instapaper');
    }
    catch (error) {
        console.error('Failed to authenticate:', error);
        process.exit(1);
    }
}
main().catch((error) => {
    console.error('Fatal error:', error);
    process.exit(1);
});
//# sourceMappingURL=index.js.map