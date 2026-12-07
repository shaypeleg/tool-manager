import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { MockLanguageModelV4 } from 'ai/test';
import { runAgent } from '../src/agent.ts';
import { parseCatalog } from '../src/catalog.ts';
import { connectDiscovery } from '../src/discovery.ts';
import { canonical, ToolError } from '../src/domain.ts';
import type { SelectedTool } from '../src/domain.ts';
import { strictFetch } from '../src/network.ts';
import { startFixture } from './fixture.ts';
import { alice, bob, fixtureRuntime } from './host.ts';
import { scriptedModel } from './scripted-model.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function errorCode(code: string) { return (error: unknown) => error instanceof ToolError && error.code === code && error.message === code; }
async function withFixture(body: (fixture: Awaited<ReturnType<typeof startFixture>>) => Promise<void>) {
  const fixture = await startFixture();
  try { await body(fixture); } finally { await fixture.close(); }
}
async function waitFor(predicate: () => boolean) {
  for (let attempt = 0; attempt < 200; attempt++) { if (predicate()) return; await delay(5); }
  assert.fail('expected observable provider event');
}

test('real TLS discovery and both protocols return literal fixture results', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture);
  try {
    await runtime.task(alice, 'both-protocols', async task => {
      const candidates = await task.search('invoice billing amount dispute deadline');
      assert.deepEqual(new Set(candidates.map(candidate => candidate.id)), new Set(["billing.lookup_invoice","billing.dispute_policy","billing.restricted","billing.invoice_details","billing.list_invoices","billing.list_clients","billing.payment_history","billing.account_balance","billing.payment_terms"]));
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      assert.equal(invoice.version, '1.2');
      assert.deepEqual(await invoice.call({ invoice_id: '123' }), { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
      const policy = await task.select('billing.dispute_policy', '1.0');
      assert.equal(policy.version, '1.0');
      assert.deepEqual(await policy.call({}), { dispute_days: 30 });
      await assert.rejects(task.select('billing.lookup_invoice', '9.9'), errorCode('not_found'));
    });
    assert.equal(fixture.counts.invoice, 1);
    assert.equal(fixture.counts.policy, 1);
    assert.equal(fixture.counts.policyRequests, 1);
  } finally { await runtime.close(); }
}));

test('discovery filters search, known-ID describe and preparation with one visibility rule', async () => withFixture(async fixture => {
  const discovery = await connectDiscovery(`${fixture.origin}/discovery`, fixture.tokens.bob, 'bob');
  try {
    assert.deepEqual(new Set((await discovery.search('billing')).map(candidate => candidate.id)), new Set(["billing.lookup_invoice","billing.dispute_policy","billing.invoice_details","billing.list_invoices","billing.list_clients","billing.payment_history","billing.account_balance","billing.payment_terms"]));
    await assert.rejects(discovery.describe('billing.restricted', '1.0'), errorCode('not_found'));
    await assert.rejects(discovery.prepare('billing.restricted', '1.0'), errorCode('not_found'));
    assert.equal((await discovery.describe('billing.lookup_invoice', '1.2')).id, 'billing.lookup_invoice');
  } finally { await discovery.close(); }
}));

test('discovery credential and host identity mismatch cannot reveal a shortlist', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture, { discovery: { url: `${fixture.origin}/discovery`, credential: async () => fixture.tokens.alice } });
  try {
    await assert.rejects(runtime.task(bob, 'mismatched', task => task.search('restricted')), errorCode('unauthorized'));
    assert.equal(fixture.counts.invoice, 0);
  } finally { await runtime.close(); }
}));

test('host candidate policy filters metadata and rejects direct selection', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture, { canSelect: async (_, candidate) => candidate.id === 'billing.dispute_policy' });
  try {
    await runtime.task(alice, 'filtered', async task => {
      assert.deepEqual((await task.search('invoice')).map(candidate => candidate.id), ['billing.dispute_policy']);
      await assert.rejects(task.select('billing.lookup_invoice', '1.2'), errorCode('denied'));
      assert.deepEqual(await (await task.select('billing.dispute_policy', '1.0')).call({}), { dispute_days: 30 });
    });
    assert.equal(fixture.counts.invoice, 0);
  } finally { await runtime.close(); }
}));

