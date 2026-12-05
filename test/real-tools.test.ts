import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseCatalog } from '../src/catalog.ts';
import { createDiscoveryHandler } from '../src/discovery.ts';
import { developmentTemplate } from '../src/developer/config.ts';
import { createDeveloperHost } from '../src/developer/host.ts';
import { createToolManager } from '../src/tool-manager.ts';
import { httpTool, realRegistration } from '../src/utcp.ts';
import type { JsonObject, JsonSchema } from '../src/domain.ts';

const { createWebServer } = await import(new URL('../web/server.mjs', import.meta.url).href);
const reviewed = parseCatalog(JSON.parse(await readFile(new URL('../catalog/reviewed.json', import.meta.url), 'utf8')));
const empty = { type: 'object', properties: {}, additionalProperties: false };
const output = { type: 'object', additionalProperties: true };
const secret = 'test-only-api-key-never-export';

async function withRealTools(body: (context: Awaited<ReturnType<typeof realTools>>) => Promise<void>) {
  const context = await realTools();
  try { await body(context); } finally { await context.close(); }
}
async function realTools() {
  const directory = await mkdtemp(join(tmpdir(), 'real-utcp-tools-'));
  const tls = { cert: await readFile(process.env.TOOL_MANAGER_TEST_CERT!), key: await readFile(process.env.TOOL_MANAGER_TEST_KEY!) };
  const calls: Array<{ path: string; method: string; auth: string | undefined; key: string | undefined; requestId: string | undefined; body: unknown }> = [];
  let changed = false;
  let origin = '';
  const manual = () => ({ manual_version: '1.0', utcp_version: '1.0.1', tools: [{ name: 'remote.pay_invoice',
    description: changed ? 'Changed payment description.' : 'Pay a test invoice through a real HTTP call.',
    inputs: { type: 'object', properties: { invoice_id: { type: 'string' }, body: { type: 'object' }, dry_run: { type: 'boolean' }, 'X-Request-ID': { type: 'string' } },
      required: ['invoice_id', 'body', 'dry_run'] }, outputs: output,
    tool_call_template: { call_template_type: 'http', http_method: 'POST', url: `${origin}/invoices/{invoice_id}/pay`,
      body_field: 'body', header_fields: ['X-Request-ID'], content_type: 'application/json',
      auth: { auth_type: 'api_key', api_key: '${REAL_API_KEY}', var_name: 'X-API-Key', location: 'header' } },
  }, { name: 'unsupported', description: 'Unsupported protocol', inputs: empty, outputs: output,
    tool_call_template: { call_template_type: 'cli', commands: [] } }] });
  const provider = createServer(tls, async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    let data: unknown;
    const raw = Buffer.concat(chunks).toString();
    try { data = raw ? JSON.parse(raw) : undefined; } catch { data = raw; }
    calls.push({ path: request.url!, method: request.method!, auth: request.headers.authorization,
      key: request.headers['x-api-key'] as string | undefined, requestId: request.headers['x-request-id'] as string | undefined, body: data });
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/manual' || request.url === '/private-manual') {
      if (request.url === '/private-manual' && request.headers['x-api-key'] !== secret) { response.writeHead(401).end('{}'); return; }
      response.end(JSON.stringify(manual())); return;
    }
    if (request.url === '/redirect') { response.writeHead(307, { Location: `${origin}/sink` }).end('{}'); return; }
    if (request.url === '/leak') { response.end(JSON.stringify({ token: secret })); return; }
    if (request.url === '/failure') { response.writeHead(500).end('{}'); return; }
    response.end(JSON.stringify({ ok: true, received: data ?? null, authenticated: !!request.headers.authorization || !!request.headers['x-api-key'] }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerAddress = provider.address(); assert.ok(providerAddress && typeof providerAddress !== 'string');
  origin = `https://127.0.0.1:${providerAddress.port}`;
  const file = join(directory, 'registry.json');
  const manager = createToolManager(reviewed, file);
  const handler = createDiscoveryHandler({ getCatalog: manager.catalog, isExposed: manager.isExposed,
    principals: new Map([['alice-discovery-token', 'alice'], ['bob-discovery-token', 'bob']]) });
  const discovery = createServer(tls, async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    await handler.handle(request, response, chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined);
  });
  discovery.listen(0, '127.0.0.1');
  await once(discovery, 'listening');
  const address = discovery.address(); assert.ok(address && typeof address !== 'string');
  const config = { ...developmentTemplate(address.port, providerAddress.port), discoveryUrl: `https://127.0.0.1:${address.port}/discovery`,
    fixturesUrl: 'https://fixture.invalid', catalog: reviewed };
  const env = { TOOL_MANAGER_REGISTRY_FILE: file, TOOL_MANAGER_ALICE_TOKEN: 'alice-discovery-token',
    TOOL_MANAGER_BOB_TOKEN: 'bob-discovery-token', REAL_API_KEY: secret, REAL_BEARER: secret };
  const alice = createDeveloperHost(config, 'alice', env);
  const bob = createDeveloperHost(config, 'bob', env);
  const direct = (id: string, method: 'GET' | 'POST', path: string, authentication: unknown = { type: 'none' }, inputSchema: JsonSchema = empty) => manager.mutate({
    action: 'add-http', revision: manager.snapshot().revision, id, name: id, description: `Test ${id}`, method,
    url: origin + path, authentication, inputSchema, outputSchema: output, visibility: ['alice'],
  });
  return { directory, origin, calls, manager, env, direct, manual, changeManual: () => { changed = true; },
    async call(id: string, args: JsonObject = {}, caller = alice) {
      return caller.runtime.task(caller.caller, `real-tool-${Math.random()}`, async task => (await task.select(id, '1.0')).call(args));
    },
    async bobSearch() { return bob.runtime.task(bob.caller, 'bob-search', task => task.search('')); },
    bob,
    async reconnect() { await alice.runtime.reconnectProviders(alice.caller); },
    async close() {
      await Promise.all([alice.runtime.close(), bob.runtime.close()]);
      await handler.close();
      await Promise.all([provider, discovery].map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); })));
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test('real GET/POST tools execute through discovery with JSON, bearer/API-key/anonymous auth and caller visibility', async () => withRealTools(async c => {
  c.direct('external.submit', 'POST', '/submit', { type: 'bearer', env: 'REAL_BEARER' }, {
    type: 'object', properties: { invoice_id: { type: 'string' }, details: { type: 'object' } }, required: ['invoice_id', 'details'], additionalProperties: false,
  });
  const args = { invoice_id: 'INV-900', details: { amount: 4, lines: [{ name: 'demo', quantity: 2 }] } };
  assert.deepEqual((await c.call('external.submit', args)).received, args);
  assert.equal(c.calls.at(-1)?.method, 'POST');
  assert.equal(c.calls.at(-1)?.auth, `Bearer ${secret}`);
  assert.equal(c.calls.at(-1)?.key, undefined);
  assert.equal((await c.bobSearch()).some(tool => tool.id === 'external.submit'), false);
  await assert.rejects(c.call('external.submit', args, c.bob), { code: 'not_found' });
  c.direct('external.public', 'GET', '/public');
  assert.equal((await c.call('external.public')).authenticated, false);
  assert.equal(c.calls.at(-1)?.auth, undefined);
  c.direct('external.key', 'GET', '/key', { type: 'api_key', env: 'REAL_API_KEY', header: 'X-API-Key' });
  await c.call('external.key');
  assert.equal(c.calls.at(-1)?.key, secret);
  assert.equal(c.calls.at(-1)?.auth, undefined);
  const exported = JSON.stringify(c.manager.exportState());
  assert.equal(exported.includes(secret), false);
  assert.equal(exported.includes('REAL_API_KEY'), true);
  const snapshot = c.manager.snapshot();
  const key = snapshot.tools.find(tool => tool.id === 'external.key')!;
  c.manager.mutate({ action: 'remove', id: key.id, version: key.version, revision: snapshot.revision });
  assert.equal(c.manager.snapshot().endpoints.some(endpoint => endpoint.toolId === key.id), true);
  await assert.rejects(c.call(key.id), { code: 'approval_unavailable' });
  c.manager.mutate({ action: 'restore', id: key.id, version: key.version, revision: c.manager.snapshot().revision });
  assert.equal((await c.call(key.id)).ok, true);
}));

