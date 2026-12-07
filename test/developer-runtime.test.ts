import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:net';
import { test } from 'node:test';
import { completeNode, entrypoint, repository, scriptedModel, withDevelopment } from './developer-test-utils.ts';

test('developer init preserves existing env and repeat execution preserves private artifacts', async () => {
  const saved = 'SYNTHETIC_KEEP=preserved-user-value\n';
  await withDevelopment(async context => {
    assert.equal(await readFile(join(context.directory, '.env'), 'utf8'), saved);
    const paths = ['development.json', 'catalog.json', 'services.env', 'tls/certificate.pem', 'tls/key.pem'];
    const fingerprints = await Promise.all(paths.map(async path => createHash('sha256').update(await readFile(join(context.directory, '.local', path))).digest('hex')));
    const repeated = await completeNode(context.directory, [entrypoint, 'init']);
    assert.equal(repeated.code, 0);
    assert.equal(repeated.stdout.includes('setup preserved'), true);
    const after = await Promise.all(paths.map(async path => createHash('sha256').update(await readFile(join(context.directory, '.local', path))).digest('hex')));
    assert.deepEqual(after, fingerprints);
    for (const path of paths) assert.equal((await stat(join(context.directory, '.local', path))).mode & 0o777, 0o600);
    assert.equal((await stat(join(context.directory, '.local'))).mode & 0o777, 0o700);
    assert.equal((await stat(join(context.directory, '.local/tls'))).mode & 0o777, 0o700);
    for (const value of Object.values(context.env).filter((value): value is string => typeof value === 'string')) assert.equal((context.initialized.stdout + context.initialized.stderr + repeated.stdout + repeated.stderr).includes(value), false);
  }, directory => writeFile(join(directory, '.env'), saved, { mode: 0o600 }));
});

test('developer init refuses a partial setup without overwriting it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-partial-'));
  try {
    await mkdir(join(directory, '.local'));
    const partial = '{"private":"synthetic-partial-value"}\n';
    await writeFile(join(directory, '.local/development.json'), partial);
    const result = await completeNode(directory, [entrypoint, 'init']);
    assert.equal(result.code, 2);
    assert.equal(result.stderr.includes('"code":"setup_incomplete"'), true);
    assert.equal(result.stderr.includes('synthetic-partial-value'), false);
    assert.equal(await readFile(join(directory, '.local/development.json'), 'utf8'), partial);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('agent rejects blank prompts before reading configuration or importing a model', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-preflight-'));
  try {
    const marker = join(directory, 'model-imported');
    const model = join(directory, 'marker-model.mjs');
    await writeFile(model, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'imported');\nexport default {};\n`);
    for (const args of [
      ['--prompt', '   ', '--interactive'],
      ['--prompt', '', '--interactive'],
      ['--prompt', '   '],
      ['--prompt', ''],
    ]) {
      const result = await completeNode(directory, [entrypoint, 'agent', '--caller', 'alice', '--model-module', model, ...args]);
      assert.equal(result.code, 2);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr.includes('"code":"invalid_arguments"'), true);
      assert.equal(result.stderr.includes('missing_config'), false);
      await assert.rejects(stat(marker), { code: 'ENOENT' });
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('an explicitly empty model module fails instead of importing the environment module', async () => withDevelopment(async context => {
  const marker = join(context.directory, 'model-imported');
  const model = join(context.directory, 'marker-model.mjs');
  await writeFile(model, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'imported');\nexport default {};\n`);
  const result = await completeNode(context.directory, context.cli('agent', [
    '--caller', 'alice', '--prompt', 'How much is due on invoice 123?', '--model-module', '',
  ]), undefined, { TOOL_MANAGER_MODEL_MODULE: model });
  assert.equal(result.code, 2);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.includes('Model setup required (invalid_arguments).'), true);
  await assert.rejects(stat(marker), { code: 'ENOENT' });
}));

test('init validates malformed ports before preserving an existing setup', async () => withDevelopment(async context => {
  const paths = ['.env', '.local/development.json', '.local/catalog.json', '.local/services.env', '.local/tls/certificate.pem', '.local/tls/key.pem'];
  const fingerprints = () => Promise.all(paths.map(async path => createHash('sha256').update(await readFile(join(context.directory, path))).digest('hex')));
  const before = await fingerprints();
  for (const flag of ['--discovery-port', '--fixtures-port']) {
    for (const value of ['', 'invalid', '8443suffix', '0', '65536']) {
      const result = await completeNode(context.directory, [entrypoint, 'init', flag, value]);
      assert.equal(result.code, 2);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr.includes('"code":"invalid_arguments"'), true);
      assert.deepEqual(await fingerprints(), before);
    }
  }
}));

