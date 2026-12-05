import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { ServerResponse } from 'node:http';
import { test } from 'node:test';
import { fetchJson, strictFetch } from '../src/network.ts';
import { ToolError } from '../src/domain.ts';

async function withResponse(body: (response: ServerResponse) => void, check: (url: string) => Promise<void>) {
  const server = createServer({ cert: await readFile(process.env.TOOL_MANAGER_TEST_CERT!), key: await readFile(process.env.TOOL_MANAGER_TEST_KEY!) }, (_, response) => body(response));
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try { await check(`https://127.0.0.1:${address.port}/data`); }
  finally { const closed = new Promise<void>(resolve => server.close(() => resolve())); server.closeAllConnections(); await closed; }
}

test('JSON body cap cannot be bypassed by forged SSE content type and blank frames', async () => {
  await withResponse(response => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('\n\n'.repeat(100) + '{"result":"ok"}');
  }, async url => {
    await assert.rejects(fetchJson(url, 'synthetic-secret', { timeoutMs: 1000, maxResponseBytes: 64 }),
      error => error instanceof ToolError && error.code === 'response_limit');
  });
});

test('MCP event streams bound each frame while permitting multiple small notifications', async () => {
  const content = 'data: {}\n\n'.repeat(20);
  await withResponse(response => {
    response.writeHead(200, { 'content-type': 'text/event-stream' }); response.end(content);
  }, async url => {
    const response = await strictFetch(url, 'synthetic-secret', { timeoutMs: 1000, maxResponseBytes: 16 }, true)(url);
    assert.equal(await response.text(), content);
  });
});

test('MCP event streams reject oversized individual frames', async () => {
  await withResponse(response => {
    response.writeHead(200, { 'content-type': 'text/event-stream' }); response.end(`data: ${'x'.repeat(100)}\n\n`);
  }, async url => {
    const response = await strictFetch(url, 'synthetic-secret', { timeoutMs: 1000, maxResponseBytes: 16 }, true)(url);
    await assert.rejects(response.text(), error => error instanceof ToolError && error.code === 'response_limit');
  });
});

test('MCP notification streams stay open beyond the request timeout and remain cancellable', async () => {
  const notification = 'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n';
  await withResponse(response => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(': connected\n\n');
    const timer = setTimeout(() => response.write(notification), 400);
    response.once('close', () => clearTimeout(timer));
  }, async url => {
    const controller = new AbortController();
    const response = await strictFetch(url, 'synthetic-secret', { timeoutMs: 200, maxResponseBytes: 1024 }, true)(url,
      { method: 'GET', signal: controller.signal });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let received = '';
    while (!received.includes(notification)) {
      const part = await reader.read();
      assert.equal(part.done, false);
      received += decoder.decode(part.value);
    }
    controller.abort();
    await assert.rejects(reader.read(), error => error instanceof ToolError && error.code === 'provider_unavailable');
  });
});

test('SSE tool responses and JSON bodies retain their request deadlines', async () => {
  for (const contentType of ['text/event-stream', 'application/json']) await withResponse(response => {
    response.writeHead(200, { 'content-type': contentType });
    response.flushHeaders();
  }, async url => {
    const response = await strictFetch(url, 'synthetic-secret', { timeoutMs: 200, maxResponseBytes: 1024 }, true)(url, { method: 'POST' });
    await assert.rejects(response.text(), error => error instanceof ToolError && error.code === 'provider_unavailable');
  });
});

test('opening an MCP notification stream still has a connection deadline', async () => {
  await withResponse(() => {}, async url => {
    await assert.rejects(strictFetch(url, 'synthetic-secret', { timeoutMs: 200, maxResponseBytes: 1024 }, true)(url, { method: 'GET' }),
      error => error instanceof ToolError && error.code === 'provider_unavailable');
  });
});