test('UTCP manual import previews without execution, pins definitions, and maps path, body, query and header arguments', async () => withRealTools(async c => {
  const preview = await c.manager.previewManual({ url: c.origin + '/manual', authentication: { type: 'none' } }, c.env);
  assert.equal(preview.tools.length, 1);
  assert.equal(preview.unsupported.length, 1);
  assert.ok(c.calls.every(call => call.method === 'GET' && call.path === '/manual'));
  const selected = preview.tools[0]!;
  assert.deepEqual(selected.authentication, { type: 'api_key', env: 'REAL_API_KEY', header: 'X-API-Key' });
  const registration = { action: 'add-manual', revision: c.manager.snapshot().revision, id: 'billing.real_payment', name: selected.name,
    url: c.origin + '/manual', authentication: { type: 'none' }, fingerprint: selected.fingerprint, visibility: ['alice'] };
  await c.manager.registerManual(registration, c.env);
  assert.equal(c.calls.filter(call => call.method === 'POST').length, 0);
  const payload = { amount: 4, items: ['demo'] };
  assert.deepEqual((await c.call(registration.id, { invoice_id: 'INV-900', body: payload, dry_run: true, 'X-Request-ID': 'request-1' })).received, payload);
  const executed = c.calls.at(-1)!;
  assert.equal(executed.path, '/invoices/INV-900/pay?dry_run=true');
  assert.equal(executed.requestId, 'request-1');
  assert.equal(executed.key, secret);
  c.changeManual();
  await assert.rejects(c.manager.registerManual({ ...registration, id: 'billing.changed', revision: c.manager.snapshot().revision }, c.env), error => (error as { status: number }).status === 409);
  c.manager.mutate({ action: 'disable', id: registration.id, version: '1.0', revision: c.manager.snapshot().revision });
  await assert.rejects(c.call(registration.id), { code: 'approval_unavailable' });
  c.manager.mutate({ action: 'enable', id: registration.id, version: '1.0', revision: c.manager.snapshot().revision });
  await c.reconnect();
  await assert.rejects(c.call(registration.id, { invoice_id: 'INV-900', body: {}, dry_run: true }), { code: 'definition_mismatch' });
}));


