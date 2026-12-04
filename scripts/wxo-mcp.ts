import { readFile } from 'node:fs/promises';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { parseCatalog, validator } from '../src/catalog.ts';
import { additionalBillingResult } from '../src/developer/billing.ts';
import { invoiceResult, policyResult } from '../src/developer/providers.ts';
import { createDiscoveryServer } from '../src/discovery.ts';
import { fail } from '../src/domain.ts';
import type { ApprovedTool, JsonObject } from '../src/domain.ts';

const versions = new Map([
  ['billing.lookup_invoice', '1.2'], ['billing.dispute_policy', '1.0'], ['billing.invoice_details', '1.0'],
  ['billing.list_invoices', '1.0'], ['billing.payment_history', '1.0'], ['billing.account_balance', '1.0'], ['billing.payment_terms', '1.0'],
]);

function execute(tool: ApprovedTool, args: Record<string, unknown>): JsonObject {
  if (!validator(tool.definition.inputSchema)(args)) fail('invalid_arguments');
  let result: JsonObject | undefined;
  switch (tool.id) {
    case 'billing.lookup_invoice':
      if (args.invoice_id === '123') result = invoiceResult(args.invoice_id);
      break;
    case 'billing.dispute_policy':
      result = policyResult();
      break;
    default:
      result = additionalBillingResult(tool.definition.name, args as JsonObject);
  }
  if (!result) fail('not_found');
  if (!validator(tool.definition.outputSchema)(result)) fail('invalid_result');
  return result;
}

try {
  const reviewed = parseCatalog(JSON.parse(await readFile(new URL('../catalog/reviewed.json', import.meta.url), 'utf8')));
  const catalog = { ...reviewed, tools: reviewed.tools.filter(tool => versions.get(tool.id) === tool.version) };
  // This fixed principal authorizes the synthetic demo only. WxO supplies agent access control.
  const server = createDiscoveryServer({ getCatalog: () => catalog, principal: 'alice', allowPrepare: false, execute });
  await server.connect(new StdioServerTransport());
} catch {
  console.error('Could not start the WxO billing MCP server.');
  process.exitCode = 1;
}
