import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, copyFile, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { generateText, jsonSchema, tool } from 'ai';
import type { LanguageModel } from 'ai';
import { runAgent } from '../src/agent.ts';
import { startFixture } from './fixture.ts';
import { alice, fixtureRuntime } from './host.ts';
import { completeNode } from './developer-test-utils.ts';

const key = 'synthetic-durable-key-keep-private';
const jwt = 'synthetic.jwt.keep-private';
const config = { instanceURL: 'https://orchestrate.invalid/instance', apiKey: key, modelId: 'fixture-model' };
const authURL = 'https://account-iam.platform.saas.ibm.com/api/2.0/apikeys/token';
const gatewayURL = `${config.instanceURL}/v1/orchestrate/gateway/model/chat/completions`;
const factoryModule = new URL('../examples/watsonx-orchestrate-provider.mjs', import.meta.url);
const { createWatsonxOrchestrateModel: createModel } = await import(factoryModule.href) as {
  createWatsonxOrchestrateModel: (settings: typeof config, dependencies: { fetch: typeof fetch; now?: () => number }) => LanguageModel;
};
function auth(token = jwt, seconds = 7200) { return Response.json({ token, token_type: 'Bearer', expires_in: seconds, expiration: 7200 }); }
function completion(content = 'safe answer') {
  return { id: 'synthetic-chat', object: 'chat.completion', created: 1, model: config.modelId,
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
}
function call(model: LanguageModel, abortSignal?: AbortSignal) { return generateText({ model, prompt: 'synthetic task', maxRetries: 0, ...(abortSignal ? { abortSignal } : {}) }); }
function safe(error: unknown) {
  const value = error instanceof Error ? JSON.stringify(error, Object.getOwnPropertyNames(error)) : String(error);
  assert.ok(!value.includes(key) && !value.includes(jwt));
  return true;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
async function server(body: (request: IncomingMessage, response: ServerResponse) => Promise<void>, run: (request: typeof fetch) => Promise<void>) {
  const host = createServer({ cert: await readFile(process.env.TOOL_MANAGER_TEST_CERT!), key: await readFile(process.env.TOOL_MANAGER_TEST_KEY!) },
    (request, response) => { void body(request, response).catch(() => response.destroy()); });
  await new Promise<void>((resolve, reject) => { host.once('error', reject); host.listen(0, '127.0.0.1', resolve); });
  const address = host.address(); assert.ok(address && typeof address !== 'string');
  try {
    await run(async (input, init) => {
      const logical = String(input);
      assert.ok(logical === authURL || logical === gatewayURL);
      return fetch(`https://127.0.0.1:${address.port}/${logical === authURL ? 'auth' : 'chat'}`, init);
    });
  } finally { host.closeAllConnections(); await new Promise<void>(resolve => host.close(() => resolve())); }
}

test('Watsonx validates configuration without authenticating', () => {
  for (const invalid of [
    { instanceURL: 'http://orchestrate.invalid' }, { instanceURL: 'https://user:password@orchestrate.invalid' },
    { instanceURL: 'https://orchestrate.invalid?query' }, { instanceURL: 'https://orchestrate.invalid/#fragment' },
    { instanceURL: `https://orchestrate.invalid/${key}` }, { modelId: key }, { modelId: '' }, { modelId: 'bad model' }, { apiKey: '' }, { apiKey: 'bad\r\nkey' },
  ]) assert.throws(() => createModel({ ...config, ...invalid }, { fetch: async () => { assert.fail('unexpected_authentication'); } }), safe);
});

test('Watsonx real SDK wire preserves tool calling and uses separate fixed auth and gateway credentials', async () => {
  const fixture = await startFixture();
  const runtime = fixtureRuntime(fixture);
  const requests: Array<Record<string, any>> = [];
  let authentications = 0;
  try {
    await server(async (request, response) => {
      let raw = ''; for await (const chunk of request) raw += chunk;
      assert.equal(request.method, 'POST');
      if (request.url === '/auth') {
        authentications++;
        assert.equal(request.headers['x-api-key'], key);
        assert.equal(request.headers.authorization, undefined);
        assert.deepEqual(JSON.parse(raw), { apikey: key });
        response.writeHead(200, { 'content-type': 'application/json' }); response.end(await auth().text()); return;
      }
      assert.equal(request.headers.authorization, `Bearer ${jwt}`);
      assert.equal(request.headers['x-api-key'], undefined);
      assert.ok(!raw.includes(key));
      const body = JSON.parse(raw); requests.push(body);
      const forced = JSON.stringify(body.messages).includes('forced-choice');
      const stage = (requests.length - 1) % 3;
      const policy = JSON.stringify(body.messages).includes('challenge a bill');
      const selected = policy ? { id: 'billing.dispute_policy', version: '1.0', name: 'dispute_policy', args: {} }
        : { id: 'billing.lookup_invoice', version: '1.2', name: 'lookup_invoice', args: { invoice_id: '123' } };
      const result = completion(policy ? 'Customers have 30 days.' : 'USD 125.50 is due.');
      if (forced) {
        Object.assign(result.choices[0]!, { finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
          tool_calls: [{ id: 'forced-call', type: 'function', function: { name: 'lookup', arguments: '{}' } }] } });
      } else if (stage !== 2) {
        Object.assign(result.choices[0]!, { finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: `call-${requests.length}`, type: 'function', function: {
          name: stage === 0 ? 'select_tool' : selected.name, arguments: JSON.stringify(stage === 0 ? { id: selected.id, version: selected.version } : selected.args),
        } }] } });
      }
      response.writeHead(200, jwt, { 'content-type': `application/json; note=${jwt}`, 'x-secret-echo': key });
      response.end(JSON.stringify(result));
    }, async fetch => {
      const model = createModel(config, { fetch });
      assert.equal(authentications, 0);
      const invoice = await runAgent({ runtime, caller: alice, taskId: 'watsonx-invoice', model, prompt: 'What is due for invoice 123?' });
      assert.equal(invoice.text, 'USD 125.50 is due.');
      assert.deepEqual(invoice.executions, [{ id: 'billing.lookup_invoice', version: '1.2', result: { invoice_id: '123', amount_due: 125.5, currency: 'USD' } }]);
      const policy = await runAgent({ runtime, caller: alice, taskId: 'watsonx-policy', model, prompt: 'How long can customers challenge a bill?' });
      assert.deepEqual(policy.executions, [{ id: 'billing.dispute_policy', version: '1.0', result: { dispute_days: 30 } }]);
      const forced = await generateText({ model, prompt: 'forced-choice', maxRetries: 0, toolChoice: { type: 'tool', toolName: 'lookup' }, tools: { lookup: tool({ inputSchema: jsonSchema({ type: 'object', properties: {} }) }) } });
      assert.deepEqual(forced.toolCalls.map(call => ({ name: call.toolName, input: call.input })), [{ name: 'lookup', input: {} }]);
      assert.ok(!JSON.stringify(forced.response.headers).includes(key) && !JSON.stringify(forced.response.headers).includes(jwt));
    });
    assert.equal(authentications, 1);
    assert.equal(fixture.counts.invoice, 1); assert.equal(fixture.counts.policyRequests, 1);
    assert.deepEqual(requests.slice(0, 6).map(request => request.tools.map((item: any) => item.function.name)), [['select_tool'], ['lookup_invoice'], ['lookup_invoice'], ['select_tool'], ['dispute_policy'], ['dispute_policy']]);
    assert.ok(requests.every(request => request.model === config.modelId));
    assert.ok(requests.slice(0, 6).every(request => request.tool_choice === 'auto'));
    assert.deepEqual(requests[6]!.tool_choice, { type: 'function', function: { name: 'lookup' } });
    assert.ok(JSON.stringify(requests[2]!.messages).includes('125.5'));
  } finally { await runtime.close(); await fixture.close(); }
});

