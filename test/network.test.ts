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
