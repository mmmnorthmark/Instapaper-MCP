import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const projectRoot = new URL('../', import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('package.json', projectRoot), 'utf8'));

test('the version advertised to MCP clients is resolvable from the build output', () => {
  // build/mcp-server.js reads ../package.json at runtime. Anchor the same
  // lookup here so a change to outDir or packaging that breaks the path is
  // caught.
  const resolved = JSON.parse(
    readFileSync(new URL('../package.json', new URL('build/mcp-server.js', projectRoot)), 'utf8')
  );
  assert.equal(resolved.version, pkg.version);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/, 'version should be semver');
});

test('the server version is not hardcoded', () => {
  const source = readFileSync(new URL('src/mcp-server.ts', projectRoot), 'utf8');
  const serverInfo = source.match(/name: 'instapaper-mcp-server',\s*\n\s*version: ([^,]+),/);

  assert.ok(serverInfo, 'server metadata block should be present');
  assert.equal(
    serverInfo[1],
    'packageJson.version',
    'version must be read from package.json, not written as a literal'
  );
});