test('Watsonx coalesces refresh, preserves other waiters on cancellation, and renews before expiry', async () => {
  let clock = 0, authentications = 0, generations = 0, echoOldToken = false;
  const firstAuth = deferred<Response>();
  const model = createModel(config, { now: () => clock, fetch: async (input, init) => {
    assert.equal(init?.redirect, 'manual'); assert.ok(init?.signal);
    if (String(input) === authURL) { authentications++; return authentications === 1 ? firstAuth.promise : auth(`${jwt}-${authentications}`); }
    generations++; return Response.json(completion(echoOldToken ? `${jwt}-1` : 'safe answer'));
  } });
  const controller = new AbortController();
  const cancelled = call(model, controller.signal);
  const surviving = call(model);
  await delay(10); controller.abort();
  await assert.rejects(cancelled, safe);
  assert.equal(authentications, 1);
  firstAuth.resolve(auth(`${jwt}-1`));
  assert.equal((await surviving).text, 'safe answer');
  await call(model); assert.equal(authentications, 1);
  clock = 7_170_000;
  await Promise.all([call(model), call(model)]); assert.equal(authentications, 2);
  clock = 20_000_000;
  await call(model); assert.equal(authentications, 3);
  assert.equal(generations, 5);
  echoOldToken = true;
  await assert.rejects(call(model), safe);
  assert.equal(authentications, 3);
});

