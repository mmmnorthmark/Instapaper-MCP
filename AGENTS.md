# Project Memory

## Project Shape

- TypeScript MCP server for Instapaper.
- Source files live in `src/`; committed runtime output lives in `build/`.
- When changing source, run `npm run build` and commit the matching `build/` artifacts.
- The server loads `.env` relative to its installed `build/` directory so MCP clients can launch it from any working directory.
- The `origin` remote is the maintained fork; `upstream` is the source repository.

## Security Conventions

- Treat connected MCP clients as trusted because they can access the configured Instapaper account.
- Keep destructive delete tools disabled by default with `INSTAPAPER_ENABLE_DESTRUCTIVE_TOOLS=false`.
- Keep archive resource reads disabled by default with `INSTAPAPER_ENABLE_ARCHIVE_RESOURCE=false`.
- Preserve runtime validation for every MCP tool/resource argument; schemas are descriptive, not sufficient.
- Preserve server-side caps for bulk item count, article content length, private content length, and outbound concurrency.
- Do not return raw Instapaper API error bodies to MCP callers.
- Private bookmark uploads from common sensitive sources require explicit confirmation.

## Verification

- Run `npm run build` after code changes.
- Run `npm audit --omit=dev` after dependency changes.
- Use small, focused commits so security hardening can be reviewed as surgical PRs.
