import assert from 'node:assert/strict';
import { runAgent } from '../src/agent.ts';
import { startFixture } from '../test/fixture.ts';
import { alice, fixtureRuntime } from '../test/host.ts';
import { scriptedModel } from '../test/scripted-model.ts';

const fixture = await startFixture();
const runtime = fixtureRuntime(fixture, { canSelect: async (_, candidate) => candidate.id !== 'billing.restricted' });
try {
  const invoice = await runAgent({ runtime, caller: alice, taskId: 'invoice-demo', prompt: 'How much is due on invoice 123?',
    model: scriptedModel('billing.lookup_invoice', '1.2', 'lookup_invoice', { invoice_id: '123' }, 'Invoice 123 has USD 125.50 due.') });
  const policy = await runAgent({ runtime, caller: alice, taskId: 'policy-demo', prompt: 'How long do customers have to dispute an invoice?',
    model: scriptedModel('billing.dispute_policy', '1.0', 'dispute_policy', {}, 'Customers have 30 days to dispute an invoice.') });
  assert.deepEqual(invoice.executions, [{ id: 'billing.lookup_invoice', version: '1.2', result: { invoice_id: '123', amount_due: 125.5, currency: 'USD' } }]);
  assert.deepEqual(policy.executions, [{ id: 'billing.dispute_policy', version: '1.0', result: { dispute_days: 30 } }]);
  assert.equal(fixture.counts.invoice, 1);
  assert.equal(fixture.counts.policy, 1);
  console.log(JSON.stringify({ mode: 'scripted-framework-demo', tlsVerified: true, invoice: invoice.text, policy: policy.text,
    observedProviderCalls: { invoice: fixture.counts.invoice, policy: fixture.counts.policy },
    runs: [invoice, policy].map(run => ({ selected: run.executions.map(({ id, version }) => ({ id, version })), ...run.metrics })),
    limitation: 'Scripted replies verify execution and tool exposure. Live model selection accuracy and token efficiency remain unmeasured.' }, null, 2));
} finally { await runtime.close(); await fixture.close(); }
