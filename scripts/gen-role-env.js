#!/usr/bin/env node
/**
 * Generate the IDENTITY_ROLE_*_EMAILS lines from a terraform.tfvars, so that
 * one gitignored file stays the single authored roster for both the
 * Cloudflare Access groups and this server's email tiers.
 *
 * Reads the `service_access` map and pulls one service's three lists:
 *
 *   service_access = {
 *     Articles = {
 *       admin_emails      = ["you@example.com"]
 *       read_write_emails = ["someone@example.com"]
 *       read_only_emails  = ["someone-else@example.com"]
 *     }
 *   }
 *
 * Usage:
 *   node scripts/gen-role-env.js /path/to/terraform.tfvars [ServiceName]
 *
 * Output goes to stdout as three KEY=value lines, ready to paste into
 * EXTRA_ENV in the deploy repo's .deploy.<env>.local.
 *
 * NEVER redirect this into a file inside a repo, a commit, or a task. The
 * roster is the one thing that must not be written down anywhere but the
 * tfvars. Note the delimiter when applying it: rosters contain commas, so
 * `gcloud run services update --update-env-vars "^;^KEY=a,b;KEY2=c"`.
 *
 * The plain-JS port of mcp-on-gcp/templates/app-repo/scripts/gen-role-env.ts;
 * this repo has no tsx, and a roster tool should need no toolchain.
 */

import { readFileSync } from 'node:fs';

function extractList(block, key) {
  const match = block.match(new RegExp(`${key}\\s*=\\s*\\[([^\\]]*)\\]`));
  if (!match) return [];
  return [...match[1].matchAll(/"([^"]+)"/g)]
    .map((entry) => entry[1].trim().toLowerCase())
    .filter((email) => email.length > 0);
}

/** Pull one service's block out of the service_access map. */
export function parseServiceAccess(tfvars, service) {
  const serviceAccess = tfvars.match(/service_access\s*=\s*\{([\s\S]*)/);
  if (!serviceAccess) {
    throw new Error('No service_access map found in the tfvars file');
  }
  const block = serviceAccess[1].match(new RegExp(`${service}\\s*=\\s*\\{([^}]*)\\}`));
  if (!block) {
    throw new Error(`No "${service}" entry found under service_access`);
  }
  return {
    admin: extractList(block[1], 'admin_emails'),
    writer: extractList(block[1], 'read_write_emails'),
    reader: extractList(block[1], 'read_only_emails'),
  };
}

export function toEnvLines(roles) {
  return [
    `IDENTITY_ROLE_ADMIN_EMAILS=${roles.admin.join(',')}`,
    `IDENTITY_ROLE_WRITER_EMAILS=${roles.writer.join(',')}`,
    `IDENTITY_ROLE_READER_EMAILS=${roles.reader.join(',')}`,
  ].join('\n');
}

/**
 * ALLOWED_GOOGLE_EMAILS must equal the union of the three tiers: it gates
 * who may connect at all, and it runs before RBAC. Emitting it here removes
 * the chance of assembling it by hand and leaving someone out.
 */
export function toAllowlistLine(roles) {
  const union = [...new Set([...roles.admin, ...roles.writer, ...roles.reader])];
  return `ALLOWED_GOOGLE_EMAILS=${union.join(',')}`;
}

const invokedDirectly = process.argv[1]?.endsWith('gen-role-env.js');
if (invokedDirectly) {
  const [tfvarsPath, service = 'Articles'] = process.argv.slice(2);
  if (!tfvarsPath) {
    console.error('Usage: node scripts/gen-role-env.js <terraform.tfvars> [ServiceName]');
    process.exit(1);
  }
  const roles = parseServiceAccess(readFileSync(tfvarsPath, 'utf8'), service);
  console.log(toEnvLines(roles));
  console.log(toAllowlistLine(roles));
}
