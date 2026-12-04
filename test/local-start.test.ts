import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer as createHTTPS } from 'node:https';
import { connect, createServer as createTCP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { completeNode, startNode, withDevelopment } from './developer-test-utils.ts';

const starter = fileURLToPath(new URL('../scripts/start-development.ts', import.meta.url));
async function withDirectory(body: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-start-test-'));
  try { await body(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
async function closed(context: Parameters<Parameters<typeof withDevelopment>[0]>[0]) {
  await assert.rejects(context.request('fixtures', '/readyz'));
  await assert.rejects(context.request('discovery', '/readyz'));
}

test('starter validates input and serves help before creating local setup', async () => withDirectory(async directory => {
  const help = await completeNode(directory, [starter, '--help']);
  assert.equal(help.code, 0);
  assert.ok(help.stdout.includes('npm start'));
  for (const args of [
    ['--unknown'], ['--scripted', '--model-module', 'secret-module'], ['--caller', 'alice', '--caller', 'bob'],
    ...['--prompt', '--config', '--caller', '--model-module'].flatMap(flag => [[flag, ''], [flag, '   ']]),
  ]) {
    const result = await completeNode(directory, [starter, ...args]);
    assert.equal(result.code, 2);
    assert.ok(result.stderr.includes('invalid_arguments'));
    assert.ok(!result.stderr.includes('secret-module'));
  }
  await assert.rejects(stat(join(directory, '.local')), { code: 'ENOENT' });
  await assert.rejects(stat(join(directory, '.env')), { code: 'ENOENT' });
}));

test('starter creates and preserves default setup and refuses missing custom or partial setup', async () => withDirectory(async directory => {
  const custom = await completeNode(directory, [starter, '--config', 'missing-private-config.json', '--scripted']);
  assert.equal(custom.code, 2);
  assert.ok(custom.stderr.includes('missing_config'));
  assert.ok(!custom.stderr.includes('missing-private-config'));
  await assert.rejects(stat(join(directory, '.local')), { code: 'ENOENT' });
  const first = await completeNode(directory, [starter, '--caller', 'unknown', '--scripted']);
  assert.equal(first.code, 2);
  assert.ok(first.stderr.includes('unknown_caller'));
  const files = ['.env', '.local/development.json', '.local/catalog.json', '.local/services.env', '.local/tls/key.pem', '.local/tls/certificate.pem'];
  const fingerprints = () => Promise.all(files.map(async file => createHash('sha256').update(await readFile(join(directory, file))).digest('hex')));
  const before = await fingerprints();
  const repeated = await completeNode(directory, [starter, '--caller', 'unknown', '--scripted']);
  assert.equal(repeated.code, 2);
  assert.deepEqual(await fingerprints(), before);
  await withDirectory(async partial => {
    await mkdir(join(partial, '.local'));
    await writeFile(join(partial, '.local/development.json'), '{"keep":"synthetic-value"}');
    const result = await completeNode(partial, [starter, '--scripted']);
    assert.equal(result.code, 2);
    assert.ok(result.stderr.includes('setup_incomplete'));
    assert.equal(await readFile(join(partial, '.local/development.json'), 'utf8'), '{"keep":"synthetic-value"}');
  });
}));

test('starter runs scripted prompts with local trust while ignoring model env and closes on EOF', async () => withDevelopment(async context => {
  await writeFile(join(context.directory, '.env'), 'NODE_OPTIONS=--invalid-model-env-option\nTOOL_MANAGER_API_KEY=synthetic-key-never-print\n');
  const result = await completeNode(context.directory, [starter, '--config', context.configFile, '--scripted', '--json'],
    '\nHow much is due on invoice 123?\nHow long can customers dispute an invoice?\n');
  assert.equal(result.code, 0, result.stderr);
  const answers = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(answers.map(answer => answer.text), ['Scripted example. Invoice 123 has USD 125.50 due.', 'Scripted example. Customers have 30 days to dispute an invoice.']);
  assert.deepEqual(answers.map(answer => answer.selected), [[{ id: 'billing.lookup_invoice', version: '1.2' }], [{ id: 'billing.dispute_policy', version: '1.0' }]]);
  assert.ok(!result.stderr.includes('synthetic-key-never-print'));
  assert.equal(result.stderr.split('"event":"service_stopped"').length - 1, 2);
  await closed(context);
}));

test('starter preserves one-shot success, caller denial and missing model exit statuses', async () => withDevelopment(async context => {
  const args = [starter, '--config', context.configFile, '--prompt', 'How much is due on invoice 123?', '--json'];
  const success = await completeNode(context.directory, [...args, '--scripted']);
  assert.equal(success.code, 0, success.stderr);
  assert.equal(JSON.parse(success.stdout).text, 'Scripted example. Invoice 123 has USD 125.50 due.');
  await closed(context);
  const denial = await completeNode(context.directory, [...args, '--scripted', '--caller', 'bob']);
  assert.equal(denial.code, 1);
  assert.equal(denial.stdout, '');
  assert.ok(denial.stderr.includes('"code":"denied"'));
  await closed(context);
  const missing = await completeNode(context.directory, args);
  assert.equal(missing.code, 2);
  assert.equal(missing.stdout, '');
  assert.ok(missing.stderr.includes('Model setup required (missing_base_url).'));
  await closed(context);
}));

test('starter leaves either occupied listener untouched and releases its own partial startup', async () => withDevelopment(async context => {
  for (const role of ['fixtures', 'discovery'] as const) {
    const server = createTCP(socket => socket.end('existing-server'));
    const port = role === 'fixtures' ? context.fixturesPort : context.discoveryPort;
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
    try {
      const result = await completeNode(context.directory, [starter, '--config', context.configFile, '--scripted', '--prompt', 'invoice 123']);
      assert.equal(result.code, 2);
      assert.ok(result.stderr.includes('service_start_failed'));
      assert.equal(server.listening, true);
      const existingResponse = await new Promise<string>((resolve, reject) => {
        const socket = connect(port, '127.0.0.1');
        let body = '';
        socket.on('data', chunk => { body += chunk.toString('utf8'); });
        socket.once('end', () => resolve(body)); socket.once('error', reject);
      });
      assert.equal(existingResponse, 'existing-server');
      await assert.rejects(context.request(role === 'fixtures' ? 'discovery' : 'fixtures', '/healthz'));
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  }
}));

test('starter preserves model env and external CA before the agent starts', async () => withDevelopment(async context => {
  const external = createHTTPS({ cert: await readFile(process.env.TOOL_MANAGER_TEST_CERT!), key: await readFile(process.env.TOOL_MANAGER_TEST_KEY!) }, (_request, response) => response.end('external-ca-ok'));
  await new Promise<void>((resolve, reject) => { external.once('error', reject); external.listen(0, '127.0.0.1', resolve); });
  const address = external.address();
  assert.ok(address && typeof address !== 'string');
  const module = join(context.directory, 'trusted-model.mjs');
  const example = new URL('../examples/scripted-model.mjs', import.meta.url).href;
  await writeFile(module, `import {writeFileSync} from 'node:fs';\nif(process.env.SYNTHETIC_MODEL_SETTING!=='process-wins')throw Error('bad-precedence');\nif(process.env.TOOL_MANAGER_BOB_TOKEN)throw Error('other-caller-leaked');\nif(await(await fetch('https://127.0.0.1:${address.port}')).text()!=='external-ca-ok')throw Error('bad-ca');\nwriteFileSync(${JSON.stringify(join(context.directory, 'trusted-ca-success'))},process.env.NODE_EXTRA_CA_CERTS);\nexport {default} from ${JSON.stringify(example)};\n`);
  await writeFile(join(context.directory, '.env'), `NODE_EXTRA_CA_CERTS=${process.env.TOOL_MANAGER_TEST_CERT!}\nTOOL_MANAGER_MODEL_MODULE=${module}\nSYNTHETIC_MODEL_SETTING=file-value\n`);
  try {
    const result = await completeNode(context.directory, [starter, '--config', context.configFile, '--prompt', 'invoice 123', '--json'], undefined, { SYNTHETIC_MODEL_SETTING: 'process-wins' });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).text, 'Scripted example. Invoice 123 has USD 125.50 due.');
    const temporaryTrust = await readFile(join(context.directory, 'trusted-ca-success'), 'utf8');
    await assert.rejects(stat(temporaryTrust), { code: 'ENOENT' });
    await closed(context);
  } finally { external.closeAllConnections(); await new Promise<void>(resolve => external.close(() => resolve())); }
}));

test('starter closes services on repeated foreground interrupts and startup termination', async () => withDevelopment(async context => {
  for (const duringStartup of [false, true]) {
    const running = startNode(context.directory, [starter, '--config', context.configFile, '--scripted', '--json']);
    try {
      for (let count = 0; count < 500; count++) {
        const ready = duringStartup ? running.stderr.includes('"role":"fixtures"') : running.stderr.includes('"role":"discovery"');
        if (ready) break;
        if (running.exited) assert.fail(running.stderr);
        await delay(10);
      }
      const signal = duringStartup ? 'SIGTERM' : 'SIGINT';
      process.kill(-running.child.pid!, signal);
      process.kill(-running.child.pid!, signal);
      const timer = setTimeout(() => { try { process.kill(-running.child.pid!, 'SIGKILL'); } catch {} }, 7000);
      try { assert.equal((await running.done).code, duringStartup ? 143 : 130); }
      finally { clearTimeout(timer); }
      await closed(context);
    } finally { await running.stop(); }
  }
}));

test('starter trusts configured roots for signed service certificates and closes TCP listeners', async () => withDevelopment(async context => {
  const root = join(context.directory, 'root.pem');
  const rootKey = join(context.directory, 'root.key');
  const leaf = join(context.directory, 'leaf.pem');
  const leafKey = join(context.directory, 'leaf.key');
  const csr = join(context.directory, 'leaf.csr');
  const extensions = join(context.directory, 'leaf.ext');
  await writeFile(extensions, 'subjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=critical,CA:FALSE\n');
  for (const args of [
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '1', '-subj', '/CN=starter-test-root', '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', rootKey, '-out', root],
    ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-keyout', leafKey, '-out', csr],
    ['x509', '-req', '-in', csr, '-CA', root, '-CAkey', rootKey, '-set_serial', '1', '-days', '1', '-sha256', '-extfile', extensions, '-out', leaf],
  ]) assert.equal(spawnSync('openssl', args, { stdio: 'pipe', timeout: 10_000 }).status, 0, 'synthetic_certificate_generation_failed');
  for (const role of ['discovery', 'fixtures'] as const) {
    context.config.listeners[role].certificateFile = leaf;
    context.config.listeners[role].privateKeyFile = leafKey;
  }
  await writeFile(context.configFile, JSON.stringify(context.config));
  await writeFile(join(context.directory, '.env'), `NODE_EXTRA_CA_CERTS=${root}\n`);
  const result = await completeNode(context.directory, [starter, '--config', context.configFile, '--model-module', fileURLToPath(new URL('../examples/scripted-model.mjs', import.meta.url)), '--prompt', 'invoice 123', '--json']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).text, 'Scripted example. Invoice 123 has USD 125.50 due.');
  for (const port of [context.discoveryPort, context.fixturesPort]) {
    await assert.rejects(new Promise<void>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(); });
      socket.once('error', reject);
    }), { code: 'ECONNREFUSED' });
  }
}));

test('starter runs through a repository alias containing spaces', async () => withDevelopment(async context => {
  const alias = join(context.directory, 'project with spaces');
  await symlink(fileURLToPath(new URL('../', import.meta.url)), alias, 'dir');
  const result = await completeNode(context.directory, ['--preserve-symlinks-main', join(alias, 'scripts/start-development.ts'), '--config', context.configFile, '--scripted', '--prompt', 'invoice 123', '--json']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).text, 'Scripted example. Invoice 123 has USD 125.50 due.');
  assert.deepEqual(JSON.parse(result.stdout).selected, [{ id: 'billing.lookup_invoice', version: '1.2' }]);
  await closed(context);
}));
