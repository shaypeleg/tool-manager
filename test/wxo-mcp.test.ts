import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('WxO stdio billing server only discovers approved tools and exposes UTCP metadata without execution', async () => {
  const client = new Client({ name: 'wxo-mcp-test', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL('../scripts/wxo-mcp.ts', import.meta.url))], stderr: 'pipe' });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name), ['search_tools', 'describe_tool', 'prepare_tool']);
    const search = await client.callTool({ name: 'search_tools', arguments: { query: 'dispute' } });
    assert.match(JSON.stringify(search.structuredContent), /billing\.dispute_policy/);
    assert.doesNotMatch(JSON.stringify(search.structuredContent), /billing\.restricted|fixture\.invalid/);
    const describe = (id: string) => client.callTool({ name: 'describe_tool', arguments: { id, version: '1.0' } });
    assert.match(JSON.stringify((await describe('billing.dispute_policy')).structuredContent), /"ok":true/);
    assert.equal((await describe('billing.restricted')).isError, true);
    const prepare = await client.callTool({ name: "prepare_tool", arguments: { id: "billing.lookup_invoice", version: "1.2" } });
    assert.match(JSON.stringify(prepare.structuredContent), /"protocol":"utcp"/);
    const run = await client.callTool({ name: "run_tool", arguments: { id: "billing.lookup_invoice", version: "1.2", arguments: { invoice_id: "123" } } });
    assert.equal(run.isError, true);

  } finally { await client.close(); }
});
