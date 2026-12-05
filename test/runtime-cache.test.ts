import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { developmentTemplate } from '../src/developer/config.ts';
import { createDeveloperHost } from '../src/developer/host.ts';
import { createToolManager } from '../src/tool-manager.ts';
import { startFixture } from './fixture.ts';
import { alice, bob, fixtureRuntime } from './host.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
async function withFixture(body: (fixture: Awaited<ReturnType<typeof startFixture>>) => Promise<void>) {
  const fixture = await startFixture();
  try { await body(fixture); } finally { await fixture.close(); }
}
const id = 'billing.lookup_invoice';
const version = '1.2';

test('different prompts reuse the caller catalog and approved UTCP connection across tasks without MCP requests', async () => withFixture(async fixture => {
  const activity: string[] = [];
  let authorizations = 0;
  const runtime = fixtureRuntime(fixture, { onActivity: event => { if (event.status === 'running') activity.push(event.label); },
    authorize: async () => { authorizations++; return true; } });
  try {
    await runtime.task(alice, 'cold', async task => {
      await task.search('policy');
      await (await task.select(id, version)).call({ invoice_id: '123' });
    });
    assert.deepEqual(activity, ['search_tools', 'prepare_tool', 'read_manual', 'lookup_invoice']);
    activity.length = 0;
    fixture.controls.discoveryOnline = false;
    await runtime.task(alice, 'warm', async task => {
      assert.equal((await task.search('lookup_invoice'))[0]?.id, id);
      await (await task.select(id, version)).call({ invoice_id: '123' });
    });
    assert.deepEqual(activity, ['lookup_invoice']);
    assert.equal(fixture.counts.discoverySearches, 1);
    assert.equal(fixture.counts.discoveryPreparations, 1);
    assert.equal(fixture.counts.manual, 1);
    assert.equal(fixture.counts.invoice, 2);
    assert.equal(authorizations, 2, 'authorization must execute for every endpoint call');
  } finally { await runtime.close(); }
}));

test('cached calls still validate arguments, resolve credentials and authorize each resource locally', async () => withFixture(async fixture => {
  let credential: string | undefined = fixture.tokens.service;
  let allowed = true;
  const runtime = fixtureRuntime(fixture, { credentials: async () => credential, authorize: async (_context, _tool, args) => allowed && args.invoice_id === '123' });
  try {
    await runtime.task(alice, 'security', async task => {
      const selected = await task.select(id, version);
      await selected.call({ invoice_id: '123' });
      fixture.controls.discoveryOnline = false;
      await assert.rejects(selected.call({ invoice_id: '123', url: 'https://other.invalid' }), { code: 'invalid_arguments' });
      await assert.rejects(selected.call({ invoice_id: '999' }), { code: 'denied' });
      allowed = false;
      await assert.rejects(selected.call({ invoice_id: '123' }), { code: 'denied' });
      allowed = true; credential = undefined;
      await assert.rejects(selected.call({ invoice_id: '123' }), { code: 'setup_required' });
      credential = fixture.tokens.service;
      await selected.call({ invoice_id: '123' });
    });
    assert.equal(fixture.counts.invoice, 2);
    assert.equal(fixture.counts.discoveryPreparations, 1);
  } finally { await runtime.close(); }
}));

test('caller, policy and credential contexts never share cached catalogs or tool approvals', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture);
  try {
    for (const [index, caller] of [alice, bob, { ...alice, policyContext: 'policy-v2' }, { ...alice, credentialContext: 'credentials-v2' }].entries()) {
      await runtime.task(caller, `context-${index}`, async task => {
        const candidates = await task.search('restricted');
        assert.equal(candidates.some(candidate => candidate.id === 'billing.restricted'), caller.id === 'alice');
        await task.select(id, version);
      });
    }
    assert.equal(fixture.counts.discoverySearches, 4);
    assert.equal(fixture.counts.discoveryPreparations, 4);
  } finally { await runtime.close(); }
}));

