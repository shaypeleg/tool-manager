import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { completeNode, scriptedModel, startNode, withDevelopment } from './developer-test-utils.ts';

const launcher = fileURLToPath(new URL('../scripts/start-mcp.ts', import.meta.url));

test('MCP container entrypoint runs discovery and both provider protocols until stopped', async () => withDevelopment(async context => {
  const process = startNode(context.directory, [launcher]);
  try {
    for (let attempt = 0; attempt < 500 && !process.exited && !process.stderr.includes(`"role":"discovery","port":${context.discoveryPort}`); attempt++) {
      await delay(10);
    }
    assert.match(process.stderr, /"event":"service_ready","role":"discovery"/);
    assert.equal((await context.request('discovery', '/discovery')).status, 401);
    const health = await completeNode(context.directory, context.cli('inspect', ['--caller', 'alice', '--json']));
    assert.equal(health.code, 0, health.stderr);
    assert.deepEqual(JSON.parse(health.stdout).health, { discovery: 'ready', fixtures: 'ready' });
    const ask = (caller: string, prompt: string) => completeNode(context.directory,
      context.cli('agent', ['--caller', caller, '--prompt', prompt, '--model-module', scriptedModel, '--json']));
    const invoice = await ask('alice', 'How much is due on invoice 123?');
    assert.equal(invoice.code, 0, invoice.stderr);
    assert.deepEqual(JSON.parse(invoice.stdout).selected, [{ id: 'billing.lookup_invoice', version: '1.2' }]);
    const policy = await ask('alice', 'How long can customers dispute an invoice?');
    assert.equal(policy.code, 0, policy.stderr);
    assert.deepEqual(JSON.parse(policy.stdout).selected, [{ id: 'billing.dispute_policy', version: '1.0' }]);
    const denied = await ask('bob', 'How much is due on invoice 123?');
    assert.equal(denied.code, 1);
    assert.match(denied.stderr, /"code":"denied"/);
  } finally {
    assert.equal((await process.stop()).code, 0, process.stderr);
  }
  await assert.rejects(context.request('discovery', '/readyz'));
  await assert.rejects(context.request('fixtures', '/readyz'));
}));

test('MCP container entrypoint closes fixtures if discovery cannot bind', async () => withDevelopment(async context => {
  const occupied = createServer();
  await new Promise<void>((resolve, reject) => {
    occupied.once('error', reject);
    occupied.listen(context.discoveryPort, '0.0.0.0', resolve);
  });
  try {
    const result = await completeNode(context.directory, [launcher]);
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /"event":"error","code":"service_start_failed"/);
    assert.match(result.stderr, /"event":"service_stopped","role":"fixtures"/);
    await assert.rejects(context.request('fixtures', '/readyz'));
  } finally { await new Promise<void>(resolve => occupied.close(() => resolve())); }
}));
