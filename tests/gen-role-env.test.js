// The roster generator. Fixtures use example.com only — a real address must
// never enter this repo.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseServiceAccess, toEnvLines, toAllowlistLine } from '../scripts/gen-role-env.js';

const TFVARS = `
account_id = "example-account"

service_access = {
  Articles = {
    admin_emails      = ["Owner@Example.com"]
    read_write_emails = ["writer@example.com", "second@example.com"]
    read_only_emails  = ["reader@example.com"]
  }
  Books = {
    admin_emails      = ["books-owner@example.com"]
    read_write_emails = []
    read_only_emails  = []
  }
}
`;

test('extracts one service without bleeding into its neighbours', () => {
  const roles = parseServiceAccess(TFVARS, 'Articles');
  assert.deepEqual(roles.admin, ['owner@example.com']);
  assert.deepEqual(roles.writer, ['writer@example.com', 'second@example.com']);
  assert.deepEqual(roles.reader, ['reader@example.com']);
});

test('lowercases addresses so tier matching is case-insensitive', () => {
  assert.deepEqual(parseServiceAccess(TFVARS, 'Books').admin, ['books-owner@example.com']);
});

test('emits the three tier lines', () => {
  const lines = toEnvLines(parseServiceAccess(TFVARS, 'Articles')).split('\n');
  assert.deepEqual(lines, [
    'IDENTITY_ROLE_ADMIN_EMAILS=owner@example.com',
    'IDENTITY_ROLE_WRITER_EMAILS=writer@example.com,second@example.com',
    'IDENTITY_ROLE_READER_EMAILS=reader@example.com',
  ]);
});

test('the allowlist is exactly the union of the tiers', () => {
  // The rule that 403d a family member off books prod: a user in a tier but
  // missing from the allowlist is refused before RBAC ever runs.
  const roles = parseServiceAccess(TFVARS, 'Articles');
  const allowlist = toAllowlistLine(roles).split('=')[1].split(',');
  const union = [...new Set([...roles.admin, ...roles.writer, ...roles.reader])];
  assert.deepEqual(allowlist.sort(), union.sort());
  for (const tier of [roles.admin, roles.writer, roles.reader]) {
    for (const email of tier) assert.ok(allowlist.includes(email), `${email} missing`);
  }
});

test('an unknown service name is an error, not an empty roster', () => {
  // Silently emitting empty tiers would disable RBAC rather than fail.
  assert.throws(() => parseServiceAccess(TFVARS, 'Nonexistent'), /No "Nonexistent" entry/);
});

test('a tfvars with no service_access map is an error', () => {
  assert.throws(() => parseServiceAccess('foo = "bar"', 'Articles'), /No service_access map/);
});