test('shared service credentials do not bypass caller resource policy or remembered capabilities', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture);
  let remembered: SelectedTool | undefined;
  try {
    await runtime.task(alice, 'allowed', async task => {
      remembered = await task.select('billing.lookup_invoice', '1.2');
      assert.deepEqual(await remembered.call({ invoice_id: '123' }), { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
      await assert.rejects(remembered.call({ invoice_id: '999' }), errorCode('denied'));
    });
    await runtime.task(bob, 'denied', async task => {
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      await assert.rejects(invoice.call({ invoice_id: '123' }), errorCode('denied'));
      await assert.rejects(invoice.call({ invoice_id: '123' }), errorCode('denied'));
      await assert.rejects(remembered!.call({ invoice_id: '123' }), errorCode('task_ended'));
    });
    assert.equal(fixture.counts.invoice, 1);
  } finally { await runtime.close(); }
}));

test('missing credentials and unavailable authorization prevent provider dispatch', async () => withFixture(async fixture => {
  const missing = fixtureRuntime(fixture, { credentials: async () => undefined });
  const unavailable = fixtureRuntime(fixture, { authorize: async () => { throw new Error(fixture.tokens.service); } });
  try {
    await assert.rejects(missing.task(alice, 'missing', task => task.select('billing.lookup_invoice', '1.2')), errorCode('setup_required'));
    await unavailable.task(alice, 'unavailable', async task => {
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      await assert.rejects(invoice.call({ invoice_id: '123' }), errorCode('denied'));
    });
    assert.equal(fixture.counts.invoice, 0);
  } finally { await missing.close(); await unavailable.close(); }
}));

test('invalid arguments, URL overrides and dot path segments cannot dispatch', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture, { authorize: async () => true });
  try {
    await runtime.task(alice, 'arguments', async task => {
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      for (const args of [{}, { invoice_id: 123 }, { invoice_id: '123', url: 'https://attacker.invalid' }, { invoice_id: '..' }, { invoice_id: '.' }]) {
        await assert.rejects(invoice.call(args), errorCode('invalid_arguments'));
      }
      assert.deepEqual(await invoice.call({ invoice_id: '123' }), { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
    });
    assert.equal(fixture.counts.invoice, 1);
  } finally { await runtime.close(); }
}));

test('task cleanup revokes retained tools on success and exceptions', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture);
  let selected: SelectedTool | undefined;
  try {
    await assert.rejects(runtime.task(alice, 'throws', async task => {
      selected = await task.select('billing.lookup_invoice', '1.2');
      throw new Error('host_failure');
    }), /host_failure/);
    await assert.rejects(selected!.call({ invoice_id: '123' }), errorCode('task_ended'));
    await runtime.task(alice, 'new-task', async task => {
      await assert.rejects(selected!.call({ invoice_id: '123' }), errorCode('task_ended'));
      const reselected = await task.select('billing.lookup_invoice', '1.2');
      assert.deepEqual(await reselected.call({ invoice_id: '123' }), { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
    });
    assert.equal(fixture.counts.invoice, 1);
  } finally { await runtime.close(); }
}));

