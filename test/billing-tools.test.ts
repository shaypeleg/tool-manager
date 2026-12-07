import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { completeNode, scriptedModel, withDevelopment } from './developer-test-utils.ts';
import { additionalBillingResult, sampleClients, sampleInvoices } from '../src/developer/billing.ts';

const scenarios = [
  { name: 'invoice_details', prompt: 'Show details for invoice 123', args: { invoice_id: '123' }, expected: /issued 2026-11-15, due 2026-12-15.*200\.00.*74\.50.*125\.50/, path: '/invoices/123/details' },
  { name: 'list_invoices', prompt: 'List invoices for customer 456', args: { customer_id: '456' }, expected: /123, open, USD 125\.50 due 2026-12-15/, path: '/customers/456/invoices' },
  { name: 'list_invoices', prompt: 'List invoices for client 457', args: { customer_id: '457' }, expected: /127, open, USD 165\.50 due 2026-12-15/, path: '/customers/457/invoices' },
  { name: 'list_invoices', prompt: 'List all invoices for all clients', args: { customer_id: 'all' }, expected: /142, open, USD 600\.00 due 2026-12-31/, path: '/customers/all/invoices' },
  { name: 'list_clients', prompt: 'List all clients', args: {}, expected: /456: Northstar Studio.*460: Willow Foods/, path: '/customers' },
  { name: 'payment_history', prompt: 'Show payment history for invoice 123', args: { invoice_id: '123' }, expected: /USD 74\.50 received 2026-11-20/, path: '/invoices/123/payments' },
  { name: 'account_balance', prompt: 'What is the account balance for customer 456?', args: { customer_id: '456' }, expected: /USD 775\.50 outstanding across 3 open/, path: '/customers/456/balance' },
  { name: 'payment_terms', prompt: 'What are the payment terms?', args: {}, expected: /due 30 days.*bank_transfer, card/ },
];

test('simulation has five named clients with four consistent invoices each', () => {
  assert.equal(sampleClients.length, 5);
  assert.equal(sampleInvoices.length, 20);
  assert.equal(new Set(sampleInvoices.map(invoice => invoice.invoice_id)).size, 20);
  for (const client of sampleClients) {
    const invoices = sampleInvoices.filter(invoice => invoice.customer_id === client.customer_id);
    assert.equal(invoices.length, 4);
    assert.equal(invoices.filter(invoice => invoice.status === 'paid').length, 1);
    for (const invoice of invoices) {
      assert.equal(invoice.amount_total - invoice.amount_paid, invoice.amount_due);
      const history = additionalBillingResult('payment_history', { invoice_id: invoice.invoice_id })!;
      assert.equal((history.payments as Array<{ amount: number }>).reduce((sum, payment) => sum + payment.amount, 0), invoice.amount_paid);
    }
    assert.equal(additionalBillingResult('account_balance', { customer_id: client.customer_id })!.amount_due,
      invoices.reduce((sum, invoice) => sum + invoice.amount_due, 0));
  }
  assert.equal(additionalBillingResult('list_invoices', {}), undefined);
  assert.equal(additionalBillingResult('list_invoices', { customer_id: '' }), undefined);
  assert.equal(additionalBillingResult('list_invoices', { customer_id: 'unknown' }), undefined);
});

test('standalone WxO fixtures agree with the client runtime simulation', context => {
  const result = spawnSync(process.env.PYTHON || 'python3', ['-B', '-c', `
import json, runpy, sys, types
for name in ['ibm_watsonx_orchestrate', 'ibm_watsonx_orchestrate.agent_builder', 'ibm_watsonx_orchestrate.agent_builder.tools']:
    sys.modules[name] = types.ModuleType(name)
sys.modules['ibm_watsonx_orchestrate.agent_builder.tools'].tool = lambda: lambda function: function
data = runpy.run_path(sys.argv[1])
try:
    data['tool_manager_list_sample_invoices']()
    raise AssertionError('Missing client selection was accepted')
except TypeError:
    pass
print(json.dumps({'clients': data['tool_manager_list_sample_clients']()['clients'],
    'invoices': data['tool_manager_list_sample_invoices']('all')['invoices'],
    'unknown': data['tool_manager_list_sample_invoices']('unknown')['found']}))
`, new URL('../deploy/wxo/billing_tools.py', import.meta.url).pathname], { encoding: 'utf8' });
  if (result.error && 'code' in result.error && result.error.code === 'ENOENT') { context.skip('Python is not installed'); return; }
  if (result.status === 69 && /Xcode license agreements/.test(result.stderr)) { context.skip('System Python is unavailable; set PYTHON to an installed interpreter'); return; }
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.deepEqual(data.clients, sampleClients);
  assert.deepEqual(data.invoices, sampleInvoices);
  assert.equal(data.unknown, false);
});

test('a caller limited to one client cannot list other clients or request all clients', async () => withDevelopment(async context => {
  const alice = context.config.callers.find((caller: { name: string }) => caller.name === 'alice');
  alice.customerIds = ['456'];
  await writeFile(context.configFile, JSON.stringify(context.config));
  await context.start('discovery'); await context.start('fixtures');
  for (const prompt of ['List all clients', 'List all invoices for all clients', 'List invoices for client 457']) {
    const result = await completeNode(context.directory, context.cli('agent', ['--caller', 'alice', '--prompt', prompt, '--model-module', scriptedModel, '--json']));
    assert.equal(result.code, 1);
    assert.match(result.stderr, /"code":"denied"/);
  }
  const permitted = await completeNode(context.directory, context.cli('agent', ['--caller', 'alice', '--prompt', 'List invoices for client 456', '--model-module', scriptedModel, '--json']));
  assert.equal(permitted.code, 0, permitted.stderr);
  assert.match(JSON.parse(permitted.stdout).text, /123, open/);
}));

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
      if (/123|456/.test(scenario.path)) assert.equal((await context.request('fixtures', scenario.path.replace(/123|456/, 'unknown'), { headers })).status, 404);
    }
  }
  const headers = { authorization: `Bearer ${context.env.TOOL_MANAGER_PROVIDER_TOKEN}` };
  const details = JSON.parse((await context.request('fixtures', '/invoices/123/details', { headers })).body);
  const balance = JSON.parse((await context.request('fixtures', '/customers/456/balance', { headers })).body);
  const history = JSON.parse((await context.request('fixtures', '/invoices/123/payments', { headers })).body);
  const listing = JSON.parse((await context.request('fixtures', '/customers/456/invoices', { headers })).body);
  assert.equal(details.amount_total - details.amount_paid, details.amount_due);
  assert.equal(balance.amount_due, listing.invoices.reduce((sum: number, invoice: { amount_due: number }) => sum + invoice.amount_due, 0));
  assert.equal(history.payments[0].amount, details.amount_paid);
  assert.equal(listing.invoices.length, 4);
  assert.deepEqual(listing.invoices[0], details);
  const all = JSON.parse((await context.request('fixtures', '/customers/all/invoices', { headers })).body);
  assert.equal(all.invoices.length, 20);
  for (const path of ['/customers/all/invoices?customer_id=456', '/customers/456/invoices?unexpected=456']) {
    assert.equal((await context.request('fixtures', path, { headers })).status, 400);
  }
  assert.equal((await context.request('fixtures', '/customers/unknown/invoices', { headers })).status, 404);
  assert.equal((await context.request('fixtures', '/invoices', { headers })).status, 404);
  assert.equal((await context.request('fixtures', '/invoices/unknown', { headers })).status, 404);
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
        if (!['payment_terms', 'list_clients'].includes(scenario.name)) {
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