test('secret and local artifact patterns are ignored while safe examples are eligible', () => {
  const ignored = spawnSync('git', ['check-ignore', '--no-index', '.env', '.env.private', '.local/services.env', 'secrets.json', 'secrets/token.json', 'generated.key', 'generated.pem', 'generated.p12', 'generated.pfx'], { cwd: repository, encoding: 'utf8' });
  assert.equal(ignored.status, 0);
  assert.deepEqual(ignored.stdout.trim().split('\n'), ['.env', '.env.private', '.local/services.env', 'secrets.json', 'secrets/token.json', 'generated.key', 'generated.pem', 'generated.p12', 'generated.pfx']);
  const examples = spawnSync('git', ['check-ignore', '--no-index', '.env.example', 'config/development.example.json', 'config/services.env.example'], { cwd: repository, encoding: 'utf8' });
  assert.equal(examples.status, 1);
  assert.equal(examples.stdout, '');
});

test('standalone services resolve only role secrets and inspection trusts the generated CA without model configuration', async () => withDevelopment(async context => {
  await writeFile(join(context.directory, '.env'), 'NODE_OPTIONS=--not-a-real-node-option\nTOOL_MANAGER_API_KEY=synthetic-model-secret\n');
  const discovery = await context.start('discovery', { TOOL_MANAGER_ALICE_TOKEN: context.env.TOOL_MANAGER_ALICE_TOKEN!, TOOL_MANAGER_BOB_TOKEN: context.env.TOOL_MANAGER_BOB_TOKEN! });
  assert.deepEqual(JSON.parse((await context.request('discovery', '/healthz')).body), { status: 'ok' });
  assert.deepEqual(JSON.parse((await context.request('discovery', '/readyz')).body), { status: 'ready' });
  const beforeProviders = await completeNode(context.directory, context.cli('inspect', ['--caller', 'bob', '--json']));
  assert.equal(beforeProviders.code, 0, beforeProviders.stderr);
  assert.deepEqual(JSON.parse(beforeProviders.stdout).health, { discovery: 'ready', fixtures: 'unavailable' });
  const fixtures = await context.start('fixtures', { TOOL_MANAGER_PROVIDER_TOKEN: context.env.TOOL_MANAGER_PROVIDER_TOKEN! });
  const inspected = await completeNode(context.directory, context.cli('inspect', ['--caller', 'bob', '--json']));
  assert.equal(inspected.code, 0, inspected.stderr);
  const result = JSON.parse(inspected.stdout);
  assert.deepEqual(result.health, { discovery: 'ready', fixtures: 'ready' });
  assert.deepEqual(result.tools.map((tool: { id: string }) => tool.id).sort(), ["billing.account_balance","billing.dispute_policy","billing.invoice_details","billing.list_clients","billing.list_invoices","billing.lookup_invoice","billing.payment_history","billing.payment_terms"]);
  assert.equal(JSON.stringify(result).includes('billing.restricted'), false);
  for (const value of Object.values(context.env).filter((value): value is string => typeof value === 'string')) assert.equal((discovery.stderr + fixtures.stderr + inspected.stdout + inspected.stderr).includes(value), false);
}));