test('Watsonx rejects bad auth replies and retries a failed refresh on a later request', async () => {
  for (const value of [
    { token: key, expires_in: 7200 }, { token: `prefix-${key}-suffix`, expires_in: 7200 },
    { token: jwt, expires_in: 0 }, { token: jwt, expires_in: -1 }, { token: jwt, expires_in: 86_401 },
    { token: jwt, expires_in: '7200' }, { token: jwt, expires_in: null }, { token: '', expires_in: 7200 }, { token: 'bad\r\nheader', expires_in: 7200 },
  ]) {
    let calls = 0;
    const model = createModel(config, { fetch: async input => { assert.equal(String(input), authURL); calls++; return Response.json(value); } });
    await assert.rejects(call(model), safe); assert.equal(calls, 1);
  }
  let authentications = 0, generations = 0, clock = 0, failRefresh = true;
  const model = createModel(config, { now: () => clock, fetch: async input => {
    if (String(input) === authURL) { authentications++; if (failRefresh) { failRefresh = false; return new Response(key, { status: 500 }); } return auth(); }
    generations++;
    return Response.json(completion());
  } });
  await assert.rejects(call(model), safe);
  assert.equal((await call(model)).text, 'safe answer'); assert.equal(authentications, 2);
  clock = 8_000_000; failRefresh = true;
  await assert.rejects(call(model), safe);
  assert.equal(generations, 1);
  assert.equal((await call(model)).text, 'safe answer'); assert.equal(authentications, 4);
});

test('Watsonx invalidates only the rejected cached token and never replays a generation', async () => {
  let clock = 0, authentications = 0, generations = 0, rejectCurrent = false;
  const oldRequest = deferred<Response>();
  const began = deferred<void>();
  const model = createModel(config, { now: () => clock, fetch: async (input, init) => {
    if (String(input) === authURL) return auth(`${jwt}-${++authentications}`, 1);
    generations++;
    if (new Headers(init?.headers).get('authorization') === `Bearer ${jwt}-1`) { began.resolve(); return oldRequest.promise; }
    if (rejectCurrent) { rejectCurrent = false; return new Response(key, { status: 401 }); }
    return Response.json(completion());
  } });
  const old = call(model); await began.promise;
  clock = 1000; await call(model);
  oldRequest.resolve(new Response(jwt, { status: 401 }));
  await assert.rejects(old, safe);
  await call(model); assert.equal(authentications, 2);
  rejectCurrent = true;
  await assert.rejects(call(model), safe); assert.equal(generations, 4);
  await call(model); assert.equal(authentications, 3); assert.equal(generations, 5);
});