test('catalog approval permits 299 seconds and blocks at 300 during discovery outage', async () => withFixture(async fixture => {
  let now = 0;
  const runtime = fixtureRuntime(fixture, { now: () => now });
  try {
    await runtime.task(alice, 'expiry', async task => {
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      fixture.controls.discoveryOnline = false;
      now = 299_000;
      assert.deepEqual(await invoice.call({ invoice_id: '123' }), { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
      now = 300_000;
      await assert.rejects(invoice.call({ invoice_id: '123' }), errorCode('approval_unavailable'));
      assert.equal(fixture.counts.invoice, 1);
      fixture.controls.discoveryOnline = true;
      await runtime.reconnectDiscovery(alice);
      assert.deepEqual(await invoice.call({ invoice_id: '123' }), { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
    });
    assert.equal(fixture.counts.invoice, 2);
  } finally { await runtime.close(); }
}));

test('learned retirement blocks new calls while an already-dispatched request finishes', async () => withFixture(async fixture => {
  const gate = deferred();
  const runtime = fixtureRuntime(fixture);
  try {
    await runtime.task(alice, 'retirement', async task => {
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      fixture.controls.invoiceDelay = gate.promise;
      const running = invoice.call({ invoice_id: '123' });
      await waitFor(() => fixture.counts.invoice === 1);
      fixture.catalog.tools.find(tool => tool.id === 'billing.lookup_invoice')!.status = 'retired';
      await assert.rejects(runtime.reconnectDiscovery(alice), errorCode('retired'));
      await assert.rejects(invoice.call({ invoice_id: '123' }), errorCode('retired'));
      gate.resolve();
      assert.deepEqual(await running, { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
      fixture.catalog.tools.find(tool => tool.id === 'billing.lookup_invoice')!.status = 'approved';
      await assert.rejects(invoice.call({ invoice_id: '123' }), errorCode('retired'));
    });
    assert.equal(fixture.counts.invoice, 1);
  } finally { gate.resolve(); await runtime.close(); }
}));

test('catalog refresh cannot renew provider comparison and temporary read failure is recoverable', async () => withFixture(async fixture => {
  let now = 0;
  const runtime = fixtureRuntime(fixture, { now: () => now });
  try {
    await runtime.task(alice, 'independent-checks', async task => {
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      now = 299_000;
      await runtime.reconnectDiscovery(alice);
      fixture.controls.metadataOnline = false;
      now = 300_000;
      await assert.rejects(invoice.call({ invoice_id: '123' }));
      assert.equal(fixture.counts.invoice, 0);
      fixture.controls.metadataOnline = true;
      assert.deepEqual(await invoice.call({ invoice_id: '123' }), { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
    });
    assert.equal(fixture.counts.invoice, 1);
  } finally { await runtime.close(); }
}));

test('JSON key reordering preserves approved UTCP definitions', async () => withFixture(async fixture => {
  function reorder(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(reorder);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).reverse().map(([key, child]) => [key, reorder(child)]));
    return value;
  }
  fixture.controls.manualResponse = reorder(fixture.invoiceManual);
  const runtime = fixtureRuntime(fixture);
  try {
    await runtime.task(alice, 'reorder', async task => {
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      assert.deepEqual(await invoice.call({ invoice_id: '123' }), { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
    });
    assert.notEqual(canonical(['a', 'b']), canonical(['b', 'a']));
  } finally { await runtime.close(); }
}));

for (const change of ['description', 'schema', 'method', 'destination', 'mapping'] as const) {
  test(`advertised UTCP ${change} changes stay blocked after metadata reverts`, async () => withFixture(async fixture => {
    let now = 0;
    const runtime = fixtureRuntime(fixture, { now: () => now });
    try {
      await runtime.task(alice, `utcp-${change}`, async task => {
        const invoice = await task.select('billing.lookup_invoice', '1.2');
        const original = structuredClone(fixture.invoiceManual.tools[0]!);
        const advertised = fixture.invoiceManual.tools[0]!;
        if (change === 'description') advertised.description = 'Changed review description';
        if (change === 'schema') advertised.inputs = { ...advertised.inputs, description: 'Changed schema' };
        if (change === 'method') advertised.tool_call_template.http_method = 'POST';
        if (change === 'destination') advertised.tool_call_template.url = `${fixture.origin}/elsewhere/{invoice_id}`;
        if (change === 'mapping') advertised.tool_call_template.header_fields = ['invoice_id'];
        now = 300_000;
        await assert.rejects(invoice.call({ invoice_id: '123' }), errorCode('definition_mismatch'));
        fixture.invoiceManual.tools[0] = original;
        await assert.rejects(invoice.call({ invoice_id: '123' }), errorCode('definition_mismatch'));
        await assert.rejects(task.select('billing.lookup_invoice', '1.2'), errorCode('definition_mismatch'));
        assert.equal(fixture.counts.invoice, 0);
      });
    } finally { await runtime.close(); }
  }));
}

test('real MCP list-change notification blocks only the changed tool', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture);
  try {
    await runtime.task(alice, 'notification', async task => {
      const policy = await task.select('billing.dispute_policy', '1.0');
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      fixture.policyDefinition.description = 'Changed policy description';
      await fixture.notifyPolicyChange();
      await assert.rejects(policy.call({}), errorCode('definition_mismatch'));
      assert.deepEqual(await invoice.call({ invoice_id: '123' }), { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
    });
    assert.equal(fixture.counts.policyRequests, 0);
    assert.equal(fixture.counts.invoice, 1);
  } finally { await runtime.close(); }
}));

test('missed MCP change signal is caught at independent comparison deadline', async () => withFixture(async fixture => {
  let now = 0;
  const runtime = fixtureRuntime(fixture, { now: () => now });
  try {
    await runtime.task(alice, 'missed-signal', async task => {
      const policy = await task.select('billing.dispute_policy', '1.0');
      fixture.policyDefinition.inputSchema = { ...fixture.policyDefinition.inputSchema, description: 'Changed schema' };
      now = 300_000;
      await assert.rejects(policy.call({}), errorCode('definition_mismatch'));
    });
    assert.equal(fixture.counts.policyRequests, 0);
  } finally { await runtime.close(); }
}));

test('provider reconnect requires live metadata comparison before reuse', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture);
  try {
    await runtime.task(alice, 'provider-reconnect', async task => {
      const policy = await task.select('billing.dispute_policy', '1.0');
      fixture.policyDefinition.description = 'Changed after reconnect';
      await runtime.reconnectProviders(alice);
      await assert.rejects(policy.call({}), errorCode('definition_mismatch'));
    });
    assert.equal(fixture.counts.policyRequests, 0);
  } finally { await runtime.close(); }
}));

test('provider redirects do not send credentials or requests to the redirected origin', async () => withFixture(async fixture => {
  const other = await startFixture();
  const runtime = fixtureRuntime(fixture);
  try {
    await runtime.task(alice, 'redirect', async task => {
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      fixture.controls.invoiceRedirect = `${other.origin}/invoices/stolen`;
      await assert.rejects(invoice.call({ invoice_id: '123' }), errorCode('unsafe_destination'));
      fixture.controls.policyRedirect = `${other.origin}/invoices/mcp-secret`;
      await assert.rejects(task.select('billing.dispute_policy', '1.0'));
    });
    assert.equal(fixture.counts.invoice, 1);
    assert.equal(other.counts.invoice, 0);
    await assert.rejects(strictFetch(`${fixture.origin}/manual`, fixture.tokens.service)(`${other.origin}/invoices/overridden`), errorCode('unsafe_destination'));
    assert.equal(other.counts.invoice, 0);
  } finally { await runtime.close(); await other.close(); }
}));

test('provider errors, invalid results and escaped credential reflections remain safe', async () => withFixture(async fixture => {
  fixture.tokens.service = 'fixture-secret-"quoted\\value';
  const runtime = fixtureRuntime(fixture);
  try {
    await runtime.task(alice, 'safe-errors', async task => {
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      fixture.controls.invoiceResponse = { invoice_id: '123', amount_due: 125.5, currency: fixture.tokens.service };
      await assert.rejects(invoice.call({ invoice_id: '123' }), errorCode('invalid_result'));
      fixture.controls.invoiceResponse = { unexpected: fixture.tokens.service };
      await assert.rejects(invoice.call({ invoice_id: '123' }), errorCode('invalid_result'));
      fixture.controls.invoiceResponse = { invoice_id: '123', amount_due: 125.5, currency: 'USD' };
      assert.deepEqual(await invoice.call({ invoice_id: '123' }), { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
    });
  } finally { await runtime.close(); }
}));

test('bounded HTTP response reads reject excessive provider output', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture, { limits: { timeoutMs: 2000, maxResponseBytes: 10000 } });
  try {
    await runtime.task(alice, 'response-limit', async task => {
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      fixture.controls.invoiceResponse = { invoice_id: '123', amount_due: 125.5, currency: 'X'.repeat(10001) };
      await assert.rejects(invoice.call({ invoice_id: '123' }), errorCode('response_limit'));
      fixture.controls.invoiceResponse = { invoice_id: '123', amount_due: 125.5, currency: 'USD' };
      assert.deepEqual(await invoice.call({ invoice_id: '123' }), { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
    });
  } finally { await runtime.close(); }
}));

test('arguments and caller identity cannot mutate while authorization waits', async () => withFixture(async fixture => {
  const gate = deferred();
  const reached = deferred();
  const runtime = fixtureRuntime(fixture, { authorize: async (context, _, args) => {
    assert.equal(context.caller.id, 'alice');
    assert.equal(args.invoice_id, '123');
    reached.resolve(); await gate.promise;
    return true;
  } });
  const mutableCaller = { ...alice };
  const args = { invoice_id: '123' };
  try {
    const running = runtime.task(mutableCaller, 'immutable', async task => (await task.select('billing.lookup_invoice', '1.2')).call(args));
    await reached.promise;
    args.invoice_id = '999'; mutableCaller.id = 'bob'; gate.resolve();
    assert.deepEqual(await running, { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
    assert.equal(fixture.counts.invoice, 1);
  } finally { gate.resolve(); await runtime.close(); }
}));

test('task end while authorization waits prevents a late dispatch', async () => withFixture(async fixture => {
  const gate = deferred();
  const reached = deferred();
  const runtime = fixtureRuntime(fixture, { authorize: async () => { reached.resolve(); await gate.promise; return true; } });
  let pending: Promise<unknown> | undefined;
  try {
    await runtime.task(alice, 'ends-before-dispatch', async task => {
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      pending = invoice.call({ invoice_id: '123' });
      await reached.promise;
    });
    gate.resolve();
    await assert.rejects(pending!, errorCode('task_ended'));
    assert.equal(fixture.counts.invoice, 0);
  } finally { gate.resolve(); await runtime.close(); }
}));

test('authorization crossing approval deadline revalidates before dispatch', async () => withFixture(async fixture => {
  let now = 0;
  const runtime = fixtureRuntime(fixture, { now: () => now, authorize: async () => {
    now = 300_000; fixture.controls.discoveryOnline = false; return true;
  } });
  try {
    await runtime.task(alice, 'cross-deadline', async task => {
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      await assert.rejects(invoice.call({ invoice_id: '123' }), errorCode('approval_unavailable'));
    });
    assert.equal(fixture.counts.invoice, 0);
  } finally { await runtime.close(); }
}));

test('simultaneous selections share restriction state when retirement is learned', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture);
  try {
    await runtime.task(alice, 'simultaneous', async task => {
      const [first, second] = await Promise.all([task.select('billing.lookup_invoice', '1.2'), task.select('billing.lookup_invoice', '1.2')]);
      fixture.catalog.tools.find(tool => tool.id === 'billing.lookup_invoice')!.status = 'retired';
      await assert.rejects(runtime.reconnectDiscovery(alice), errorCode('retired'));
      await assert.rejects(first.call({ invoice_id: '123' }), errorCode('retired'));
      await assert.rejects(second.call({ invoice_id: '123' }), errorCode('retired'));
    });
    assert.equal(fixture.counts.invoice, 0);
  } finally { await runtime.close(); }
}));

test('capability help instructs the model to use plain language without executing billing actions', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture);
  const answer = 'I can help you check your account balance and view invoice details.';
  const model = new MockLanguageModelV4({ doGenerate: {
    content: [{ type: 'text', text: answer }], finishReason: { unified: 'stop', raw: undefined },
    usage: {
      inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: undefined, text: undefined, reasoning: undefined },
    }, warnings: [],
  } });
  try {
    const result = await runAgent({ runtime, caller: alice, taskId: 'capability-help', model, prompt: 'What can you do?' });
    assert.equal(result.text, answer);
    assert.deepEqual(result.executions, []);
    const instructions = model.doGenerateCalls[0]!.prompt.find(message => message.role === 'system');
    assert.ok(instructions);
    assert.match(instructions.content, /Never expose internal capability IDs, tool or function names, endpoint paths, or version numbers in replies/);
    assert.match(instructions.content, /Tables are welcome; use friendly capability labels/);
    assert.match(instructions.content, /When asked what you can do, summarize the permitted candidates in plain language without executing an action/);
    assert.equal(fixture.counts.invoice, 0);
  } finally { await runtime.close(); }
}));

