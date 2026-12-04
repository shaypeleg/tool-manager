import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { openMcp, strictFetch } from '../src/network.ts';
import { startFixture } from './fixture.ts';

async function connectPolicy(fixture: Awaited<ReturnType<typeof startFixture>>) {
  const endpoint = `${fixture.origin}/policy`;
  const client = new Client({ name: 'policy-lifecycle-test', version: '1.0' });
  client.onerror = () => {};
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    fetch: strictFetch(endpoint, fixture.tokens.service),
    reconnectionOptions: { initialReconnectionDelay: 100, maxReconnectionDelay: 100, reconnectionDelayGrowFactor: 1, maxRetries: 0 },
  });
  await client.connect(transport);
  return { client, transport };
}

test('terminated policy sessions do not prevent notifications to an active session', async () => {
  const fixture = await startFixture();
  const terminated = await connectPolicy(fixture);
  const active = await connectPolicy(fixture);
  let notifications = 0;
  active.client.setNotificationHandler(ToolListChangedNotificationSchema, () => { notifications++; });
  try {
    const first = await terminated.client.callTool({ name: 'dispute_policy', arguments: {} });
    assert.deepEqual(first.structuredContent, { dispute_days: 30 });
    const previousId = terminated.transport.sessionId;
    assert.equal(typeof previousId, 'string');
    await terminated.transport.terminateSession();
    fixture.policyDefinition.description = 'Changed policy metadata';
    await fixture.notifyPolicyChange();
    assert.equal(notifications, 1);
    assert.equal((await active.client.listTools()).tools[0]?.description, 'Changed policy metadata');
    assert.deepEqual((await active.client.callTool({ name: 'dispute_policy', arguments: {} })).structuredContent, { dispute_days: 30 });
    const response = await strictFetch(`${fixture.origin}/policy`, fixture.tokens.service)(`${fixture.origin}/policy`, {
      method: 'GET', headers: { 'mcp-session-id': previousId!, accept: 'text/event-stream' },
    });
    assert.equal(response.status, 404);
    await response.body?.cancel();
  } finally {
    await Promise.all([terminated.client.close(), active.client.close()]);
    await fixture.close();
  }
});

test('rejected uninitialized policy requests do not enter the notification session set', async () => {
  const fixture = await startFixture();
  const active = await connectPolicy(fixture);
  let notifications = 0;
  active.client.setNotificationHandler(ToolListChangedNotificationSchema, () => { notifications++; });
  try {
    const response = await strictFetch(`${fixture.origin}/policy`, fixture.tokens.service)(`${fixture.origin}/policy`, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'uninitialized', method: 'tools/list' }),
    });
    assert.equal(response.status, 400);
    await response.body?.cancel();
    await fixture.notifyPolicyChange();
    assert.equal(notifications, 1);
    assert.deepEqual((await active.client.callTool({ name: 'dispute_policy', arguments: {} })).structuredContent, { dispute_days: 30 });
  } finally {
    await active.client.close();
    await fixture.close();
  }
});

test('normal MCP close is repeat-safe and leaves other clients usable', async () => {
  const fixture = await startFixture();
  const endpoint = `${fixture.origin}/policy`;
  const closed = await openMcp(endpoint, fixture.tokens.service);
  const active = await openMcp(endpoint, fixture.tokens.service);
  let notifications = 0;
  active.client.setNotificationHandler(ToolListChangedNotificationSchema, () => { notifications++; });
  try {
    assert.deepEqual((await closed.client.callTool({ name: 'dispute_policy', arguments: {} })).structuredContent, { dispute_days: 30 });
    const transport = closed.client.transport;
    assert.ok(transport instanceof StreamableHTTPClientTransport);
    const previousId = transport.sessionId;
    assert.equal(typeof previousId, 'string');
    await Promise.all([closed.close(), closed.close()]);
    const response = await strictFetch(endpoint, fixture.tokens.service)(endpoint, {
      method: 'GET', headers: { 'mcp-session-id': previousId!, accept: 'text/event-stream' },
    });
    assert.equal(response.status, 404);
    await response.body?.cancel();
    await fixture.notifyPolicyChange();
    assert.equal(notifications, 1);
    assert.deepEqual((await active.client.callTool({ name: 'dispute_policy', arguments: {} })).structuredContent, { dispute_days: 30 });
  } finally {
    await Promise.all([closed.close(), active.close()]);
    await fixture.close();
  }
});
