# Project Memory

## Project Shape

- TypeScript MCP server for Instapaper.
- Source files live in `src/`; committed runtime output lives in `build/`.
- **Two transports, one tool surface.** `src/mcp-server.ts` owns every tool,
  resource and prompt and exports `createMcpServer()`. `src/index.ts` is the
  stdio entry point (local installs, `bin`, `run.sh`); `src/http.ts` is the
  Cloud Run entry point (`npm start`, the Docker `ENTRYPOINT`). Importing
  `mcp-server.ts` must never start a listener or connect a transport — that is
  what makes the tool surface testable.
- `src/validation.ts` holds the runtime argument checks and response shaping.
  Keep testable logic there or in another importable module, never in an entry
  point.
- `src/auth/` and `src/storage/` come from the mcp-on-gcp pattern
  (`~/Dropbox/Code/mcp-on-gcp`). `identityJwtVerifier.ts`,
  `roleAuthz.ts` and `googleOAuthProvider.ts` are copied from
  `cellartracker-mcp-server`, which is the reference for the Express + raw MCP
  SDK framing. Do not edit them locally; per-app behavior belongs in the
  wiring layer (`src/http.ts`) or in the env.
- `src/tools/toolRisk.ts` classifies every tool. It drives both the RBAC gate
  and the MCP annotation hints, so a new tool is classified in exactly one
  place. An unclassified tool resolves to admin + destructive and is denied.
- When changing source, run `npm run build` and commit the matching `build/` artifacts.
- The server loads `.env` and `package.json` relative to its installed `build/`
  directory so MCP clients can launch it from any working directory.
- The `origin` remote is the maintained fork; `upstream` is the source repository.

## Security Conventions

- Treat connected MCP clients as trusted because they can access the configured Instapaper account.
- **One account, many callers.** The server holds a single set of Instapaper
  credentials. RBAC decides which callers may invoke which tools; it does not
  partition the data. Every authorized caller reads and writes the same
  library.
- `ALLOWED_GOOGLE_EMAILS` is the gate every HTTP user passes, not an admin
  trapdoor. It runs inside `verifyAccessToken`, before any role check, so an
  unlisted email 403s and RBAC never executes. It must equal the union of the
  three `IDENTITY_ROLE_*_EMAILS` tiers — generate both with
  `node scripts/gen-role-env.js`.
- Drive RBAC with the email tiers, not `IDENTITY_ROLE_*_GROUPS`. The MCP portal
  does not forward the Cloudflare Access JWT, so callers arrive with
  `groups: []` and group-only tiers deny everyone.
- Call the role gate unconditionally. `if (identity) { requireRole(...) }`
  fails open for every real caller; `requireRole` handles a null identity
  itself.
- On Cloud Run the OAuth stores must be Firestore-backed. At `min-instances=0`
  an in-memory store loses the portal's registration on every cold start.
- Keep destructive delete tools disabled by default with `INSTAPAPER_ENABLE_DESTRUCTIVE_TOOLS=false`.
- Keep archive resource reads disabled by default with `INSTAPAPER_ENABLE_ARCHIVE_RESOURCE=false`.
- Preserve runtime validation for every MCP tool/resource argument; schemas are descriptive, not sufficient.
- Preserve server-side caps for bulk item count, article content length, private content length, and outbound concurrency.
- Do not return raw Instapaper API error bodies to MCP callers.
- Private bookmark uploads from common sensitive sources require explicit confirmation.

## Verification

- Run `npm test` after code changes. It builds first, then runs `node --test`
  against `tests/*.test.js`; the suite exercises `build/`, so a stale build
  would otherwise send tests at the real Instapaper API.
- Tests run against a stub API on localhost (`tests/helpers.js`), or avoid the
  network entirely by choosing arguments that fail validation first. Never
  point a test at the live service.
- Tests that need a different module-load environment spawn a child process
  (`runInChild` in `tests/helpers.js`); several modules read env at import.
- Run `npm run build` after code changes.
- Run `npm audit --omit=dev` after dependency changes.
- Use small, focused commits so security hardening can be reviewed as surgical PRs.