test('actual AI SDK requests expose only the selected ready provider and reset next task', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture, { canSelect: async (_, candidate) => candidate.id !== 'billing.restricted' });
  try {
    const invoiceModel = scriptedModel('billing.lookup_invoice', '1.2', 'lookup_invoice', { invoice_id: '123' }, 'USD 125.50 is due.');
    const result = await runAgent({ runtime, caller: alice, taskId: 'agent-invoice', model: invoiceModel, prompt: 'What balance remains on invoice 123?' });
    assert.deepEqual(result.executions, [{ id: 'billing.lookup_invoice', version: '1.2', result: { invoice_id: '123', amount_due: 125.5, currency: 'USD' } }]);
    assert.deepEqual(invoiceModel.doGenerateCalls.map(call => call.tools?.map(tool => 'name' in tool ? tool.name : 'unknown')), [['select_tool'], ['lookup_invoice'], ['lookup_invoice']]);
    const actualRequests = JSON.stringify(invoiceModel.doGenerateCalls);
    assert.equal(actualRequests.includes(fixture.tokens.service), false);
    assert.equal(actualRequests.includes(fixture.tokens.alice), false);
    const policyModel = scriptedModel('billing.dispute_policy', '1.0', 'dispute_policy', {}, 'The deadline is 30 days.');
    const policy = await runAgent({ runtime, caller: alice, taskId: 'agent-policy', model: policyModel, prompt: 'How long can a customer challenge a bill?' });
    assert.deepEqual(policy.executions, [{ id: 'billing.dispute_policy', version: '1.0', result: { dispute_days: 30 } }]);
    assert.deepEqual(policyModel.doGenerateCalls.map(call => call.tools?.map(tool => 'name' in tool ? tool.name : 'unknown')), [['select_tool'], ['dispute_policy'], ['dispute_policy']]);
    assert.equal(result.metrics.turns, 3);
    assert.equal(result.metrics.inputTokens, null);
    assert.equal(fixture.counts.invoice, 1);
    assert.equal(fixture.counts.policyRequests, 1);
  } finally { await runtime.close(); }
}));