test('cache hits do not extend approval or catalog expiry, and an expired cache fails closed during MCP outage', async () => withFixture(async fixture => {
  let now = 0;
  const runtime = fixtureRuntime(fixture, { now: () => now });
  const invoke = () => runtime.task(alice, `at-${now}`, async task => {
    await task.search('invoice'); await (await task.select(id, version)).call({ invoice_id: '123' });
  });
  try {
    await invoke();
    now = 299_000; await invoke();
    assert.equal(fixture.counts.discoverySearches, 1);
    assert.equal(fixture.counts.discoveryPreparations, 1);
    fixture.controls.discoveryOnline = false;
    now = 300_000;
    await assert.rejects(invoke(), { code: 'approval_unavailable' });
    await assert.rejects(runtime.task(alice, 'expired-selection', task => task.select(id, version)), { code: 'approval_unavailable' });
    assert.equal(fixture.counts.invoice, 2);
    fixture.controls.discoveryOnline = true;
    await invoke();
    assert.equal(fixture.counts.discoverySearches, 2);
    assert.equal(fixture.counts.discoveryPreparations, 2);
    assert.equal(fixture.counts.manual, 2, 'provider freshness remains independent of cached approval');
  } finally { await runtime.close(); }
}));

test('MCP notifications refresh the cached catalog with new versions and reject a changed approved definition', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture);
  try {
    await runtime.task(alice, 'before-update', async task => { await task.search('invoice'); await task.select(id, version); });
    const next = structuredClone(fixture.catalog.tools.find(tool => tool.id === id)!);
    next.version = '2.0';
    fixture.catalog.tools.push(next);
    await fixture.notifyDiscoveryChange();
    await runtime.task(alice, 'new-version', async task => {
      assert.equal((await task.search('invoice')).some(candidate => candidate.id === id && candidate.version === '2.0'), true);
      assert.equal((await task.select(id, '2.0')).version, '2.0');
    });
    fixture.catalog.tools.find(tool => tool.id === id && tool.version === version)!.definition.description = 'Unexpected replacement';
    await fixture.notifyDiscoveryChange();
    await assert.rejects(runtime.task(alice, 'changed-definition', task => task.select(id, version)), { code: 'definition_mismatch' });
    assert.equal(fixture.counts.discoverySearches, 2);
    assert.equal(fixture.counts.invoice, 0);
  } finally { await runtime.close(); }
}));

test('reconnecting MCP invalidates catalog freshness even when cached tool approval is still valid', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture);
  try {
    await runtime.task(alice, 'before-reconnect', async task => { await task.search('invoice'); await task.select(id, version); });
    fixture.catalog.tools.find(tool => tool.id === id)!.status = 'retired';
    await assert.rejects(runtime.reconnectDiscovery(alice), { code: 'retired' });
    await runtime.task(alice, 'after-reconnect', async task => assert.equal((await task.search('invoice')).some(candidate => candidate.id === id), false));
    assert.equal(fixture.counts.discoverySearches, 2);
    assert.equal(fixture.counts.invoice, 0);
  } finally { await runtime.close(); }
}));

test('concurrent discovery requests share a catalog fetch but apply their own query ranking', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture);
  try {
    const [invoices, policies] = await Promise.all([
      runtime.task(alice, 'invoice-search', task => task.search('lookup_invoice')),
      runtime.task(alice, 'policy-search', task => task.search('dispute_policy')),
    ]);
    assert.equal(invoices[0]?.id, id);
    assert.equal(policies[0]?.id, 'billing.dispute_policy');
    assert.equal(fixture.counts.discoverySearches, 1);
  } finally { await runtime.close(); }
}));

