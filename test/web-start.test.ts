import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { startNode, withDevelopment } from './developer-test-utils.ts';

async function availablePort() {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
  const address = socket.address(); assert.ok(address && typeof address !== 'string');
  await new Promise<void>(resolve => socket.close(() => resolve()));
  return address.port;
}

for (const attach of [false, true]) {
  test(`web launcher ${attach ? 'attaches to existing services without taking ownership' : 'starts and stops its MCP discovery and UTCP provider listeners'}`, async () => withDevelopment(async c => {
    if (attach) { await c.start('fixtures'); await c.start('discovery'); }
    const port = await availablePort();
    const app = startNode(c.directory, [new URL('../web/start.mjs', import.meta.url).pathname], {
      TOOL_MANAGER_DEVELOPER_CONFIG: c.configFile, TOOL_MANAGER_WEB_PORT: String(port),
      TOOL_MANAGER_WATSONX_URL: 'https://wxo.invalid/instance', TOOL_MANAGER_WATSONX_API_KEY: 'test-model-secret',
      TOOL_MANAGER_WATSONX_MODEL: 'test-model', ...(attach ? { TOOL_MANAGER_START_SERVICES: '0' } : {}),
    });
    try {
      for (let attempt = 0; attempt < 500 && !app.stdout.includes('Tool Manager chat:') && !app.exited; attempt++) await delay(10);
      assert.match(app.stdout, /Tool Manager chat:/, app.stderr);
      const status = await fetch(`http://127.0.0.1:${port}/api/status`).then(response => response.json());
      assert.equal(status.mode, 'watsonx');
      // No model request is needed to verify launcher configuration and ownership.
      assert.equal((await c.request('fixtures', '/readyz')).status, 200);
      assert.equal((await c.request('discovery', '/readyz')).status, 200);
      assert.equal(app.stdout.includes('test-model-secret'), false);
      assert.equal((await app.stop()).code, 0, app.stderr);
      if (attach) assert.equal((await c.request('fixtures', '/readyz')).status, 200);
      else {
        await assert.rejects(c.request('fixtures', '/readyz'));
        await assert.rejects(c.request('discovery', '/readyz'));
      }
    } finally { await app.stop(); }
  }));
}
