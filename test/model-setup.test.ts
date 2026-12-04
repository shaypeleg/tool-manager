import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import type { LanguageModel } from 'ai';
import { loadConfiguredModel } from '../scripts/model-setup.ts';
import type { ModelSetup } from '../scripts/model-setup.ts';
import { runAgent } from '../src/agent.ts';
import { ToolError } from '../src/domain.ts';
import { startFixture } from './fixture.ts';
import { alice, fixtureRuntime } from './host.ts';

function ready(setup: ModelSetup): LanguageModel {
  assert.equal(setup.kind, 'ready');
  if (setup.kind !== 'ready') return assert.fail('expected model');
  return setup.model;
}
function code(setup: ModelSetup): string {
  assert.equal(setup.kind, 'setup_required');
  if (setup.kind !== 'setup_required') return assert.fail('expected setup failure');
  return setup.code;
}
async function withDirectory(body: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-model-'));
  try { await body(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
async function withModelServer(handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>, body: (baseURL: string) => Promise<void>) {
  const server = createServer({ cert: await readFile(process.env.TOOL_MANAGER_TEST_CERT!), key: await readFile(process.env.TOOL_MANAGER_TEST_KEY!) },
    (request, response) => { void handler(request, response).catch(() => response.destroy()); });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try { await body(`https://127.0.0.1:${address.port}/v1`); }
  finally { const closed = new Promise<void>(resolve => server.close(() => resolve())); server.closeAllConnections(); await closed; }
}

test('compatible configuration requires an explicit endpoint, model and key', async () => {
  assert.equal(code(await loadConfiguredModel([], {})), 'missing_base_url');
  assert.equal(code(await loadConfiguredModel([], { TOOL_MANAGER_BASE_URL: 'https://model.invalid/v1' })), 'missing_model');
  assert.equal(code(await loadConfiguredModel([], { TOOL_MANAGER_BASE_URL: 'https://model.invalid/v1', TOOL_MANAGER_MODEL: 'model' })), 'missing_api_key');
  const model = ready(await loadConfiguredModel([], { TOOL_MANAGER_BASE_URL: 'https://model.invalid/v1/', TOOL_MANAGER_MODEL: 'configured-model', TOOL_MANAGER_API_KEY: 'synthetic-key' }));
  assert.equal(typeof model === 'string' ? model : model.modelId, 'configured-model');
});

test('setup rejects malformed flags and unsafe configuration without reflecting values', async () => {
  const secret = 'synthetic-secret-never-print';
  for (const args of [['--unknown', secret], ['--model-module'], ['--model-module', ''], ['--model-module', secret, '--model-module', secret]]) {
    const result = await loadConfiguredModel(args, {});
    assert.equal(code(result), 'invalid_arguments');
    assert.equal(JSON.stringify(result).includes(secret), false);
  }
  const env = { TOOL_MANAGER_BASE_URL: 'https://model.invalid/v1', TOOL_MANAGER_MODEL: 'model', TOOL_MANAGER_API_KEY: secret };
  for (const url of ['http://model.invalid/v1', 'https://user:password@model.invalid/v1', 'https://model.invalid/v1?key=secret', 'https://model.invalid/v1#fragment']) {
    assert.equal(code(await loadConfiguredModel([], { ...env, TOOL_MANAGER_BASE_URL: url })), 'invalid_base_url');
  }
  assert.equal(code(await loadConfiguredModel([], { ...env, TOOL_MANAGER_MODEL: 'invalid model' })), 'invalid_model');
  assert.equal(code(await loadConfiguredModel([], { ...env, TOOL_MANAGER_API_KEY: 'bad\r\nkey' })), 'invalid_api_key');
});

test('legacy module source overrides environment and preserves supported model exports', async () => withDirectory(async directory => {
  const stringModule = join(directory, 'string.mjs');
  await writeFile(stringModule, 'export default "fixture/model";\n');
  const env = { TOOL_MANAGER_MODEL_MODULE: '/missing/module.mjs', TOOL_MANAGER_BASE_URL: 'https://model.invalid/v1', TOOL_MANAGER_MODEL: 'other-model' };
  assert.equal(ready(await loadConfiguredModel(['--model-module', stringModule], env)), 'fixture/model');
  assert.equal(code(await loadConfiguredModel([], env)), 'conflicting_sources');
  assert.equal(ready(await loadConfiguredModel([], { TOOL_MANAGER_MODEL_MODULE: stringModule, TOOL_MANAGER_API_KEY: 'module-owned-key' })), 'fixture/model');
  const objectModule = join(directory, 'object.mjs');
  await writeFile(objectModule, `import { scriptedModel } from ${JSON.stringify(new URL('./scripted-model.ts', import.meta.url).href)};\nexport default scriptedModel('billing.dispute_policy','1.0','dispute_policy',{},'30 days');\n`);
  const model = ready(await loadConfiguredModel(['--model-module', objectModule], {}));
  assert.equal(typeof model === 'string' ? model : model.specificationVersion, 'v4');
}));

test('bad modules produce fixed setup failures without paths or thrown secrets', async () => withDirectory(async directory => {
  const secret = 'synthetic-private-error-text';
  const throwing = join(directory, `${secret}.mjs`);
  await writeFile(throwing, `throw new Error(${JSON.stringify(secret)});\n`);
  const failed = await loadConfiguredModel(['--model-module', throwing], {});
  assert.equal(code(failed), 'module_load_failed');
  assert.equal(JSON.stringify(failed).includes(secret), false);
  assert.equal(JSON.stringify(failed).includes(directory), false);
  const invalid = join(directory, 'invalid.mjs');
  await writeFile(invalid, 'export default { specificationVersion:"v4" };\n');
  assert.equal(code(await loadConfiguredModel(['--model-module', invalid], {})), 'invalid_model_export');
  assert.equal(code(await loadConfiguredModel(['--model-module', join(directory, 'missing.mjs')], {})), 'module_load_failed');
}));

test('native env loading reaches the child model module and preserves process precedence', async () => withDirectory(async directory => {
  const module = join(directory, 'model.mjs');
  await writeFile(module, 'export default process.env.SYNTHETIC_MODEL;\n');
  await writeFile(join(directory, '.env'), `TOOL_MANAGER_MODEL_MODULE=${module}\nSYNTHETIC_MODEL=from-file\n`);
  const probe = join(directory, 'probe.mjs');
  await writeFile(probe, `import {loadConfiguredModel} from ${JSON.stringify(new URL('../scripts/model-setup.ts', import.meta.url).href)};\nconst setup=await loadConfiguredModel([],process.env);console.log(setup.kind==='ready'?setup.model:setup.code);\n`);
  async function run(setting?: string) {
    const env = { ...process.env };
    for (const key of ['TOOL_MANAGER_BASE_URL', 'TOOL_MANAGER_MODEL', 'TOOL_MANAGER_MODEL_MODULE', 'SYNTHETIC_MODEL']) delete env[key];
    if (setting) env.SYNTHETIC_MODEL = setting;
    const child = spawn(process.execPath, ['--env-file-if-exists=.env', new URL('../scripts/with-test-ca.mjs', import.meta.url).pathname, probe], { cwd: directory, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
    assert.equal(status, 0, stderr);
    return stdout.trim();
  }
  assert.equal(await run(), 'from-file');
  assert.equal(await run('from-process'), 'from-process');
}));

test('evaluator reports missing setup before fixture startup and does not echo malformed arguments', async () => withDirectory(async directory => {
  const secret = 'synthetic-cli-secret';
  for (const args of [[], ['--invalid', secret]]) {
    const env = { ...process.env };
    for (const key of ['TOOL_MANAGER_BASE_URL', 'TOOL_MANAGER_MODEL', 'TOOL_MANAGER_API_KEY', 'TOOL_MANAGER_MODEL_MODULE', 'TOOL_MANAGER_TEST_CERT', 'TOOL_MANAGER_TEST_KEY']) delete env[key];
    const child = spawn(process.execPath, [new URL('../scripts/evaluate.ts', import.meta.url).pathname, ...args], { cwd: directory, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
    assert.equal(status, 2);
    assert.equal(stderr.includes(args.length ? '(invalid_arguments)' : '(missing_base_url)'), true);
    assert.equal(stderr.includes(secret), false);
    assert.equal(stdout, '');
  }
}));

test('configured compatible API performs real wire tool calls through the AI SDK', async () => {
  const fixture = await startFixture();
  const runtime = fixtureRuntime(fixture, { canSelect: async (_, candidate) => candidate.id !== 'billing.restricted' });
  const requests: Array<{ model: string; tools: Array<{ function: { name: string } }>; messages: Array<Record<string, unknown>> }> = [];
  try {
    await withModelServer(async (request, response) => {
      assert.equal(request.url, '/v1/chat/completions');
      assert.equal(request.headers.authorization, 'Bearer synthetic-model-key');
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      requests.push(body);
      const stage = (requests.length - 1) % 3;
      const policy = JSON.stringify(body.messages).includes('challenge a bill');
      const tool = policy ? { id: 'billing.dispute_policy', version: '1.0', name: 'dispute_policy', args: {} }
        : { id: 'billing.lookup_invoice', version: '1.2', name: 'lookup_invoice', args: { invoice_id: '123' } };
      const message = stage === 2 ? { role: 'assistant', content: policy ? 'Customers have 30 days.' : 'USD 125.50 is due.' }
        : { role: 'assistant', content: null, tool_calls: [{ id: `call-${requests.length}`, type: 'function', function: {
          name: stage === 0 ? 'select_tool' : tool.name, arguments: JSON.stringify(stage === 0 ? { id: tool.id, version: tool.version } : tool.args),
        } }] };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ id: `chat-${requests.length}`, object: 'chat.completion', created: 1, model: 'fixture-model',
        choices: [{ index: 0, finish_reason: stage === 2 ? 'stop' : 'tool_calls', message }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
    }, async baseURL => {
      const model = ready(await loadConfiguredModel([], { TOOL_MANAGER_BASE_URL: baseURL, TOOL_MANAGER_MODEL: 'fixture-model', TOOL_MANAGER_API_KEY: 'synthetic-model-key' }));
      const invoice = await runAgent({ runtime, caller: alice, taskId: 'compatible-invoice', model, prompt: 'What is due for invoice 123?' });
      assert.deepEqual(invoice.executions, [{ id: 'billing.lookup_invoice', version: '1.2', result: { invoice_id: '123', amount_due: 125.5, currency: 'USD' } }]);
      const policy = await runAgent({ runtime, caller: alice, taskId: 'compatible-policy', model, prompt: 'How long can customers challenge a bill?' });
      assert.deepEqual(policy.executions, [{ id: 'billing.dispute_policy', version: '1.0', result: { dispute_days: 30 } }]);
      assert.equal(invoice.metrics.inputTokens, 30);
      assert.equal(policy.metrics.outputTokens, 15);
    });
    assert.deepEqual(requests.map(request => request.tools.map(tool => tool.function.name)), [['select_tool'], ['lookup_invoice'], ['lookup_invoice'], ['select_tool'], ['dispute_policy'], ['dispute_policy']]);
    assert.equal(requests.every(request => request.model === 'fixture-model'), true);
    assert.equal(JSON.stringify(requests[2]?.messages).includes('125.5'), true);
    assert.equal(fixture.counts.invoice, 1);
    assert.equal(fixture.counts.policyRequests, 1);
  } finally { await runtime.close(); await fixture.close(); }
});

test('model redirects fail safely without forwarding the credential', async () => {
  const fixture = await startFixture();
  const runtime = fixtureRuntime(fixture);
  let redirected = 0;
  try {
    await withModelServer(async (request, response) => {
      if (request.url === '/v1/chat/completions') response.writeHead(302, { location: '/capture' });
      else { redirected++; response.writeHead(200, { 'content-type': 'application/json' }); }
      response.end('{}');
    }, async baseURL => {
      const model = ready(await loadConfiguredModel([], { TOOL_MANAGER_BASE_URL: baseURL, TOOL_MANAGER_MODEL: 'fixture-model', TOOL_MANAGER_API_KEY: 'synthetic-model-key' }));
      await assert.rejects(runAgent({ runtime, caller: alice, taskId: 'redirect', model, prompt: 'invoice 123' }),
        error => error instanceof ToolError && error.message === error.code && !error.message.includes('synthetic-model-key'));
    });
    assert.equal(redirected, 0);
    assert.equal(fixture.counts.invoice, 0);
  } finally { await runtime.close(); await fixture.close(); }
});

test('compatible model responses cannot expose the model credential through an answer', async () => {
  const fixture = await startFixture();
  const runtime = fixtureRuntime(fixture);
  const credential = 'synthetic-escaped-"model-key';
  try {
    await withModelServer(async (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ id: 'echo', object: 'chat.completion', created: 1, model: 'fixture-model',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: credential } }] }));
    }, async baseURL => {
      const model = ready(await loadConfiguredModel([], { TOOL_MANAGER_BASE_URL: baseURL, TOOL_MANAGER_MODEL: 'fixture-model', TOOL_MANAGER_API_KEY: credential }));
      await assert.rejects(runAgent({ runtime, caller: alice, taskId: 'model-echo', model, prompt: 'invoice123' }),
        error => error instanceof ToolError && !error.message.includes(credential));
    });
    assert.equal(fixture.counts.invoice, 0);
  } finally { await runtime.close(); await fixture.close(); }
});
