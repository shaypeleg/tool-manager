import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseCatalog } from '../src/catalog.ts';
import { createToolManager } from '../src/tool-manager.ts';
import { httpTool, parseManualTool } from '../src/utcp.ts';

const { createWebServer } = await import(new URL('../web/server.mjs', import.meta.url).href);
const reviewed = parseCatalog(JSON.parse(await readFile(new URL('../catalog/reviewed.json', import.meta.url), 'utf8')));
const empty = { type: 'object', properties: {}, additionalProperties: false };
async function workspace(body: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'manual-download-'));
  try { await body(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}

test('a saved manual downloads for enabled, disabled and removed tools without changing registration state', async () => workspace(async directory => {
  const manager = createToolManager(reviewed, join(directory, 'registry.json'));
  const selection = { id: 'billing.lookup_invoice', version: '1.2' };
  const original = reviewed.tools.find(tool => tool.id === selection.id)!;
  const manual = manager.exportManual(selection);
  assert.equal(manual.manual_version, '1.0.0');
  assert.equal(manual.utcp_version, '1.0.1');
  assert.equal(manual.tools.length, 1);
  assert.deepEqual(parseManualTool(manual.tools[0]).definition, original.definition);
  if (original.target.protocol !== 'utcp') assert.fail('expected UTCP');
  assert.deepEqual(parseManualTool(manual.tools[0]).template, original.target.callTemplate);
  assert.equal(manager.snapshot().revision, 0);
  for (const action of ['disable', 'remove']) {
    manager.mutate({ action, ...selection, revision: manager.snapshot().revision });
    const state = manager.exportState();
    assert.deepEqual(manager.exportManual(selection), manual);
    assert.deepEqual(manager.exportState(), state);
  }
  assert.throws(() => manager.exportManual({ ...selection, version: 'missing' }), { status: 404 });
  assert.throws(() => manager.exportManual({ ...selection, id: '../file' }), { status: 400 });
  assert.throws(() => manager.exportManual({ ...selection, url: 'https://unexpected.invalid' }), { status: 400 });
}));

test('direct endpoint manuals preserve argument schemas and body mapping with credential references only', async () => workspace(async directory => {
  const manager = createToolManager(reviewed, join(directory, 'registry.json'));
  for (const [index, authentication] of [
    { type: 'none' as const },
    { type: 'bearer' as const, env: 'PAYMENTS_TOKEN' },
    { type: 'api_key' as const, env: 'PAYMENTS_API_KEY', header: 'X-API-Key' },
  ].entries()) {
    const id = `external.download_${index}`;
    manager.mutate({ action: 'add-http', revision: manager.snapshot().revision, id, name: id,
      description: 'Submit a payment payload', method: 'POST', url: 'https://provider.example.test/invoices/{invoice_id}',
      inputSchema: { type: 'object', properties: { invoice_id: { type: 'string' }, payment: { type: 'object' } },
        required: ['invoice_id', 'payment'], additionalProperties: false }, outputSchema: empty,
      bodyField: 'payment', visibility: ['alice'], authentication });
    const manual = manager.exportManual({ id, version: '1.0' });
    const tool = parseManualTool(manual.tools[0]);
    assert.equal(tool.template.http_method, 'POST');
    assert.equal(tool.template.body_field, 'payment');
    assert.equal(tool.template.url, 'https://provider.example.test/invoices/{invoice_id}');
    assert.deepEqual(tool.definition.inputSchema.required, ['invoice_id', 'payment']);
    assert.deepEqual(tool.definition.outputSchema, empty);
    assert.deepEqual(tool.template.auth, authentication.type === 'none' ? undefined : { auth_type: 'api_key', location: 'header',
      var_name: authentication.type === 'bearer' ? 'Authorization' : 'X-API-Key',
      api_key: authentication.type === 'bearer' ? 'Bearer ${PAYMENTS_TOKEN}' : '${PAYMENTS_API_KEY}' });
  }
}));

test('an imported tool manual retains the saved reviewed template rather than fetching updated provider data', async () => workspace(async directory => {
  const manager = createToolManager(reviewed, join(directory, 'registry.json'));
  const tool = httpTool({ action: 'add-http', revision: 0, id: 'external.imported', name: 'imported_call',
    description: 'A reviewed imported tool', method: 'GET', url: 'https://provider.example.test/resource',
    inputSchema: { type: 'object', properties: { 'X-Request-ID': { type: 'string' } }, additionalProperties: false },
    outputSchema: empty, visibility: ['alice'], authentication: { type: 'api_key', env: 'PROVIDER_API_KEY', header: 'X-API-Key' } });
  if (tool.target.protocol !== 'utcp') assert.fail('expected UTCP');
  tool.target.manual = 'https://provider.example.test/private-manual';
  tool.target.callTemplate.headers = { 'X-API-Version': '2026-12' };
  tool.target.callTemplate.header_fields = ['X-Request-ID'];
  manager.mutate({ action: 'save-manual', revision: 0, id: tool.id, registration: tool });
  const manual = manager.exportManual({ id: tool.id, version: tool.version });
  assert.equal(manual.tools[0]?.tool_call_template.headers?.['X-API-Version'], '2026-12');
  assert.deepEqual(manual.tools[0]?.tool_call_template.header_fields, ['X-Request-ID']);
  assert.equal(manual.tools[0]?.tool_call_template.auth?.api_key, '${PROVIDER_API_KEY}');
  assert.ok(!JSON.stringify(manual).includes('private-manual'));
}));

test('the download endpoint sends a JSON attachment with safe names and validates tool identity without credentials', async () => workspace(async directory => {
  const env = { TOOL_MANAGER_REGISTRY_FILE: join(directory, 'registry.json'), TOOL_MANAGER_DEVELOPER_CONFIG: join(directory, 'missing.json'),
    PAYMENTS_TOKEN: 'fixture-secret-must-not-be-downloaded' };
  const manager = createToolManager(reviewed, env.TOOL_MANAGER_REGISTRY_FILE);
  manager.mutate({ action: 'add-http', revision: 0, id: 'external.payment', name: 'payment', description: 'Saved endpoint definition',
    url: 'https://provider.example.test/payment', method: 'POST', inputSchema: empty, outputSchema: empty,
    authentication: { type: 'bearer', env: 'PAYMENTS_TOKEN' }, visibility: ['alice'] });
  const { server } = await createWebServer(env);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const route = '/api/tools/manual/download';
  try {
    const response = await fetch(`${origin}${route}?id=external.payment&version=1.0`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Disposition'), 'attachment; filename="external.payment-1.0.utcp.json"');
    assert.match(response.headers.get('Content-Type')!, /^application\/json/);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const content = await response.text();
    assert.ok(!content.includes(env.PAYMENTS_TOKEN));
    assert.equal(JSON.parse(content).tools[0].tool_call_template.auth.api_key, 'Bearer ${PAYMENTS_TOKEN}');
    assert.equal(manager.snapshot().revision, 1);
    for (const query of ['', '?id=external.payment', '?id=external.payment&version=1.0&id=other', '?id=../file&version=1.0', '?id=external.payment&version=1.0&url=https://unexpected.invalid']) {
      assert.equal((await fetch(`${origin}${route}${query}`)).status, 400);
    }
    assert.equal((await fetch(`${origin}${route}?id=external.payment&version=missing`)).status, 404);
    assert.equal((await fetch(`${origin}${route}?id=external.payment&version=1.0`, { method: 'POST' })).status, 405);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}));