test('catalog boundary rejects malformed schemas, unsupported templates and authority placeholders', async () => withFixture(async fixture => {
  const changed = structuredClone(fixture.catalog);
  const invoice = changed.tools.find(tool => tool.id === 'billing.lookup_invoice')!;
  assert.equal(invoice.target.protocol, 'utcp');
  if (invoice.target.protocol !== 'utcp') return assert.fail('expected UTCP');
  invoice.target.callTemplate.url = 'https://{invoice_id}.example.com/data';
  assert.throws(() => parseCatalog(changed), errorCode('invalid_catalog'));
  assert.equal(parseCatalog(fixture.catalog).tools.length, 9);
}));

test('another task cannot substitute its rotated credential during awaited authorization', async () => withFixture(async fixture => {
  const oldSecret = fixture.tokens.service;
  const newSecret = `${oldSecret}-rotated`;
  const authorizing = deferred();
  const release = deferred();
  let oldChecks = 0;
  const runtime = fixtureRuntime(fixture, {
    credentials: async context => context.taskId === 'original' ? oldSecret : newSecret,
    authorize: async context => {
      if (context.taskId === 'original' && oldChecks++ === 0) { authorizing.resolve(); await release.promise; }
      return true;
    },
  });
  try {
    const original = runtime.task(alice, 'original', async task => {
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      return invoice.call({ invoice_id: '123' });
    });
    const outcome = original.then(result => ({ result }), error => ({ error }));
    await authorizing.promise;
    fixture.tokens.service = newSecret;
    await runtime.task(alice, 'rotating', async task => {
      const invoice = await task.select('billing.lookup_invoice', '1.2');
      assert.deepEqual(await invoice.call({ invoice_id: '123' }), { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
    });
    release.resolve();
    const completed = await outcome;
    assert.equal('error' in completed && completed.error instanceof ToolError, true);
    assert.equal(fixture.counts.invoice, 1);
  } finally { release.resolve(); await runtime.close(); }
}));

test('a later provider change signal cannot be cleared by an older comparison response', async () => withFixture(async fixture => {
  let now = 0;
  const gate = deferred();
  const runtime = fixtureRuntime(fixture, { now: () => now });
  try {
    await runtime.task(alice, 'signal-race', async task => {
      const policy = await task.select('billing.dispute_policy', '1.0');
      fixture.controls.metadataDelay = gate.promise;
      now = 300_000;
      const pending = policy.call({});
      const outcome = pending.then(result => ({ result }), error => ({ error }));
      await waitFor(() => fixture.counts.policyMetadataReads === 2);
      await fixture.notifyPolicyChange();
      gate.resolve();
      const completed = await outcome;
      assert.equal('error' in completed && completed.error instanceof ToolError && completed.error.code === 'admission_changed', true);
      assert.equal(fixture.counts.policyRequests, 0);
      delete fixture.controls.metadataDelay;
      assert.deepEqual(await policy.call({}), { dispute_days: 30 });
    });
  } finally { gate.resolve(); await runtime.close(); }
}));

test('AI adapter refuses to return a successful answer after a provider tool failure', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture, { authorize: async () => false });
  const model = scriptedModel('billing.lookup_invoice', '1.2', 'lookup_invoice', { invoice_id: '123' }, 'Invoice retrieved successfully.');
  try {
    await assert.rejects(runAgent({ runtime, caller: alice, taskId: 'provider-denied', model, prompt: 'How much is due on invoice 123?' }), errorCode('denied'));
    assert.equal(fixture.counts.invoice, 0);
    assert.equal(model.doGenerateCalls.length, 2);
  } finally { await runtime.close(); }
}));