test('thin CLI executes both protocols and denies Bob invoice access with safe diagnostics', async () => withDevelopment(async context => {
  await context.start('discovery');
  await context.start('fixtures');
  const marker = 'synthetic-sensitive-task-marker';
  const invoice = await completeNode(context.directory, context.cli('agent', ['--caller', 'alice', '--prompt', `How much is due on invoice 123? ${marker}`, '--model-module', scriptedModel, '--json']));
  assert.equal(invoice.code, 0, invoice.stderr);
  const invoiceAnswer = JSON.parse(invoice.stdout);
  assert.equal(invoiceAnswer.text, 'Scripted example. Invoice 123 has USD 125.50 due.');
  assert.deepEqual(invoiceAnswer.selected, [{ id: 'billing.lookup_invoice', version: '1.2' }]);
  assert.equal(invoiceAnswer.metrics.inputTokens, null);
  const policy = await completeNode(context.directory, context.cli('agent', ['--caller', 'bob', '--prompt', 'How long can customers dispute an invoice?', '--model-module', scriptedModel, '--json']));
  assert.equal(policy.code, 0, policy.stderr);
  assert.equal(JSON.parse(policy.stdout).text, 'Scripted example. Customers have 30 days to dispute an invoice.');
  assert.deepEqual(JSON.parse(policy.stdout).selected, [{ id: 'billing.dispute_policy', version: '1.0' }]);
  const denied = await completeNode(context.directory, context.cli('agent', ['--caller', 'bob', '--prompt', 'How much is due on invoice 123?', '--model-module', scriptedModel, '--json']));
  assert.equal(denied.code, 1);
  assert.equal(denied.stdout, '');
  assert.equal(denied.stderr.includes('"code":"denied"'), true);
  const diagnostic = invoice.stderr + policy.stderr + denied.stderr;
  assert.equal(diagnostic.includes(marker), false);
  assert.equal(diagnostic.includes('"amount_due"'), false);
  for (const value of Object.values(context.env).filter((value): value is string => typeof value === 'string')) assert.equal(diagnostic.includes(value), false);
}));

test('interactive CLI treats each nonempty line as a new task and exits on EOF', async () => withDevelopment(async context => {
  await context.start('discovery');
  await context.start('fixtures');
  const result = await completeNode(context.directory, context.cli('agent', ['--caller', 'alice', '--interactive', '--model-module', scriptedModel, '--json']),
    '\nHow much is due on invoice 123?\n\nHow long can customers dispute an invoice?\n');
  assert.equal(result.code, 0, result.stderr);
  const answers = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(answers.length, 2);
  assert.deepEqual(answers.map(answer => answer.selected), [[{ id: 'billing.lookup_invoice', version: '1.2' }], [{ id: 'billing.dispute_policy', version: '1.0' }]]);
  assert.deepEqual(answers.map(answer => answer.metrics.turns), [3, 3]);
  assert.equal(answers[0].text, 'Scripted example. Invoice 123 has USD 125.50 due.');
  assert.equal(answers[1].text, 'Scripted example. Customers have 30 days to dispute an invoice.');
}));

