// The TOOL_RISK invariant: every tool the server actually registers is
// classified, and every row corresponds to a real tool.
//
// The tool list comes from a live MCP client over an in-memory transport, not
// a hand-maintained copy — a hand-maintained list drifts from mcp-server.ts
// silently, which is exactly the failure this test exists to catch.

import test from 'node:test';
import assert from 'node:assert/strict';
import { runInChild } from './helpers.js';

/** List tools in a child process so the destructive kill switch can be varied. */
function registeredToolNames({ destructive }) {
  const out = runInChild(
    `
    import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
    import { Client } from '@modelcontextprotocol/sdk/client/index.js';
    import { createMcpServer } from './build/mcp-server.js';

    const server = createMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'toolrisk-test', version: '0.0.0' });
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    console.log(JSON.stringify(tools.map((t) => t.name)));
    await client.close();
    `,
    { INSTAPAPER_ENABLE_DESTRUCTIVE_TOOLS: destructive ? 'true' : 'false' }
  );
  return JSON.parse(out.trim().split('\n').pop());
}

const { TOOL_RISK, UNKNOWN_TOOL_RISK, getToolRisk } = await import('../build/tools/toolRisk.js');

test('every registered tool is classified', () => {
  const registered = registeredToolNames({ destructive: true });
  assert.ok(registered.length > 0, 'expected the server to register tools');
  assert.deepEqual(
    registered.filter((name) => !(name in TOOL_RISK)),
    []
  );
});

test('no dead rows: every classified tool is registered', () => {
  const registered = new Set(registeredToolNames({ destructive: true }));
  assert.deepEqual(
    Object.keys(TOOL_RISK).filter((name) => !registered.has(name)),
    []
  );
});

test('readOnly implies reader and non-destructive', () => {
  const violations = Object.entries(TOOL_RISK)
    .filter(([, risk]) => risk.readOnly && (risk.role !== 'reader' || risk.destructive))
    .map(([name]) => name);
  assert.deepEqual(violations, []);
});

test('an unclassified tool denies rather than grants', () => {
  assert.equal(getToolRisk('some_tool_that_does_not_exist').role, 'admin');
  assert.equal(UNKNOWN_TOOL_RISK.role, 'admin');
  assert.equal(UNKNOWN_TOOL_RISK.destructive, true);
});

test('every destructive tool sits at admin, and only those', () => {
  const destructive = Object.entries(TOOL_RISK)
    .filter(([, risk]) => risk.destructive)
    .map(([name]) => name)
    .sort();
  assert.deepEqual(destructive, ['delete_bookmark', 'delete_folder', 'delete_highlight']);
  for (const name of destructive) {
    assert.equal(TOOL_RISK[name].role, 'admin', `${name} should require admin`);
  }
});

test('the destructive kill switch withholds exactly the three deletes', () => {
  const withSwitch = new Set(registeredToolNames({ destructive: true }));
  const withoutSwitch = new Set(registeredToolNames({ destructive: false }));

  const withheld = [...withSwitch].filter((name) => !withoutSwitch.has(name)).sort();
  assert.deepEqual(withheld, ['delete_bookmark', 'delete_folder', 'delete_highlight']);
});