test('slow provider initialization cannot publish a valid client under another task credential', async () => withFixture(async fixture => {
  const gate = deferred();
  const badCredentialRequested = deferred();
  fixture.controls.policyInitializeGate = { token: fixture.tokens.service, wait: gate.promise };
  const runtime = fixtureRuntime(fixture, { credentials: async context => {
    if (context.taskId.startsWith('invalid')) { badCredentialRequested.resolve(); return 'unusable-service-token'; }
    return fixture.tokens.service;
  } });
  try {
    const slow = runtime.task(alice, 'slow-valid', task => task.select('billing.dispute_policy', '1.0'));
    const slowOutcome = slow.then(() => 'ready', error => error);
    await waitFor(() => fixture.counts.policyInitializations === 1);
    const invalid = runtime.task(alice, 'invalid-concurrent', task => task.select('billing.dispute_policy', '1.0'));
    const invalidOutcome = invalid.then(() => 'ready', error => error);
    await badCredentialRequested.promise;
    await delay(20);
    assert.equal(fixture.counts.policyInitializations, 1);
    gate.resolve();
    await slowOutcome;
    assert.equal(await invalidOutcome instanceof ToolError, true);
    await assert.rejects(runtime.task(alice, 'invalid-again', async task => {
      const policy = await task.select('billing.dispute_policy', '1.0');
      return policy.call({});
    }));
    assert.equal(fixture.counts.policyRequests, 0);
  } finally { gate.resolve(); await runtime.close(); }
}));