test('POST calls fail closed without retry, redirect, credential leaks or dispatch on invalid arguments', async () => withRealTools(async c => {
  c.direct('external.redirect', 'POST', '/redirect', { type: 'bearer', env: 'REAL_BEARER' });
  await assert.rejects(c.call('external.redirect'), { code: 'unsafe_destination' });
  assert.equal(c.calls.filter(call => call.path === '/redirect').length, 1);
  assert.equal(c.calls.some(call => call.path === '/sink'), false);
  c.direct('external.failure', 'POST', '/failure');
  await assert.rejects(c.call('external.failure'), { code: 'provider_unavailable' });
  assert.equal(c.calls.filter(call => call.path === '/failure').length, 1);
  c.direct('external.leak', 'GET', '/leak', { type: 'bearer', env: 'REAL_BEARER' });
  await assert.rejects(c.call('external.leak'), { code: 'invalid_result' });
  c.direct('external.missing', 'POST', '/missing', { type: 'api_key', env: 'NOT_CONFIGURED', header: 'X-API-Key' });
  await assert.rejects(c.call('external.missing'), { code: 'setup_required' });
  assert.equal(c.calls.some(call => call.path === '/missing'), false);
  const before = c.calls.length;
  await assert.rejects(c.call('external.failure', { unexpected: true }), { code: 'invalid_arguments' });
  assert.equal(c.calls.length, before);
}));

test('real tool validation rejects unsafe headers, undeclared body/path fields and unsupported methods', () => {
  const input = { action: 'add-http', revision: 0, id: 'real.test', name: 'test', description: 'A test', method: 'POST',
    url: 'https://api.example.test/items', inputSchema: empty, outputSchema: output, visibility: ['alice'], authentication: { type: 'none' } };
  assert.equal(httpTool(realRegistration.parse(input)).target.protocol, 'utcp');
  for (const invalid of [
    { ...input, url: 'http://api.example.test/items' }, { ...input, method: 'DELETE' },
    { ...input, authentication: { type: 'bearer', token: 'inline-secret' } },
    { ...input, authentication: { type: 'api_key', env: 'KEY', header: 'Host' } },
  ]) assert.equal(realRegistration.safeParse(invalid).success, false);
  for (const invalid of [{ ...input, bodyField: 'missing' }, { ...input, url: 'https://api.example.test/items/{missing}' }]) {
    assert.throws(() => httpTool(realRegistration.parse(invalid)), { code: 'invalid_catalog' });
  }
});

test('browser imports and registers real tools, rejects forged imports and never returns secret values', async () => withRealTools(async c => {
  const catalogFile = join(c.directory, 'catalog.json');
  const configFile = join(c.directory, 'development.json');
  await writeFile(catalogFile, JSON.stringify(reviewed));
  await writeFile(configFile, JSON.stringify({ catalogFile }));
  const { server } = await createWebServer({ ...c.env, TOOL_MANAGER_DEVELOPER_CONFIG: configFile });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const send = (path: string, value: unknown, source = origin) => fetch(origin + path, { method: 'POST', headers: { Origin: source, 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  try {
    const manualInput = { url: c.origin + '/private-manual', authentication: { type: 'api_key', env: 'REAL_API_KEY', header: 'X-API-Key' } };
    assert.equal((await send('/api/tools/manual', manualInput, 'https://other.invalid')).status, 403);
    assert.equal(c.calls.length, 0);
    const response = await send('/api/tools/manual', manualInput);
    assert.equal(response.status, 200);
    const preview = await response.json();
    assert.equal(JSON.stringify(preview).includes(secret), false);
    const selected = preview.tools[0];
    const registered = await send('/api/tools', { ...manualInput, action: 'add-manual', revision: 0,
      id: 'external.browser', name: selected.name, fingerprint: selected.fingerprint, visibility: ['alice'] });
    assert.equal(registered.status, 200);
    const snapshot = await registered.json();
    assert.equal(snapshot.tools.find((tool: { id: string }) => tool.id === 'external.browser').method, 'POST');
    assert.equal(JSON.stringify(snapshot).includes(secret), false);
    assert.equal((await send('/api/tools', { action: 'save-manual', registration: {}, revision: 1, id: 'forged' })).status, 400);
    const exportText = await fetch(origin + '/api/tools/export').then(result => result.text());
    assert.equal(exportText.includes(secret), false);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}));
