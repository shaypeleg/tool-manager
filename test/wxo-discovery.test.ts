import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { developmentTemplate } from '../src/developer/config.ts';
import { createDeveloperHost } from '../src/developer/host.ts';
import { publicCandidate } from '../src/domain.ts';
import { createToolManager } from '../src/tool-manager.ts';
import { startFixture } from './fixture.ts';
import { scriptedModel } from './scripted-model.ts';

const { wxoDiscoveryOptions } = await import(new URL('../web/wxo-discovery.mjs', import.meta.url).href);
const { createRuntimeAgentClient } = await import(new URL('../web/runtime-agent.mjs', import.meta.url).href);
const names = ['search', 'describe', 'prepare'];
const id = 'billing.lookup_invoice';
const version = '1.2';

async function withBridge(body: (context: any) => Promise<void>) {
  const fixture = await startFixture();
  const directory = await mkdtemp(join(tmpdir(), 'wxo-discovery-'));
  const config = { ...developmentTemplate(), catalog: fixture.catalog, fixturesUrl: fixture.origin, discoveryUrl: `${fixture.origin}/discovery` };
  const remote = structuredClone(fixture.catalog);
  const env = { TOOL_MANAGER_DISCOVERY_MODE: 'wxo', TOOL_MANAGER_WATSONX_URL: 'https://wxo.example.test/instance',
    TOOL_MANAGER_WATSONX_API_KEY: 'bridge-api-key', TOOL_MANAGER_REGISTRY_FILE: join(directory, 'registry.json'),
    TOOL_MANAGER_PROVIDER_TOKEN: fixture.tokens.service };
  const controls: any = { online: true, principal: 'alice', now: 0, mutate: undefined, stream: undefined };
  const counts: Record<string, number> = { token: 0, search: 0, describe: 0, prepare: 0 };
  const request: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    if (url.startsWith('https://account-iam.')) {
      assert.equal(headers.get('x-api-key'), env.TOOL_MANAGER_WATSONX_API_KEY);
      counts.token!++;
      return Response.json({ token: `bridge-access-token-${counts.token}`, expires_in: 7200 });
    }
    assert.equal(url, `${env.TOOL_MANAGER_WATSONX_URL}/v1/orchestrate/flows/mcp`);
    assert.match(headers.get('authorization')!, /^Bearer bridge-access-token-\d+$/);
    assert.equal(init?.redirect, 'manual');
    if (!controls.online) throw new Error('remote_offline');
    if (init?.method === 'GET') return new Response(new ReadableStream({ start(controller) { controls.stream = controller; } }),
      { headers: { 'content-type': 'text/event-stream' } });
    if (init?.method === 'DELETE') return new Response(null, { status: 202 });
    const rpc = JSON.parse(String(init?.body));
    if (rpc.id === undefined) return new Response(null, { status: 202 });
    let result;
    if (rpc.method === 'initialize') result = { protocolVersion: '2024-11-05', capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'workflow-fixture', version: '1' } };
    else if (rpc.method === 'tools/list') result = { tools: names.map(name => ({ name: `run_flow__tool_manager_discovery_${name}`, inputSchema: { type: 'object' } })) };
    else {
      assert.equal(rpc.method, 'tools/call');
      const name = names.find(name => rpc.params.name === `run_flow__tool_manager_discovery_${name}`)!;
      assert.ok(name, 'only the three read-only wrappers may be called');
      counts[name]!++;
      const args = rpc.params.arguments;
      const tool = remote.tools.find(tool => tool.id === args.id && tool.version === args.version);
      const value = name === 'search' ? remote.tools.map(publicCandidate) : name === 'describe' ? publicCandidate(tool!)
        : { principal: controls.principal, revision: remote.revision, tool };
      const payload = { ok: true, principal: controls.principal, value };
      controls.mutate?.(payload);
      result = { content: [], structuredContent: { output: { payload }, status: { state: 'completed' } } };
    }
    return Response.json({ jsonrpc: '2.0', id: rpc.id, result }, { headers: { 'mcp-session-id': 'bridge-session' } });
  };
  const dependencies = { fetch: request, now: () => controls.now };
  const discovery = await wxoDiscoveryOptions(env, config, dependencies);
  const manager = createToolManager(fixture.catalog, env.TOOL_MANAGER_REGISTRY_FILE);
  try { await body({ fixture, config, remote, env, controls, counts, dependencies, discovery, manager }); }
  finally { await fixture.close(); await rm(directory, { recursive: true, force: true }); }
}

test('WxO discovery drives a real browser UTCP call without using local MCP', async () => withBridge(async ({ fixture, config, env, dependencies, counts }) => {
  const client = await createRuntimeAgentClient(env, { ...dependencies, config,
    model: scriptedModel(id, version, 'lookup_invoice', { invoice_id: '123' }, '125.50 USD is due.') });
  try {
    await client({ messages: [{ role: 'user', content: 'Invoice 123?' }] });
    assert.equal(fixture.counts.invoice, 1);
    assert.equal(fixture.counts.discoverySearches, 0);
    assert.equal(fixture.counts.discoveryPreparations, 0);
    assert.equal(fixture.counts.policyRequests, 0);
    assert.equal(counts.search, 1);
    assert.equal(counts.prepare, 1);
  } finally { await client.close(); }
}));

