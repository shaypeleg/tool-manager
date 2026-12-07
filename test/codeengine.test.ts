import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { access, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { createWebServer } = await import(new URL('../web/server.mjs', import.meta.url).href);
const { deploymentOptions } = await import(new URL('../web/deployment.mjs', import.meta.url).href);
const { stageSource, runtimeSettings, tenantFromTraces } = await import(new URL('../deploy/codeengine/deploy.mjs', import.meta.url).href);

test('tracing uses the instance tenant and refuses ambiguous routing', () => {
  const trace = (tenant: string) => ({ metadata: { attributes: { 'tenant.id': tenant } } });
  assert.equal(tenantFromTraces([trace('owner_instance'), trace('owner_instance'), trace('other_elsewhere')], 'instance'), 'owner_instance');
  assert.equal(tenantFromTraces([trace('owner_instance'), trace('different_instance')], 'instance'), undefined);
  assert.equal(tenantFromTraces([trace('other_elsewhere'), {}], 'instance'), undefined);
  assert.equal(tenantFromTraces(undefined, 'instance'), undefined);
});

test('Code Engine origin is exact and HTTPS while the default stays local', () => {
  assert.equal(deploymentOptions({}).origin, undefined);
  assert.equal(deploymentOptions({ CE_APP: 'demo', CE_SUBDOMAIN: 'project', CE_DOMAIN: 'au-syd.codeengine.appdomain.cloud' }).origin,
    'https://demo.project.au-syd.codeengine.appdomain.cloud');
  for (const origin of ['http://example.test', 'https://user:key@example.test', 'https://example.test/path', 'https://example.test?x=y']) {
    assert.throws(() => deploymentOptions({ TOOL_MANAGER_PUBLIC_ORIGIN: origin }));
  }
});

test('public demo keeps fixture controls and blocks real API credential registration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-cloud-web-'));
  const origin = 'https://demo.project.au-syd.codeengine.appdomain.cloud';
  let calls = 0;
  const { server } = await createWebServer({ TOOL_MANAGER_PUBLIC_DEMO: '1', TOOL_MANAGER_PUBLIC_ORIGIN: origin,
    TOOL_MANAGER_EXTERNAL_AGENT_TOKEN: 'private-machine-token', TOOL_MANAGER_WATSONX_MODEL: 'same-model',
    TOOL_MANAGER_REGISTRY_FILE: join(directory, 'registry.json'), TOOL_MANAGER_DEVELOPER_CONFIG: join(directory, 'missing.json') },
  { agentClient: async () => { calls++; return { answer: '125.50 USD is due.' }; } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const local = `http://127.0.0.1:${server.address().port}`;
  const request = (path: string, body?: unknown, headers: Record<string, string> = {}) => new Promise<Response>((resolve, reject) => {
    const request = httpRequest(`${local}${path}`, { method: body === undefined ? 'GET' : 'POST',
      headers: { Host: new URL(origin).host, Origin: origin, 'Content-Type': 'application/json', ...headers } }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk));
      response.once('end', () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode ?? 500 })));
    });
    request.once('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
  try {
    assert.equal((await request('/api/status')).status, 200);
    assert.equal((await request('/api/status', undefined, { Host: 'attacker.invalid' })).status, 403);
    assert.equal((await request('/healthz', undefined, { Host: '10.0.0.1:8080' })).status, 200);
    assert.equal((await request('/api/chat', { message: 'Invoice 123?' }, { Origin: 'http://demo.project.au-syd.codeengine.appdomain.cloud' })).status, 403);
    assert.equal((await request('/api/chat', { message: 'Invoice 123?' })).status, 200);
    const registry = await request('/api/tools').then(response => response.json());
    assert.equal(registry.scope, 'public-demo');
    assert.equal((await request('/api/tools/manual', { url: 'https://attacker.invalid', authentication: { type: 'bearer', env: 'TOOL_MANAGER_WATSONX_API_KEY' } })).status, 403);
    assert.equal((await request('/api/tools', { action: 'add-manual', revision: registry.revision })).status, 403);
    assert.equal((await request('/api/tools', { action: 'save-manual', revision: registry.revision })).status, 403);
    assert.equal((await request('/api/tools', { action: 'add', revision: registry.revision, endpoint: 'check_date', id: 'utility.today' })).status, 200);
    const body = { messages: [{ role: 'user', content: 'Invoice 123?' }], stream: false };
    assert.equal((await request('/v1/chat/completions', body)).status, 401);
    const completion = await request('/v1/chat/completions', body, { Authorization: 'Bearer private-machine-token' }).then(response => response.json());
    assert.equal(completion.choices[0].message.content, '125.50 USD is due.');
    assert.equal((await request('/v1/chat/completions', { ...body, stream: true }, { Authorization: 'Bearer private-machine-token' })).status, 400);
    assert.equal(calls, 2);
  } finally {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('cloud builds exclude credentials and symlinks and leave the local container definition intact', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-cloud-source-'));
  const source = join(directory, 'source'); const target = join(directory, 'target');
  try {
    await mkdir(source);
    for (const name of ['src', 'scripts', 'test', 'catalog', 'web', 'examples']) await mkdir(join(source, name));
    for (const name of ['package.json', 'package-lock.json', 'tsconfig.json']) await writeFile(join(source, name), '{}');
    await writeFile(join(source, 'Containerfile'), 'FROM runtime AS default-runtime\n');
    await writeFile(join(source, '.env'), 'SECRET=private');
    await writeFile(join(source, 'src', 'secret.pem'), 'private');
    await writeFile(join(source, 'src', '.env'), 'private');
    await writeFile(join(source, 'src', 'safe.ts'), 'export const safe = true;');
    await symlink(join(source, '.env'), join(source, 'src', 'linked.ts'));
    await stageSource(source, target);
    await access(join(target, 'src', 'safe.ts'));
    for (const file of ['.env', 'src/.env', 'src/secret.pem', 'src/linked.ts']) await assert.rejects(access(join(target, file)));
    assert.match(await readFile(join(target, 'Containerfile'), 'utf8'), /FROM mcp AS default-runtime/);
    assert.equal(await readFile(join(source, 'Containerfile'), 'utf8'), 'FROM runtime AS default-runtime\n');
    assert.deepEqual(runtimeSettings({ TOOL_MANAGER_WATSONX_URL: 'https://wxo.test', TOOL_MANAGER_WATSONX_MODEL: 'same-model',
      TOOL_MANAGER_WATSONX_API_KEY: 'wxo-key', IBMCLOUD_API_KEY: 'management-key', UNRELATED_SECRET: 'other' }), {
      TOOL_MANAGER_WATSONX_URL: 'https://wxo.test', TOOL_MANAGER_WATSONX_MODEL: 'same-model', TOOL_MANAGER_WATSONX_API_KEY: 'wxo-key',
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('deployment selector defaults to local, preserves arguments, and offers an explicit remote target', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-deploy-select-'));
  try {
    await mkdir(join(directory, 'deploy/wxo'), { recursive: true });
    await mkdir(join(directory, 'deploy/codeengine'), { recursive: true });
    await cp(new URL('../deploy.sh', import.meta.url), join(directory, 'deploy.sh'));
    await writeFile(join(directory, 'deploy/wxo/start.sh'), '#!/bin/bash\nprintf "local <%s>\\n" "$@"\n');
    await writeFile(join(directory, 'deploy/codeengine/deploy.mjs'), 'console.log("remote");');
    const run = (...args: string[]) => spawnSync('bash', [join(directory, 'deploy.sh'), ...args], { encoding: 'utf8' });
    assert.match(run('--target', 'local', 'profile with spaces', '--foreground').stdout, /local <profile with spaces>\nlocal <--foreground>/);
    assert.match(run().stdout, /local/);
    assert.equal(run('--target', 'remote').stdout.trim(), 'remote');
    assert.equal(run('--target', 'remote', '--foreground').status, 2);
    assert.equal(run('--target', 'invalid').status, 2);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