test('closing during provider setup disposes late transports and prevents dispatch', async () => withFixture(async fixture => {
  const gate = deferred();
  fixture.controls.policyInitializeGate = { token: fixture.tokens.service, wait: gate.promise };
  const runtime = fixtureRuntime(fixture);
  try {
    const running = runtime.task(alice, 'closing-setup', task => task.select('billing.dispute_policy', '1.0'));
    const outcome = running.then(() => 'ready', error => error);
    await waitFor(() => fixture.counts.policyInitializations === 1);
    const closing = runtime.close();
    gate.resolve();
    assert.equal(await outcome instanceof ToolError, true);
    await closing;
    await assert.rejects(runtime.task(alice, 'after-close', task => task.search('billing')), errorCode('task_ended'));
    assert.equal(fixture.counts.policyRequests, 0);
  } finally { gate.resolve(); await runtime.close(); }
}));

test('closing during discovery setup disposes late sessions', async () => withFixture(async fixture => {
  const gate = deferred();
  const reached = deferred();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url === `${fixture.origin}/discovery` && typeof init?.body === 'string' && JSON.parse(init.body).method === 'initialize') {
      reached.resolve(); await gate.promise;
    }
    return originalFetch(input, init);
  };
  const runtime = fixtureRuntime(fixture);
  try {
    const running = runtime.task(alice, 'closing-discovery', task => task.search('billing'));
    const outcome = running.then(() => 'ready', error => error);
    await reached.promise;
    const closing = runtime.close();
    gate.resolve();
    assert.equal(await outcome instanceof ToolError, true);
    await closing;
    assert.equal(fixture.counts.invoice, 0);
  } finally { gate.resolve(); globalThis.fetch = originalFetch; await runtime.close(); }
}));

test('a learned global retirement blocks already-cached sessions for both callers', async () => withFixture(async fixture => {
  const runtime = fixtureRuntime(fixture);
  try {
    await runtime.task(alice, 'alice-policy', async aliceTask => {
      const alicePolicy = await aliceTask.select('billing.dispute_policy', '1.0');
      await runtime.task(bob, 'bob-policy', async bobTask => {
        const bobPolicy = await bobTask.select('billing.dispute_policy', '1.0');
        fixture.catalog.tools.find(tool => tool.id === 'billing.dispute_policy')!.status = 'retired';
        await assert.rejects(runtime.reconnectDiscovery(alice), errorCode('retired'));
        await assert.rejects(alicePolicy.call({}), errorCode('retired'));
        await assert.rejects(bobPolicy.call({}), errorCode('retired'));
      });
    });
    assert.equal(fixture.counts.policyRequests, 0);
  } finally { await runtime.close(); }
}));

test('definition mismatch is shared by fingerprint while newly reviewed configuration stays distinct', async () => withFixture(async fixture => {
  let now = 0;
  const runtime = fixtureRuntime(fixture, { now: () => now });
  try {
    await runtime.task(alice, 'alice-definition', async aliceTask => {
      const alicePolicy = await aliceTask.select('billing.dispute_policy', '1.0');
      await runtime.task(bob, 'bob-definition', async bobTask => {
        const bobPolicy = await bobTask.select('billing.dispute_policy', '1.0');
        fixture.policyDefinition.description = 'Human-review candidate description';
        now = 300_000;
        await assert.rejects(alicePolicy.call({}), errorCode('definition_mismatch'));
        await assert.rejects(bobPolicy.call({}), errorCode('definition_mismatch'));
        fixture.catalog.tools.find(tool => tool.id === 'billing.dispute_policy')!.definition.description = fixture.policyDefinition.description;
        fixture.catalog.revision++;
        await runtime.task({ ...alice, policyContext: 'reviewed-new-context' }, 'reviewed', async task => {
          const reviewed = await task.select('billing.dispute_policy', '1.0');
          assert.deepEqual(await reviewed.call({}), { dispute_days: 30 });
        });
        await assert.rejects(alicePolicy.call({}), errorCode('definition_mismatch'));
      });
    });
    assert.equal(fixture.counts.policyRequests, 1);
  } finally { await runtime.close(); }
}));

