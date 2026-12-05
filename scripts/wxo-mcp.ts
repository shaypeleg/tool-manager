import { readFile } from 'node:fs/promises';
import { existsSync, watchFile, unwatchFile } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { parseCatalog } from '../src/catalog.ts';
import { createDiscoveryServer } from '../src/discovery.ts';
import { createToolManager, registryFile } from '../src/tool-manager.ts';

const versions = new Map([
  ['billing.lookup_invoice', '1.2'], ['billing.dispute_policy', '1.0'], ['billing.invoice_details', '1.0'],
  ['billing.list_invoices', '1.0'], ['billing.payment_history', '1.0'], ['billing.account_balance', '1.0'], ['billing.payment_terms', '1.0'],
]);

try {
  const reviewed = parseCatalog(JSON.parse(await readFile(new URL('../catalog/reviewed.json', import.meta.url), 'utf8')));
  const catalog = { ...reviewed, tools: reviewed.tools.filter(tool => versions.get(tool.id) === tool.version) };
  const bundledRegistry = new URL('../catalog/tool-manager.json', import.meta.url);
  const registry = process.env.TOOL_MANAGER_REGISTRY_FILE
    ?? (existsSync(bundledRegistry) ? fileURLToPath(bundledRegistry) : registryFile());
  const manager = createToolManager(catalog, registry);
  // This fixed principal authorizes the synthetic demo only. WxO supplies agent access control.
  const server = createDiscoveryServer({ getCatalog: () => manager.catalog(), isExposed: manager.isExposed,
    principal: 'alice' });
  const changed = () => { void server.sendToolListChanged().catch(() => {}); };
  server.onclose = () => unwatchFile(registry, changed);
  await server.connect(new StdioServerTransport());
  watchFile(registry, { interval: 250, persistent: false }, changed);
} catch {
  console.error('Could not start the WxO billing MCP server.');
  process.exitCode = 1;
}