test('Watsonx refuses actual auth and model redirects without touching the redirected destination', async () => {
  for (const redirectedRole of ['/auth', '/chat']) {
    let captured = 0;
    await server(async (request, response) => {
      if (request.url === '/capture') { captured++; response.end('{}'); return; }
      if (request.url === redirectedRole) { response.writeHead(302, { location: '/capture' }); response.end(); return; }
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(await auth().text());
    }, async fetch => { await assert.rejects(call(createModel(config, { fetch })), safe); });
    assert.equal(captured, 0);
  }
});

test('Watsonx rejects oversized, malformed, streaming, error and credential-echo responses safely', async () => {
  const escaped = (value: string) => [...value].map(char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
  for (const role of ['auth', 'model']) {
    const maximum = role === 'auth' ? 65_536 : 1_048_576;
    const responses = [
      () => new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': String(maximum + 1) } }),
      () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(maximum + 1)); controller.close(); } }), { headers: { 'content-type': 'application/json' } }),
      () => new Response(key, { status: 500, statusText: jwt }),
      () => new Response('{invalid', { headers: { 'content-type': 'application/json' } }),
      () => new Response('data: ' + key, { headers: { 'content-type': 'text/event-stream' } }),
      () => { throw new Error(key + jwt); },
    ];
    if (role === 'model') for (const secret of [key, jwt]) {
      responses.push(() => Response.json({ nested: [{ value: secret }] }));
      responses.push(() => new Response(`{"${escaped(secret)}":{"value":"safe"}}`, { headers: { 'content-type': 'application/json' } }));
      responses.push(() => new Response(`{"nested":["${escaped(secret)}"]}`, { headers: { 'content-type': 'application/json' } }));
    }
    for (const response of responses) {
      const model = createModel(config, { fetch: async input => String(input) === authURL && role === 'model' ? auth() : response() });
      await assert.rejects(call(model), safe);
    }
  }
});

test('Watsonx removes discarded duplicate-key credentials before SDK schema errors expose response metadata', async () => {
  for (const secret of [key, jwt]) for (const escaped of [false, true]) {
    const encoded = escaped ? `"${[...secret].map(char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')}"` : JSON.stringify(secret);
    const raw = `{"hidden":${encoded},"\\u0068idden":"safe","choices":"invalid"}`;
    const model = createModel(config, { fetch: async input => String(input) === authURL ? auth() : new Response(raw, { headers: { 'content-type': 'application/json' } }) });
    await assert.rejects(call(model), error => {
      const seen = new WeakSet<object>();
      const check = (value: unknown): void => {
        if (typeof value === 'string') {
          const decoded = value.replace(/\\u([0-9a-f]{4})/gi, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)));
          assert.ok(!decoded.includes(key) && !decoded.includes(jwt));
        } else if (value !== null && typeof value === 'object' && !seen.has(value)) {
          seen.add(value);
          for (const property of Reflect.ownKeys(value)) {
            check(String(property));
            const descriptor = Object.getOwnPropertyDescriptor(value, property)!;
            if ('value' in descriptor) check(descriptor.value);
          }
        }
      };
      check(error);
      assert.equal((error as { responseBody: unknown }).responseBody, '{"hidden":"safe","choices":"invalid"}');
      return true;
    });
  }
});

test('Watsonx bounds a stalled shared authentication and model caller cancellation', async () => {
  let modelRequests = 0;
  const model = createModel(config, { fetch: async input => {
    if (String(input) === authURL) return auth();
    modelRequests++; return new Promise(() => {});
  } });
  await assert.rejects(call(model, AbortSignal.timeout(30)), safe);
  assert.equal(modelRequests, 1);
  const stalled = createModel(config, { fetch: async () => new Promise(() => {}) });
  const keepAlive = setTimeout(() => {}, 16_000);
  try { await assert.rejects(call(stalled), safe); } finally { clearTimeout(keepAlive); }
});

