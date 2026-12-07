import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { parseCatalog } from '../src/catalog.ts';
import { createToolManager, ToolManagerError } from '../src/tool-manager.ts';
import { completeNode, launcher, withDevelopment } from './developer-test-utils.ts';

const { createWebServer } = await import(new URL('../web/server.mjs', import.meta.url).href);
const reviewed = parseCatalog(JSON.parse(await readFile(new URL('../catalog/reviewed.json', import.meta.url), 'utf8')));

test('UTCP registry persists enable, disable, remove and restore without changing MCP approvals or endpoint definitions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tool-registry-'));
  const file = join(directory, 'registry.json');
  try {
    const manager = createToolManager(reviewed, file);
    const initial = manager.snapshot();
    assert.equal(initial.tools.length, 6);
    assert.equal(initial.endpoints.length, 8);
    assert.equal(initial.tools.some(tool => tool.name === 'check_date'), false);
    let revision = 0;
    const change = (action: string) => manager.mutate({ action, id: 'billing.lookup_invoice', version: '1.2', revision: revision++ });
    change('disable');
    assert.equal(manager.catalog().tools.find(tool => tool.id === 'billing.lookup_invoice')?.status, 'retired');
    assert.deepEqual(manager.catalog().tools.filter(tool => tool.target.protocol === 'mcp'), reviewed.tools.filter(tool => tool.target.protocol === 'mcp'));
    assert.throws(() => manager.mutate({ action: 'enable', id: 'billing.lookup_invoice', version: '1.2', revision: 0 }), error => error instanceof ToolManagerError && error.status === 409);
    change('enable');
    change('remove');
    assert.equal(manager.catalog().tools.some(tool => tool.id === 'billing.lookup_invoice'), false);
    assert.deepEqual(manager.snapshot().endpoints, initial.endpoints);
    assert.equal(createToolManager(reviewed, file).snapshot().tools.find(tool => tool.id === 'billing.lookup_invoice')?.state, 'removed');
    change('restore');
    assert.equal(manager.catalog().tools.find(tool => tool.id === 'billing.lookup_invoice')?.status, 'approved');
    manager.mutate({ action: 'add', endpoint: 'check_date', id: 'utility.today', revision: revision++ });
    const added = createToolManager(reviewed, file).catalog().tools.find(tool => tool.id === 'utility.today');
    assert.equal(added?.target.protocol, 'utcp');
    assert.equal(added?.definition.name, 'check_date');
    assert.throws(() => manager.mutate({ action: 'add', endpoint: 'pay_invoice', id: 'utility.today', revision }), error => error instanceof ToolManagerError && error.status === 409);
    assert.throws(() => manager.mutate({ action: 'remove', id: 'billing.dispute_policy', version: '1.0', revision }), error => error instanceof ToolManagerError && error.status === 404);
    assert.throws(() => manager.mutate({ action: 'add', endpoint: 'arbitrary', id: 'utility.new', revision }), error => error instanceof ToolManagerError && error.status === 400);
    const legacyFile = join(directory, 'legacy.json');
    const legacy = { ...reviewed, tools: reviewed.tools.filter(tool => tool.id !== 'billing.invoice_details') };
    createToolManager(legacy, legacyFile).mutate({ action: 'add', endpoint: 'invoice_details', id: 'billing.invoice_details', revision: 0 });
    assert.equal(createToolManager(reviewed, legacyFile).catalog().tools.filter(tool => tool.id === 'billing.invoice_details').length, 1);
    await writeFile(file, '{broken');
    assert.throws(() => manager.catalog(), error => error instanceof ToolManagerError && error.status === 503);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('browser API validates changes, rejects foreign origins and stale saves, and reloads persisted registrations', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tool-registry-web-'));
  const env = { TOOL_MANAGER_REGISTRY_FILE: join(directory, 'registry.json'), TOOL_MANAGER_DEVELOPER_CONFIG: join(directory, 'missing.json') };
  const { server } = await createWebServer(env);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const send = (body: unknown, source = origin) => fetch(`${origin}/api/tools`, { method: 'POST', headers: { Origin: source, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    for (const path of ['/tools', '/tools.css', '/tools.js']) assert.equal((await fetch(`${origin}${path}`)).status, 200);
    const initial = await fetch(`${origin}/api/tools`).then(response => response.json());
    const addition = { action: 'add', endpoint: 'check_date', id: 'utility.check_date', revision: initial.revision };
    assert.equal((await send(addition, 'https://other.invalid')).status, 403);
    assert.equal((await send({ ...addition, id: '<script>alert(1)</script>' })).status, 400);
    assert.equal((await send({ ...addition, inputSchema: {} })).status, 400);
    assert.equal((await send(addition)).status, 200);
    assert.equal((await send(addition)).status, 409);
    const saved = createToolManager(reviewed, env.TOOL_MANAGER_REGISTRY_FILE).snapshot();
    assert.equal(saved.tools.find(tool => tool.id === addition.id)?.state, 'enabled');
    const updated = await fetch(`${origin}/api/tools`).then(response => response.json());
    assert.equal(updated.revision, initial.revision + 1);
    const exported = await fetch(`${origin}/api/tools/export`).then(response => response.json());
    assert.deepEqual(exported.changes, [{ id: addition.id, version: '1.0', endpoint: 'check_date', state: 'enabled' }]);
    assert.equal((await fetch(`${origin}/api/tools`, { method: 'DELETE' })).status, 405);
    assert.equal((await fetch(`${origin}/api/tools`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: 'x'.repeat(140_000) })).status, 413);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('unavailable UTCP management does not prevent the existing browser chat from starting', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tool-registry-unavailable-'));
  await writeFile(join(directory, 'config.json'), JSON.stringify({ catalogFile: 'catalog.json' }));
  await writeFile(join(directory, 'catalog.json'), JSON.stringify({ revision: 1, tools: [] }));
  const { server } = await createWebServer({ TOOL_MANAGER_DEVELOPER_CONFIG: join(directory, 'config.json') });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${origin}/api/tools`)).status, 503);
    const response = await fetch(`${origin}/api/chat`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'Invoice 123' }) });
    assert.equal(response.status, 200);
    assert.match((await response.json()).answer, /125\.50/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('running discovery changes immediately while removed fixture endpoints still respond; new UTCP tools execute with resource permissions', async () => withDevelopment(async context => {
  await context.start('discovery');
  await context.start('fixtures');
  const manager = createToolManager(parseCatalog(JSON.parse(await readFile(join(context.directory, '.local/catalog.json'), 'utf8'))), join(context.directory, '.local/tool-manager.json'));
  let revision = 0;
  const inspect = async () => {
    const result = await completeNode(context.directory, context.cli('inspect', ['--caller', 'alice', '--json']));
    assert.equal(result.code, 0, result.stderr);
    return JSON.parse(result.stdout).tools as Array<{ id: string }>;
  };
  manager.mutate({ action: 'disable', id: 'billing.lookup_invoice', version: '1.2', revision: revision++ });
  assert.equal((await inspect()).some(tool => tool.id === 'billing.lookup_invoice'), false);
  manager.mutate({ action: 'remove', id: 'billing.lookup_invoice', version: '1.2', revision: revision++ });
  const headers = { authorization: `Bearer ${context.env.TOOL_MANAGER_PROVIDER_TOKEN}` };
  assert.equal((await context.request('fixtures', '/invoices/123', { headers })).status, 200);
  assert.equal((await context.request('fixtures', '/date', { headers })).status, 200);
  assert.equal((await context.request('fixtures', '/invoices/123/pay', { headers })).status, 200);
  manager.mutate({ action: 'restore', id: 'billing.lookup_invoice', version: '1.2', revision: revision++ });
  assert.equal((await inspect()).some(tool => tool.id === 'billing.lookup_invoice'), true);
  manager.mutate({ action: 'add', endpoint: 'check_date', id: 'utility.today', revision: revision++ });
  manager.mutate({ action: 'add', endpoint: 'pay_invoice', id: 'billing.make_payment', revision: revision++ });
  assert.equal((await inspect()).some(tool => tool.id === 'utility.today'), true);
  const script = `
    const { readDeveloperConfig } = await import(${JSON.stringify(new URL('../src/developer/config.ts', import.meta.url).href)});
    const { createDeveloperHost } = await import(${JSON.stringify(new URL('../src/developer/host.ts', import.meta.url).href)});
    const config = await readDeveloperConfig();
    const { runtime, caller } = createDeveloperHost(config, process.argv[1], process.env);
    if (process.argv[4] === 'cycle') {
      const { createToolManager } = await import(${JSON.stringify(new URL('../src/tool-manager.ts', import.meta.url).href)});
      const manager = createToolManager(config.catalog);
      const invoke = () => runtime.task(caller, 'cycle-' + Date.now(), async task => (await task.select(process.argv[2], '1.0')).call({}));
      const change = action => manager.mutate({ action, id: process.argv[2], version: '1.0', revision: manager.snapshot().revision });
      try {
        const before = await invoke();
        change('disable');
        let during;
        try { await invoke(); } catch(error) { during = error.code; }
        change('enable');
        const enabled = await invoke();
        change('remove');
        let removed;
        try { await invoke(); } catch(error) { removed = error.code; }
        change('restore');
        console.log(JSON.stringify({ before, during, enabled, removed, restored: await invoke() }));
      } finally { await runtime.close(); }
    } else {
    try { console.log(JSON.stringify(await runtime.task(caller, 'registry-test', async task => {
      const selected = await task.select(process.argv[2], '1.0');
      return selected.call(JSON.parse(process.argv[3]));
    }))); } catch(error) { console.log(JSON.stringify({ error: error.code })); } finally { await runtime.close(); }
    }
  `;
  const call = async (caller: string, id: string, args = {}, cycle = false) => {
    const result = await completeNode(context.directory, [`--env-file-if-exists=${context.envFile}`, launcher, '--input-type=module', '-e', script, caller, id, JSON.stringify(args), cycle ? 'cycle' : 'once']);
    assert.equal(result.code, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal((await call('alice', 'utility.today')).timezone, 'UTC');
  assert.equal((await call('alice', 'billing.make_payment', { invoice_id: '123' })).simulated, true);
  assert.deepEqual(await call('bob', 'billing.make_payment', { invoice_id: '123' }), { error: 'denied' });
  assert.deepEqual(await call('alice', 'billing.make_payment', { invoice_id: '999' }), { error: 'denied' });
  const cycle = await call('alice', 'utility.today', {}, true);
  assert.equal(cycle.before.timezone, 'UTC');
  assert.equal(cycle.during, 'denied');
  assert.equal(cycle.enabled.timezone, 'UTC');
  assert.equal(cycle.removed, 'denied');
  assert.equal(cycle.restored.timezone, 'UTC');
}));

test('WxO stdio discovery uses a bundled registry and describes a registered endpoint without execution', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tool-registry-stdio-'));
  await mkdir(join(directory, 'scripts'));
  await mkdir(join(directory, 'catalog'));
  await cp(new URL('../src', import.meta.url), join(directory, 'src'), { recursive: true });
  await cp(new URL('../scripts/wxo-mcp.ts', import.meta.url), join(directory, 'scripts/wxo-mcp.ts'));
  await writeFile(join(directory, 'catalog/reviewed.json'), JSON.stringify(reviewed));
  await writeFile(join(directory, 'package.json'), '{"type":"module"}');
  await symlink(new URL('../node_modules', import.meta.url).pathname, join(directory, 'node_modules'), 'dir');
  const file = join(directory, 'catalog/tool-manager.json');
  const manager = createToolManager(reviewed, file);
  manager.mutate({ action: 'add', endpoint: 'pay_invoice', id: 'billing.make_payment', revision: 0 });
  const client = new Client({ name: 'registry-test', version: '1.0' });
  let changes = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { changes++; });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [join(directory, 'scripts/wxo-mcp.ts')],
    env: { PATH: process.env.PATH! }, stderr: 'pipe' });
  try {
    await client.connect(transport);
    const describe = () => client.callTool({ name: 'describe_tool', arguments: { id: 'billing.make_payment', version: '1.0' } });
    assert.match(JSON.stringify((await describe()).structuredContent), /"invoice_id"/);
    manager.mutate({ action: 'disable', id: 'billing.make_payment', version: '1.0', revision: 1 });
    for (let attempt = 0; attempt < 100 && changes === 0; attempt++) await delay(20);
    assert.ok(changes > 0, 'registry changes must notify the connected stdio client');
    assert.equal((await describe()).isError, true);
    const search = await client.callTool({ name: 'search_tools', arguments: { query: '' } });
    assert.doesNotMatch(JSON.stringify(search.structuredContent), /billing.make_payment/);
  } finally { await client.close(); await rm(directory, { recursive: true, force: true }); }
});