test('disabling or removing a cached tool blocks immediately through the local registry even without MCP or notifications', async () => withFixture(async fixture => {
  const directory = await mkdtemp(join(tmpdir(), 'cached-tool-disable-'));
  const env = { TOOL_MANAGER_REGISTRY_FILE: join(directory, 'registry.json'), TOOL_MANAGER_ALICE_TOKEN: fixture.tokens.alice, TOOL_MANAGER_PROVIDER_TOKEN: fixture.tokens.service };
  const config = { ...developmentTemplate(), catalog: fixture.catalog, fixturesUrl: fixture.origin, discoveryUrl: `${fixture.origin}/discovery` };
  const manager = createToolManager(fixture.catalog, env.TOOL_MANAGER_REGISTRY_FILE);
  const { runtime, caller } = createDeveloperHost(config, 'alice', env, { utcpOnly: true });
  try {
    await runtime.task(caller, 'cached-before-disable', async task => {
      await task.search('invoice');
      const selected = await task.select(id, version);
      await selected.call({ invoice_id: '123' });
      fixture.controls.discoveryOnline = false;
      for (const action of ['disable', 'remove']) {
        manager.mutate({ action, id, version, revision: manager.snapshot().revision });
        await assert.rejects(selected.call({ invoice_id: '123' }), { code: 'denied' });
        await runtime.task(caller, `new-task-${action}`, async next => {
          assert.equal((await next.search('invoice')).some(candidate => candidate.id === id), false);
          await assert.rejects(next.select(id, version), { code: 'denied' });
        });
        assert.equal(fixture.counts.invoice, 1, 'no request may reach the endpoint after disabling/removing');
        assert.equal(fixture.counts.discoverySearches, 1);
        assert.equal(fixture.counts.discoveryPreparations, 1);
        manager.mutate({ action: 'restore', id, version, revision: manager.snapshot().revision });
      }
      await selected.call({ invoice_id: '123' });
      assert.equal(fixture.counts.invoice, 2, 'restoring an unchanged tool permits local reuse');
    });
  } finally { await runtime.close(); await rm(directory, { recursive: true, force: true }); }
}));

test('a disable while asynchronous authorization is pending is checked locally again before dispatch', async () => withFixture(async fixture => {
  const entered = deferred(); const release = deferred();
  let enabled = true;
  const runtime = fixtureRuntime(fixture, { canSelect: async () => enabled,
    authorize: async () => { entered.resolve(); await release.promise; return true; } });
  try {
    await runtime.task(alice, 'disable-during-authorization', async task => {
      const selected = await task.select(id, version);
      const running = selected.call({ invoice_id: '123' });
      const outcome = assert.rejects(running, { code: 'denied' });
      await entered.promise;
      enabled = false;
      release.resolve();
      await outcome;
      assert.equal(fixture.counts.invoice, 0);
    });
  } finally { release.resolve(); await runtime.close(); }
}));

test('an MCP change during catalog refresh prevents an older response from restoring stale cached tools', async () => withFixture(async fixture => {
  const received = deferred(); const release = deferred();
  const runtime = fixtureRuntime(fixture);
  const request = globalThis.fetch;
  let held = false;
  try {
    await runtime.task(alice, 'open-session', task => task.select(id, version));
    globalThis.fetch = async (input, init) => {
      const response = await request(input, init);
      const url = input instanceof Request ? input.url : String(input);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      if (!held && url === `${fixture.origin}/discovery` && body?.params?.name === 'search_tools') {
        held = true; received.resolve(); await release.promise;
      }
      return response;
    };
    const searching = runtime.task(alice, 'refresh-race', task => task.search('invoice'));
    await received.promise;
    fixture.catalog.tools.find(tool => tool.id === id)!.status = 'retired';
    await fixture.notifyDiscoveryChange();
    release.resolve();
    assert.equal((await searching).some(candidate => candidate.id === id), false);
    assert.equal(fixture.counts.discoverySearches, 2);
    await assert.rejects(runtime.task(alice, 'after-race', task => task.select(id, version)), { code: 'retired' });
    assert.equal(fixture.counts.invoice, 0);
  } finally { release.resolve(); globalThis.fetch = request; await runtime.close(); }
}));

test('a refreshed catalog enforces a learned restriction even when tool approval has not expired yet', async () => {
  for (const change of ['retire', 'schema']) await withFixture(async fixture => {
    let now = 0;
    const runtime = fixtureRuntime(fixture, { now: () => now });
    try {
      await runtime.task(alice, `learn-${change}`, async task => {
        await task.search('invoice');
        now = 1000;
        const selected = await task.select(id, version);
        const tool = fixture.catalog.tools.find(tool => tool.id === id)!;
        if (change === 'retire') tool.status = 'retired';
        else tool.definition.inputSchema.properties = { invoice_id: { type: 'string', minLength: 2 } };
        now = 300_000;
        assert.equal((await task.search('invoice')).some(candidate => candidate.id === id), false);
        await assert.rejects(selected.call({ invoice_id: '123' }), { code: change === 'retire' ? 'retired' : 'definition_mismatch' });
        assert.equal(fixture.counts.invoice, 0);
      });
    } finally { await runtime.close(); }
  });
});
