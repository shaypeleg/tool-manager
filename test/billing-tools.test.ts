import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { completeNode, scriptedModel, withDevelopment } from './developer-test-utils.ts';

const scenarios = [
  { name: 'invoice_details', prompt: 'Show details for invoice 123', args: { invoice_id: '123' }, expected: /issued 2026-11-15, due 2026-12-15.*200\.00.*74\.50.*125\.50/, path: '/invoices/123/details' },
  { name: 'list_invoices', prompt: 'List invoices for customer 456', args: { customer_id: '456' }, expected: /123, open, USD 125\.50 due 2026-12-15/, path: '/customers/456/invoices' },
  { name: 'payment_history', prompt: 'Show payment history for invoice 123', args: { invoice_id: '123' }, expected: /USD 74\.50 received 2026-11-20/, path: '/invoices/123/payments' },
  { name: 'account_balance', prompt: 'What is the account balance for customer 456?', args: { customer_id: '456' }, expected: /USD 125\.50 outstanding across 1 open/, path: '/customers/456/balance' },
  { name: 'payment_terms', prompt: 'What are the payment terms?', args: {}, expected: /due 30 days.*bank_transfer, card/ },
];

test('expanded billing tools execute through discovery, selection and both authenticated protocols', async () => withDevelopment(async context => {
  await context.start('discovery');
  await context.start('fixtures');
  for (const scenario of scenarios) {
    const result = await completeNode(context.directory, context.cli('agent', [
      '--caller', 'alice', '--prompt', scenario.prompt, '--model-module', scriptedModel, '--json',
    ]));
    assert.equal(result.code, 0, result.stderr);
    const answer = JSON.parse(result.stdout);
    assert.deepEqual(answer.selected, [{ id: `billing.${scenario.name}`, version: '1.0' }]);
    assert.match(answer.text, scenario.expected);
    if (scenario.path) {
      assert.equal((await context.request('fixtures', scenario.path)).status, 401);
      const headers = { authorization: `Bearer ${context.env.TOOL_MANAGER_PROVIDER_TOKEN}` };
      assert.equal((await context.request('fixtures', scenario.path, { method: 'POST', headers })).status, 405);
      assert.equal((await context.request('fixtures', scenario.path.replace(/123|456/, 'unknown'), { headers })).status, 404);
    }
  }
  const headers = { authorization: `Bearer ${context.env.TOOL_MANAGER_PROVIDER_TOKEN}` };
  const details = JSON.parse((await context.request('fixtures', '/invoices/123/details', { headers })).body);
  const balance = JSON.parse((await context.request('fixtures', '/customers/456/balance', { headers })).body);
  const history = JSON.parse((await context.request('fixtures', '/invoices/123/payments', { headers })).body);
  const listing = JSON.parse((await context.request('fixtures', '/customers/456/invoices', { headers })).body);
  assert.equal(details.amount_total - details.amount_paid, details.amount_due);
  assert.equal(balance.amount_due, details.amount_due);
  assert.equal(history.payments[0].amount, details.amount_paid);
  assert.deepEqual(listing.invoices, [details]);
}));

test('expanded billing tools deny invoice and customer resources while allowing public terms', async () => withDevelopment(async context => {
  await context.start('discovery');
  await context.start('fixtures');
  for (const scenario of scenarios) {
    const result = await completeNode(context.directory, context.cli('agent', [
      '--caller', 'bob', '--prompt', scenario.prompt, '--model-module', scriptedModel, '--json',
    ]));
    if (scenario.name === 'payment_terms') {
      assert.equal(result.code, 0, result.stderr);
      assert.match(JSON.parse(result.stdout).text, scenario.expected);
    } else {
      assert.equal(result.code, 1);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /"code":"denied"/);
    }
  }
}));

test('legacy caller configuration defaults customer access to denied', async () => withDevelopment(async context => {
  for (const caller of context.config.callers) delete caller.customerIds;
  await writeFile(context.configFile, JSON.stringify(context.config));
  await context.start('discovery');
  await context.start('fixtures');
  const result = await completeNode(context.directory, context.cli('agent', [
    '--caller', 'alice', '--prompt', 'Balance for customer 456', '--model-module', scriptedModel, '--json',
  ]));
  assert.equal(result.code, 1);
  assert.match(result.stderr, /"code":"denied"/);
}));

test('scripted billing requests ask for missing IDs before selecting a tool', async () => withDevelopment(async context => {
  await context.start('discovery');
  for (const prompt of ['Show payment history', 'List invoices', 'What is the account balance?', 'Show invoice details']) {
    const result = await completeNode(context.directory, context.cli('agent', [
      '--caller', 'alice', '--prompt', prompt, '--model-module', scriptedModel, '--json',
    ]));
    assert.equal(result.code, 0, result.stderr);
    assert.match(JSON.parse(result.stdout).text, /Supply a (customer|invoice) ID/);
    assert.deepEqual(JSON.parse(result.stdout).selected, []);
  }
}));

test('expanded runtime validates arguments and blocks unauthorized resources before provider calls', async () => {
  const { startFixture } = await import('./fixture.ts');
  const { alice, fixtureRuntime } = await import('./host.ts');
  const fixture = await startFixture();
  const runtime = fixtureRuntime(fixture);
  try {
    await runtime.task(alice, 'billing-validation', async task => {
      for (const scenario of scenarios) {
        const tool = await task.select(`billing.${scenario.name}`, '1.0');
        await assert.rejects(tool.call({ ...scenario.args, unexpected: true }), { code: 'invalid_arguments' });
        if (scenario.name !== 'payment_terms') {
          await assert.rejects(tool.call({}), { code: 'invalid_arguments' });
          const key = scenario.name === 'list_invoices' || scenario.name === 'account_balance' ? 'customer_id' : 'invoice_id';
          await assert.rejects(tool.call({ [key]: 'unknown' }), { code: 'denied' });
        }
      }
    });
    assert.equal(fixture.counts.invoice, 0);
    assert.equal(fixture.counts.policyRequests, 0);
  } finally { await runtime.close(); await fixture.close(); }
});