test('retirement learned by one caller preserves another caller already-dispatched call', async () => withFixture(async fixture => {
  const gate = deferred();
  const runtime = fixtureRuntime(fixture, { authorize: async () => true });
  try {
    await runtime.task(alice, 'alice-retiring', async aliceTask => {
      const aliceInvoice = await aliceTask.select('billing.lookup_invoice', '1.2');
      await runtime.task(bob, 'bob-running', async bobTask => {
        const bobInvoice = await bobTask.select('billing.lookup_invoice', '1.2');
        fixture.controls.invoiceDelay = gate.promise;
        const running = bobInvoice.call({ invoice_id: '123' });
        await waitFor(() => fixture.counts.invoice === 1);
        fixture.catalog.tools.find(tool => tool.id === 'billing.lookup_invoice')!.status = 'retired';
        await assert.rejects(runtime.reconnectDiscovery(alice), errorCode('retired'));
        await assert.rejects(aliceInvoice.call({ invoice_id: '123' }), errorCode('retired'));
        await assert.rejects(bobInvoice.call({ invoice_id: '123' }), errorCode('retired'));
        gate.resolve();
        assert.deepEqual(await running, { invoice_id: '123', amount_due: 125.5, currency: 'USD' });
      });
    });
    assert.equal(fixture.counts.invoice, 1);
  } finally { gate.resolve(); await runtime.close(); }
}));

test('runtime cleanup cannot erase the secret guard for an already-dispatched result', async () => withFixture(async fixture => {
  const gate = deferred();
  const runtime = fixtureRuntime(fixture);
  try {
    fixture.controls.invoiceDelay = gate.promise;
    fixture.controls.invoiceResponse = { invoice_id: '123', amount_due: 125.5, currency: fixture.tokens.service };
    const running = runtime.task(alice, 'echo-after-close', async task => (await task.select('billing.lookup_invoice', '1.2')).call({ invoice_id: '123' }));
    const outcome = running.then(result => ({ result }), error => ({ error }));
    await waitFor(() => fixture.counts.invoice === 1);
    await runtime.close();
    gate.resolve();
    const completed = await outcome;
    assert.equal('error' in completed && completed.error instanceof ToolError && completed.error.code === 'invalid_result', true);
    assert.equal(fixture.counts.invoice, 1);
  } finally { gate.resolve(); await runtime.close(); }
}));

test('stale preparation cannot create a new connection after another caller learns retirement', async () => withFixture(async fixture => {
  const gate = deferred();
  const prepared = deferred();
  const originalFetch = globalThis.fetch;
  let held = false;
  globalThis.fetch = async (input, init) => {
    const response = await originalFetch(input, init);
    const url = input instanceof Request ? input.url : input.toString();
    const authorization = new Headers(init?.headers).get('authorization');
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (!held && url === `${fixture.origin}/discovery` && authorization === `Bearer ${fixture.tokens.bob}`
      && body && typeof body === 'object' && 'params' in body && body.params && typeof body.params === 'object'
      && 'name' in body.params && body.params.name === 'prepare_tool') {
      held = true;
      prepared.resolve();
      await gate.promise;
    }
    return response;
  };
  const runtime = fixtureRuntime(fixture, { authorize: async () => true });
  try {
    await runtime.task(alice, 'alice-before-retirement', async aliceTask => {
      await aliceTask.select('billing.lookup_invoice', '1.2');
      const running = runtime.task(bob, 'bob-stale-preparation', async bobTask => {
        const invoice = await bobTask.select('billing.lookup_invoice', '1.2');
        return invoice.call({ invoice_id: '123' });
      });
      const outcome = running.then(result => ({ result }), error => ({ error }));
      await prepared.promise;
      fixture.catalog.tools.find(tool => tool.id === 'billing.lookup_invoice')!.status = 'retired';
      await assert.rejects(runtime.reconnectDiscovery(alice), errorCode('retired'));
      gate.resolve();
      const completed = await outcome;
      assert.equal('error' in completed && completed.error instanceof ToolError && completed.error.code === 'retired', true);
    });
    assert.equal(fixture.counts.invoice, 0);
  } finally { gate.resolve(); globalThis.fetch = originalFetch; await runtime.close(); }
}));
