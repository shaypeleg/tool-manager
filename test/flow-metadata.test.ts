import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RuntimeActivity } from '../src/runtime.ts';
import { startFixture } from './fixture.ts';
import { alice, fixtureRuntime } from './host.ts';

const { createFlowTrace } = await import(new URL('../web/flow.mjs', import.meta.url).href);
const { summarizeFlow, formatFlowTotal } = await import(new URL('../web/public/flow.js', import.meta.url).href);

test('trace reasons are approved operational metadata and use actual runtime durations rather than gaps between calls', () => {
  const events: any[] = [];
  let now = 0;
  const trace = createFlowTrace((event: any) => events.push(event), () => now);
  trace.step({ type: 'runtime_call', id: 'private-upstream-id', to: 'mcp', label: 'search_tools', status: 'running', reason: 'catalog_initial', args: 'private arguments' });
  now = 2000;
  trace.step({ type: 'runtime_call', id: 'private-upstream-id', to: 'mcp', label: 'search_tools', status: 'completed', durationMs: 12.5 });
  now = 10_000;
  trace.step({ type: 'runtime_call', id: 'private-endpoint-id', to: 'tool', label: 'lookup_invoice', status: 'running', reason: 'execute_cached' });
  now = 15_000;
  trace.step({ type: 'runtime_call', id: 'private-endpoint-id', to: 'tool', label: 'lookup_invoice', status: 'completed', durationMs: 7.5 });
  assert.match(events[0].reason, /no catalog is cached/);
  assert.equal(events[0].reason, events[1].reason);
  assert.match(events[2].reason, /in cache.*directly.*local security checks/);
  assert.equal(events[1].durationMs, 13);
  assert.equal(events[3].durationMs, 8);
  assert.equal(events[0].durationMs, undefined);
  assert.deepEqual(summarizeFlow(events), { count: 2, timed: 2, pending: false, totalMs: 21 });
  assert.equal(formatFlowTotal(events), '2 calls · 21 ms total latency');
  assert.doesNotMatch(JSON.stringify(events), /private|startedAt|args/);
});

test('untrusted reason strings cannot leak tool content or impersonate a cached execution', () => {
  for (const reason of ['private prompt and credentials', '<script>private</script>', 'constructor', { reason: 'private' }]) {
    const events: any[] = [];
    const trace = createFlowTrace((event: any) => events.push(event));
    trace.step({ type: 'runtime_call', id: '1', to: 'tool', label: 'lookup_invoice', status: 'running', reason });
    assert.equal(events[0].reason, 'Agent requested execution of this tool.');
    assert.doesNotMatch(JSON.stringify(events), /private|script|constructor|in cache/);
  }
});

test('latency totals count distinct round trips and include measured failures without inventing timings for missing returns', () => {
  const events: any[] = [];
  let now = 0;
  const trace = createFlowTrace((event: any) => events.push(event), () => now);
  trace.step({ type: 'tool_calls', tool_calls: [{ id: 'a', name: 'search_tools' }, { id: 'b', name: 'lookup_invoice' }] });
  now = 50;
  trace.step({ type: 'tool_response', tool_call_id: 'a', isError: true });
  trace.step({ type: 'tool_response', tool_call_id: 'a', isError: true });
  trace.finish();
  assert.equal(events.at(-1).status, 'unconfirmed');
  assert.equal(events.at(-1).durationMs, undefined);
  assert.deepEqual(summarizeFlow(events), { count: 2, timed: 1, pending: false, totalMs: 50 });
  assert.equal(formatFlowTotal(events), '2 calls · 50 ms measured latency');
  assert.equal(formatFlowTotal([{ type: 'flow', id: '1', status: 'running' }]), '1 call · measuring latency');
  assert.equal(formatFlowTotal([{ type: 'flow', id: '1', status: 'unconfirmed' }]), '1 call · latency unavailable');
  assert.equal(formatFlowTotal([]), '0 calls · 0 ms total latency');
});

test('total latency adds concurrent call durations once and formats larger measurements', () => {
  const events = [
    { type: 'flow', id: '1', status: 'running', at: 0 },
    { type: 'flow', id: '2', status: 'running', at: 0 },
    { type: 'flow', id: '1', status: 'completed', at: 1000, durationMs: 1000 },
    { type: 'flow', id: '2', status: 'completed', at: 1500, durationMs: 1500 },
    { type: 'flow', id: '2', status: 'completed', at: 1500, durationMs: 1500 },
  ];
  assert.equal(formatFlowTotal(events), '2 calls · 2.5 s total latency');
  for (const durationMs of [NaN, Infinity, -1, '100']) {
    assert.equal(formatFlowTotal([{ type: 'flow', id: 'x', status: 'completed', durationMs }]), '1 call · latency unavailable');
  }
  assert.equal(formatFlowTotal([{ type: 'flow', id: 'x', status: 'completed', durationMs: 0 }]), '1 call · 0 ms total latency');
});

test('preview traces explain that activity is simulated and unmatched terminal events have no invented duration', () => {
  const events: any[] = [];
  const trace = createFlowTrace((event: any) => events.push(event));
  trace.step({ type: 'tool_calls', source: 'preview', tool_calls: [{ id: 'a', name: 'search_tools' }] });
  assert.match(events[0].reason, /preview simulates.*no external request/);
  trace.step({ type: 'runtime_call', id: 'b', to: 'tool', label: 'lookup_invoice', status: 'completed' });
  assert.equal(events[1].durationMs, undefined);
});

test('runtime reports cold setup, cached direct access, expiry and MCP invalidation without exposing payloads', async () => {
  const fixture = await startFixture();
  const events: RuntimeActivity[] = [];
  let now = 0;
  const runtime = fixtureRuntime(fixture, { now: () => now, onActivity: event => events.push(event) });
  const invoke = () => runtime.task(alice, `reason-${now}`, async task => {
    await task.search('invoice');
    await (await task.select('billing.lookup_invoice', '1.2')).call({ invoice_id: '123' });
  });
  const reasons = () => events.filter(event => event.status === 'running').map(event => event.reason);
  try {
    await invoke();
    assert.deepEqual(reasons(), ['catalog_initial', 'tool_initial', 'provider_initial', 'execute_prepared']);
    assert.ok(events.filter(event => event.status !== 'running').every(event => typeof event.durationMs === 'number' && event.durationMs >= 0));
    events.length = 0;
    await invoke();
    assert.deepEqual(reasons(), ['execute_cached']);
    events.length = 0; now = 300_000;
    await invoke();
    assert.deepEqual(reasons(), ['catalog_expired', 'approval_expired', 'provider_expired', 'execute_revalidated']);
    events.length = 0;
    await fixture.notifyDiscoveryChange();
    await invoke();
    assert.deepEqual(reasons(), ['catalog_invalidated', 'approval_invalidated', 'execute_revalidated']);
    const serialized = JSON.stringify(events);
    for (const secret of Object.values(fixture.tokens)) assert.ok(!serialized.includes(secret));
    assert.doesNotMatch(serialized, /invoice_id|credentialContext|policyContext/);
  } finally { await runtime.close(); await fixture.close(); }
});