test('service HTTP admission rejects unexpected headers, oversized bodies and unsupported routes', async () => withDevelopment(async context => {
  await context.start('discovery');
  const invalidHost = await context.request('discovery', '/discovery', { headers: { host: 'attacker.invalid' } });
  assert.equal(invalidHost.status, 403);
  assert.deepEqual(JSON.parse(invalidHost.body), { error: 'invalid_host' });
  const invalidOrigin = await context.request('discovery', '/discovery', { headers: { origin: 'https://attacker.invalid' } });
  assert.equal(invalidOrigin.status, 403);
  assert.deepEqual(JSON.parse(invalidOrigin.body), { error: 'invalid_origin' });
  const oversized = await context.request('discovery', '/discovery', { method: 'POST', headers: { 'content-type': 'application/json' }, body: ' '.repeat(70_000), chunked: true });
  assert.equal(oversized.status, 413);
  assert.deepEqual(JSON.parse(oversized.body), { error: 'request_too_large' });
  const malformed = await context.request('discovery', '/discovery', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{broken' });
  assert.equal(malformed.status, 400);
  assert.deepEqual(JSON.parse(malformed.body), { error: 'invalid_json' });
  assert.equal((await context.request('discovery', '/unknown')).status, 404);
  assert.equal((await context.request('discovery', '/healthz', { method: 'PUT' })).status, 405);
  const unauthorized = await context.request('discovery', '/discovery', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(unauthorized.status, 401);
  assert.deepEqual(JSON.parse((await context.request('discovery', '/readyz')).body), { status: 'ready' });
}));

test('bad configuration, caller, secret and catalog failures remain fixed and non-sensitive', async () => withDevelopment(async context => {
  const help = await completeNode(context.directory, [entrypoint, 'agent', '--help']);
  assert.equal(help.code, 0);
  assert.equal(help.stdout.includes('Developer runtime commands'), true);
  const checked = await completeNode(context.directory, context.cli('service', ['discovery', '--check']));
  assert.equal(checked.code, 0, checked.stderr);
  assert.deepEqual(JSON.parse(checked.stdout), { status: 'valid', role: 'discovery' });
  const unknown = await completeNode(context.directory, context.cli('agent', ['--caller', 'unknown', '--prompt', 'invoice 123', '--model-module', scriptedModel]));
  assert.equal(unknown.code, 2);
  assert.equal(unknown.stderr.includes('"code":"unknown_caller"'), true);
  const missingSecret = await completeNode(context.directory, [entrypoint, 'service', 'fixtures', '--check']);
  assert.equal(missingSecret.code, 2);
  assert.equal(missingSecret.stderr.includes('"code":"missing_secret"'), true);
  const missingConfig = await completeNode(context.directory, [entrypoint, 'service', 'fixtures', '--config', 'synthetic-private-path.json']);
  assert.equal(missingConfig.code, 2);
  assert.equal(missingConfig.stderr.includes('"code":"missing_config"'), true);
  assert.equal(missingConfig.stderr.includes('synthetic-private-path'), false);
  await writeFile(context.configFile, '{"secret":"synthetic-private-config"}');
  const malformed = await completeNode(context.directory, context.cli('service', ['discovery', '--check']));
  assert.equal(malformed.code, 2);
  assert.equal(malformed.stderr.includes('"code":"invalid_config"'), true);
  assert.equal(malformed.stderr.includes('synthetic-private-config'), false);
  await writeFile(context.configFile, JSON.stringify(context.config));
  await writeFile(join(context.directory, '.local/catalog.json'), '{"private":"synthetic-private-catalog"}');
  const badCatalog = await completeNode(context.directory, context.cli('service', ['discovery', '--check']));
  assert.equal(badCatalog.code, 2);
  assert.equal(badCatalog.stderr.includes('"code":"invalid_catalog"'), true);
  assert.equal(badCatalog.stderr.includes('synthetic-private-catalog'), false);
}));

test('SIGTERM closes standalone listeners within the configured shutdown bound', async () => withDevelopment(async context => {
  const discovery = await context.start('discovery');
  const fixtures = await context.start('fixtures');
  assert.equal((await context.request('discovery', '/healthz')).status, 200);
  assert.equal((await context.request('fixtures', '/healthz')).status, 200);
  const began = performance.now();
  const stopped = await Promise.all([discovery.stop(), fixtures.stop()]);
  assert.deepEqual(stopped.map(result => result.code), [0, 0]);
  assert.equal(performance.now() - began < 7000, true);
  await assert.rejects(context.request('discovery', '/healthz'));
  await assert.rejects(context.request('fixtures', '/healthz'));
  assert.equal(discovery.stderr.includes('"event":"service_stopped"'), true);
  assert.equal(fixtures.stderr.includes('"event":"service_stopped"'), true);
}));

test('foreground group SIGINT tolerates launcher forwarding while the service drains', async () => withDevelopment(async context => {
  const discovery = await context.start('discovery');
  assert.equal((await context.request('discovery', '/readyz')).status, 200);
  assert.equal(typeof discovery.child.pid, 'number');
  const began = performance.now();
  process.kill(-discovery.child.pid!, 'SIGINT');
  const stopped = await Promise.race([discovery.done, new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error('group_interrupt_timeout')), 7000); timer.unref();
  })]);
  assert.equal(stopped.code, 0);
  assert.equal(performance.now() - began < 7000, true);
  assert.equal(discovery.stderr.includes('"event":"service_stopped"'), true);
  await assert.rejects(context.request('discovery', '/healthz'));
}));

test('SIGTERM bounds shutdown with a raw connection stalled before the TLS handshake', async () => withDevelopment(async context => {
  context.config.shutdownMs = 200;
  await writeFile(context.configFile, JSON.stringify(context.config));
  for (const role of ['discovery', 'fixtures'] as const) {
    const service = await context.start(role);
    const socket = connect({ host: '127.0.0.1', port: role === 'discovery' ? context.discoveryPort : context.fixturesPort });
    socket.on('error', () => {});
    try {
      await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
      const disconnected = new Promise<void>(resolve => socket.once('close', () => resolve()));
      const began = performance.now();
      const stopped = await service.stop();
      assert.equal(stopped.code, 0);
      assert.equal(performance.now() - began < 1500, true);
      assert.equal(service.stderr.includes('"event":"service_stopped"'), true);
      await disconnected;
      await assert.rejects(context.request(role, '/healthz'));
    } finally { socket.destroy(); }
  }
}));