test('Watsonx portable loader is lazy and accepted by existing model setup', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-watsonx-module-'));
  try {
    for (const name of ['watsonx-orchestrate-provider.mjs', 'watsonx-orchestrate-model.mjs']) await copyFile(new URL(`../examples/${name}`, import.meta.url), join(directory, name));
    await symlink(fileURLToPath(new URL('../node_modules', import.meta.url)), join(directory, 'node_modules'), 'dir');
    const probe = join(directory, 'probe.mjs');
    await writeFile(probe, `let calls=0;globalThis.fetch=async()=>{calls++;throw Error('unexpected_network')};const{loadConfiguredModel}=await import(${JSON.stringify(new URL('../scripts/model-setup.ts', import.meta.url).href)});const result=await loadConfiguredModel(['--model-module',${JSON.stringify(join(directory, 'watsonx-orchestrate-model.mjs'))}],{});console.log(JSON.stringify({kind:result.kind,modelId:result.model?.modelId,calls}));`);
    const result = await completeNode(directory, [probe], undefined, { TOOL_MANAGER_WATSONX_URL: config.instanceURL, TOOL_MANAGER_WATSONX_API_KEY: key, TOOL_MANAGER_WATSONX_MODEL: config.modelId });
    assert.equal(result.code, 0);
    assert.deepEqual(JSON.parse(result.stdout), { kind: 'ready', modelId: config.modelId, calls: 0 });
    assert.ok(!result.stderr.includes(key) && !result.stderr.includes(jwt));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('Watsonx preserves a safe upstream status through the agent without exposing the upstream body', async () => {
  const fixture = await startFixture();
  const runtime = fixtureRuntime(fixture);
  try {
    for (const status of [401, 403, 525]) {
      const model = createModel(config, { fetch: async input => String(input) === authURL ? auth() : new Response(`${key} ${jwt}`, { status }) });
      await assert.rejects(runAgent({ runtime, caller: alice, taskId: `gateway-${status}`, model, prompt: 'Invoice 123?' }), error => {
        safe(error);
        assert.equal((error as any).code, 'provider_unavailable');
        assert.equal((error as any).source, 'model');
        assert.equal((error as any).upstreamStatus, status);
        return true;
      });
    }
  } finally { await runtime.close(); await fixture.close(); }
});

test('Groq gateway replay omits unsupported reasoning_content while preserving assistant text and tool correlation', async () => {
  for (const modelId of ['groq/openai/gpt-oss-120b', 'other-provider/reasoning-model']) {
    const bodies: any[] = [];
    const model = createModel({ ...config, modelId }, { fetch: async (input, init) => {
      if (String(input) === authURL) return auth();
      const body = JSON.parse(String(init?.body)); bodies.push(body);
      const result = completion('Ready');
      if (bodies.length === 1) Object.assign(result.choices[0]!, { finish_reason: 'tool_calls', message: {
        role: 'assistant', content: 'Checking readiness.', reasoning_content: 'synthetic hidden analysis',
        tool_calls: [{ id: 'probe-call', type: 'function', function: { name: 'probe', arguments: '{}' } }],
      } });
      return Response.json(result);
    } });
    const messages: any[] = [{ role: 'user', content: 'Check readiness.' }];
    const tools = { probe: tool({ inputSchema: jsonSchema({ type: 'object', properties: {} }), execute: async () => ({ ready: true }) }) };
    const first = await generateText({ model, messages, tools, maxRetries: 0 });
    await generateText({ model, messages: [...messages, ...first.response.messages], tools, maxRetries: 0 });
    const assistant = bodies[1].messages.find((message: any) => message.role === 'assistant');
    assert.equal(assistant.content, 'Checking readiness.');
    assert.equal(assistant.tool_calls[0].id, 'probe-call');
    assert.equal(bodies[1].messages.find((message: any) => message.role === 'tool').tool_call_id, 'probe-call');
    assert.equal(assistant.reasoning_content, modelId.startsWith('groq/') ? undefined : 'synthetic hidden analysis');
  }
});
