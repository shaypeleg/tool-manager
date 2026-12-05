import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { developmentTemplate } from '../src/developer/config.ts';
import { startFixture } from './fixture.ts';
import { alice, fixtureRuntime } from './host.ts';
import { scriptedModel } from './scripted-model.ts';

const { createRuntimeAgentClient } = await import(new URL('../web/runtime-agent.mjs', import.meta.url).href);
const { createWebServer } = await import(new URL('../web/server.mjs', import.meta.url).href);
const { readChatStream } = await import(new URL('../web/public/flow.js', import.meta.url).href);

async function withClient(body: (context: any) => Promise<void>) {
  const fixture = await startFixture();
  const directory = await mkdtemp(join(tmpdir(), 'utcp-chat-'));
  const config = { ...developmentTemplate(), catalog: fixture.catalog, discoveryUrl: `${fixture.origin}/discovery`, fixturesUrl: fixture.origin };
  const env = { TOOL_MANAGER_REGISTRY_FILE: join(directory, 'registry.json'), TOOL_MANAGER_ALICE_TOKEN: fixture.tokens.alice,
    TOOL_MANAGER_PROVIDER_TOKEN: fixture.tokens.service };
  const model = scriptedModel('billing.lookup_invoice', '1.2', 'lookup_invoice', { invoice_id: '123' }, '125.50 USD is due.');
  const client = await createRuntimeAgentClient(env, { model, config });
  try { await body({ fixture, client, model, config, env }); }
  finally { await client.close(); await fixture.close(); await rm(directory, { recursive: true, force: true }); }
}

test('browser agent discovers through MCP, then performs an authenticated UTCP HTTP call with real call/return events', async () => withClient(async ({ fixture, client }) => {
  const { server } = await createWebServer({}, { agentClient: client });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(`${origin}/api/chat`, { method: 'POST', headers: {
      Origin: origin, 'Content-Type': 'application/json', Accept: 'application/x-ndjson',
    }, body: JSON.stringify({ message: 'How much is due on invoice 123?' }) });
    const events: any[] = [];
    const reply = await readChatStream(response, (event: any) => events.push(event));
    assert.equal(reply.answer, '125.50 USD is due.');
    assert.equal(fixture.counts.invoice, 1, 'the provider must receive a real HTTPS invoice request');
    assert.equal(fixture.counts.manual, 1);
    assert.equal(fixture.counts.policyRequests, 0, 'execution must never use MCP tools/call');
    assert.deepEqual(events.filter(event => event.type === 'flow').map(event => [event.label, event.to, event.status]), [
      ['search_tools', 'mcp', 'running'], ['search_tools', 'mcp', 'completed'],
      ['prepare_tool', 'mcp', 'running'], ['prepare_tool', 'mcp', 'completed'],
      ['read_manual', 'tool', 'running'], ['read_manual', 'tool', 'completed'],
      ['lookup_invoice', 'tool', 'running'], ['lookup_invoice', 'tool', 'completed'],
    ]);
    const visible = JSON.stringify(events);
    for (const secret of Object.values(fixture.tokens)) assert.ok(!visible.includes(secret as string));
    assert.doesNotMatch(visible, /run_tool|invoice_id|credentialContext|policyContext/);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}));

test('MCP catalog notifications invalidate cached approvals before another UTCP endpoint call', async () => {
  const fixture = await startFixture();
  const runtime = fixtureRuntime(fixture);
  try {
    await runtime.task(alice, 'catalog-change', async task => {
      const selected = await task.select('billing.lookup_invoice', '1.2');
      await selected.call({ invoice_id: '123' });
      fixture.catalog.tools.find(tool => tool.id === selected.id)!.status = 'retired';
      await fixture.notifyDiscoveryChange();
      await assert.rejects(selected.call({ invoice_id: '123' }), { code: 'retired' });
      assert.equal(fixture.counts.invoice, 1, 'the invalidated approval must prevent dispatch');
    });
  } finally { await runtime.close(); await fixture.close(); }
});

test('browser runtime refuses MCP execution providers even when the model requests one', async () => withClient(async ({ fixture, config, env }) => {
  const client = await createRuntimeAgentClient(env, { config,
    model: scriptedModel('billing.dispute_policy', '1.0', 'dispute_policy', {}, '30 days') });
  try {
    await assert.rejects(client({ messages: [{ role: 'user', content: 'Dispute policy?' }] }));
    assert.equal(fixture.counts.policyRequests, 0);
  } finally { await client.close(); }
}));

test('an agent UUID cannot silently switch browser execution back to a hosted MCP runner', async () => {
  await assert.rejects(createRuntimeAgentClient({ TOOL_MANAGER_WATSONX_MCP_AGENT_ID: 'configured-agent' }), /TOOL_MANAGER_WATSONX_MODEL/);
});

test('a direct HTTP registration without a manual does not invent a manual-fetch event', async () => {
  const fixture = await startFixture();
  const tool = fixture.catalog.tools.find(tool => tool.id === 'billing.lookup_invoice')!;
  assert.equal(tool.target.protocol, 'utcp');
  if (tool.target.protocol === 'utcp') delete tool.target.manual;
  const activities: string[] = [];
  const runtime = fixtureRuntime(fixture, { onActivity: event => { activities.push(event.label); } });
  try {
    await runtime.task(alice, 'direct-http', async task => (await task.select(tool.id, tool.version)).call({ invoice_id: '123' }));
    assert.equal(fixture.counts.invoice, 1);
    assert.equal(fixture.counts.manual, 0);
    assert.equal(activities.includes('read_manual'), false);
    assert.ok(activities.includes('lookup_invoice'));
  } finally { await runtime.close(); await fixture.close(); }
});
