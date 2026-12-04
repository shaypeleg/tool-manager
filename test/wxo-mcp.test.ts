import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('WxO stdio billing server discovers and executes only exact approved synthetic tools', async () => {
  const client = new Client({ name: 'wxo-mcp-test', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL('../scripts/wxo-mcp.ts', import.meta.url))], stderr: 'pipe' });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name), ['search_tools', 'describe_tool', 'run_tool']);
    const search = await client.callTool({ name: 'search_tools', arguments: { query: 'dispute' } });
    assert.match(JSON.stringify(search.structuredContent), /billing\.dispute_policy/);
    assert.doesNotMatch(JSON.stringify(search.structuredContent), /billing\.restricted|fixture\.invalid/);
    const describe = (id: string) => client.callTool({ name: 'describe_tool', arguments: { id, version: '1.0' } });
    assert.match(JSON.stringify((await describe('billing.dispute_policy')).structuredContent), /"ok":true/);
    assert.equal((await describe('billing.restricted')).isError, true);
    const prepare = await client.callTool({ name: 'prepare_tool', arguments: { id: 'billing.dispute_policy', version: '1.0' } });
    assert.equal(prepare.isError, true);
    const run = (id: string, version: string, args: Record<string, unknown> = {}) => client.callTool({
      name: 'run_tool', arguments: { id, version, arguments: args },
    });
    assert.deepEqual((await run('billing.lookup_invoice', '1.2', { invoice_id: '123' })).structuredContent,
      { ok: true, principal: 'alice', value: { invoice_id: '123', amount_due: 125.5, currency: 'USD' } });
    assert.deepEqual((await run('billing.dispute_policy', '1.0')).structuredContent,
      { ok: true, principal: 'alice', value: { dispute_days: 30 } });
    for (const [id, args] of [
      ['billing.invoice_details', { invoice_id: '123' }],
      ['billing.payment_history', { invoice_id: '123' }],
      ['billing.list_invoices', { customer_id: '456' }],
      ['billing.account_balance', { customer_id: '456' }],
      ['billing.payment_terms', {}],
    ] as const) assert.match(JSON.stringify((await run(id, '1.0', args)).structuredContent), /"ok":true/);
    for (const [result, code] of [
      [await run('billing.restricted', '1.0'), 'not_found'],
      [await run('billing.lookup_invoice', '1.0', { invoice_id: '123' }), 'not_found'],
      [await run('billing.lookup_invoice', '1.2', { invoice_id: '999' }), 'not_found'],
      [await run('billing.lookup_invoice', '1.2', { invoice_id: 123 }), 'invalid_arguments'],
      [await run('billing.dispute_policy', '1.0', { endpoint: 'https://example.test/' }), 'invalid_arguments'],
    ] as const) {
      assert.equal(result.isError, true);
      assert.deepEqual(result.structuredContent, { ok: false, code });
    }
  } finally { await client.close(); }
});