test('disabling a cached fake tool blocks immediately even when WxO is offline', async () => withBridge(async ({ fixture, config, env, discovery, manager, controls, counts }) => {
  const { runtime, caller } = createDeveloperHost(config, 'alice', env, { discovery, fakeOnly: true, utcpOnly: true });
  try {
    await runtime.task(caller, 'disable-cached', async task => {
      const selected = await task.select(id, version);
      await selected.call({ invoice_id: '123' });
      controls.online = false;
      await selected.call({ invoice_id: '123' });
      manager.mutate({ action: 'disable', id, version, revision: manager.snapshot().revision });
      await assert.rejects(selected.call({ invoice_id: '123' }), { code: 'denied' });
      assert.equal(fixture.counts.invoice, 2);
      assert.equal(counts.prepare, 1);
      controls.online = true;
    });
  } finally { await runtime.close(); }
}));

test('fake-only mode excludes a live registration even when remote search advertises it', async () => withBridge(async ({ fixture, config, env, discovery, manager, remote }) => {
  manager.mutate({ action: 'add-http', revision: 0, id: 'external.real', name: 'real', description: 'Real API', method: 'GET',
    url: 'https://live.example.test/data', visibility: ['alice'], authentication: { type: 'none' },
    inputSchema: { type: 'object' }, outputSchema: { type: 'object' } });
  remote.tools.push(manager.catalog().tools.find((tool: any) => tool.id === 'external.real'));
  const { runtime, caller } = createDeveloperHost(config, 'alice', env, { discovery, fakeOnly: true, utcpOnly: true });
  try {
    await runtime.task(caller, 'live-blocked', async task => {
      assert.equal((await task.search('real')).some(tool => tool.id === 'external.real'), false);
      await assert.rejects(task.select('external.real', '1.0'), { code: 'denied' });
    });
    assert.equal(fixture.counts.invoice, 0);
  } finally { await runtime.close(); }
}));

test('remote discovery cannot replace a fake endpoint URL or credential with a live target', async () => withBridge(async ({ fixture, config, env, discovery, remote }) => {
  const tool = remote.tools.find((tool: any) => tool.id === id);
  tool.credential.audience = 'https://live.example.test';
  tool.target.manual = 'https://live.example.test/manual';
  tool.target.callTemplate.url = 'https://live.example.test/invoices/{invoice_id}';
  const { runtime, caller } = createDeveloperHost(config, 'alice', env, { discovery, fakeOnly: true, utcpOnly: true });
  try {
    await assert.rejects(runtime.task(caller, 'target-injection', task => task.select(id, version)), { code: 'unsafe_destination' });
    assert.equal(fixture.counts.invoice, 0);
  } finally { await runtime.close(); }
}));

test('remote schema changes fail closed before any endpoint executes', async () => withBridge(async ({ fixture, config, env, discovery, remote }) => {
  remote.tools.find((tool: any) => tool.id === id).definition.outputSchema.properties.currency.type = 'number';
  const { runtime, caller } = createDeveloperHost(config, 'alice', env, { discovery, fakeOnly: true, utcpOnly: true });
  try {
    await assert.rejects(runtime.task(caller, 'schema-change', task => task.select(id, version)), { code: 'definition_mismatch' });
    assert.equal(fixture.counts.invoice, 0);
  } finally { await runtime.close(); }
}));

test('the wrapper validates caller identity and does not return leaked cloud credentials', async () => withBridge(async ({ discovery, env, controls }) => {
  const connection = await discovery.connect(discovery.url, env.TOOL_MANAGER_WATSONX_API_KEY, 'alice');
  try {
    controls.principal = 'bob';
    await assert.rejects(connection.search('invoice'), { code: 'unauthorized' });
    controls.principal = 'alice';
    controls.mutate = (payload: any) => { payload.value[0].description = env.TOOL_MANAGER_WATSONX_API_KEY; };
    await assert.rejects(connection.search('invoice'), { code: 'invalid_result' });
  } finally { await connection.close(); }
}));

test('workflow MCP notifications invalidate the cache and IAM tokens refresh without a per-call exchange', async () => withBridge(async ({ config, env, discovery, controls, counts }) => {
  const original = discovery.connect;
  let notified!: () => void;
  const notification = new Promise<void>(resolve => { notified = resolve; });
  discovery.connect = (...args: any[]) => original(...args.slice(0, 4), () => { args[4](); notified(); });
  const { runtime, caller } = createDeveloperHost(config, 'alice', env, { discovery, fakeOnly: true, utcpOnly: true });
  try {
    await runtime.task(caller, 'before-notification', task => task.search('invoice'));
    assert.equal(counts.token, 1);
    controls.stream.enqueue(new TextEncoder().encode('event: message\ndata: {"state":"working"}\n\n'));
    controls.stream.enqueue(new TextEncoder().encode('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"finished-workflow","progress":1}}\n\n'));
    await new Promise(resolve => setImmediate(resolve));
    await runtime.task(caller, 'after-heartbeat', task => task.search('invoice'));
    assert.equal(counts.search, 1, 'a non-JSON-RPC workflow status event must not invalidate tool approvals');
    controls.stream.enqueue(new TextEncoder().encode('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n'));
    await notification;
    controls.now = 7_200_000;
    await runtime.task(caller, 'after-notification', task => task.search('invoice'));
    assert.equal(counts.search, 2);
    assert.equal(counts.token, 2);
  } finally { await runtime.close(); }
}));
