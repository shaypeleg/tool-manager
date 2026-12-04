import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { initializeDevelopment } from '../src/developer/config.ts';

const usage = 'Usage: npm run verify:container -- --image LOCAL_IMAGE';
const prefix = `tool-manager-verify-${randomUUID()}`;
const run = {
  imageId: undefined, scratch: undefined, interruption: undefined, outcome: 'failed',
  containers: new Set(), volumes: new Set(), children: new Set(), diagnostics: [], checks: [],
  names: Object.fromEntries(['identity', 'help', 'server-setup', 'client-setup', 'fixtures', 'discovery', 'ready', 'client-files', 'inspect', 'invoice', 'policy', 'denied']
    .map(role => [role, `${prefix}-${role}`])),
};
let stage = 'arguments';
class VerificationError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function interrupt(signal) {
  run.interruption ??= signal;
  for (const child of run.children) child.kill('SIGKILL');
}
const onInterrupt = () => interrupt('SIGINT');
const onTerminate = () => interrupt('SIGTERM');
process.on('SIGINT', onInterrupt);
process.on('SIGTERM', onTerminate);

function engine(args, { timeout = 20_000, cleanup = false, codes = [0] } = {}) {
  if (run.interruption && !cleanup) return Promise.reject(new VerificationError('interrupted'));
  return new Promise((resolve, reject) => {
    const child = spawn('podman', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    if (!cleanup) run.children.add(child);
    let stdout = '', stderr = '', bytes = 0, failure;
    const timer = setTimeout(() => { failure = 'engine_timeout'; child.kill('SIGKILL'); }, timeout);
    const capture = target => chunk => {
      bytes += chunk.length;
      if (bytes > 1_048_576) { failure = 'engine_output_limit'; child.kill('SIGKILL'); return; }
      if (target === 'stdout') stdout += chunk; else stderr += chunk;
    };
    child.stdout.on('data', capture('stdout'));
    child.stderr.on('data', capture('stderr'));
    child.once('error', () => { clearTimeout(timer); run.children.delete(child); reject(new VerificationError('engine_unavailable')); });
    child.once('close', code => {
      clearTimeout(timer); run.children.delete(child);
      if (failure || !cleanup && run.interruption) reject(new VerificationError(failure ?? 'interrupted'));
      else if (!codes.includes(code)) reject(new VerificationError('engine_command_failed'));
      else resolve({ code, stdout, stderr });
    });
  });
}
function container(role, args) {
  const name = run.names[role];
  run.containers.add(name);
  return ['--name', name, '--pull=never', ...args];
}
async function imageCommand(role, args, { environment, volume, network = 'none', node = false, codes = [0], timeout } = {}) {
  const options = container(role, ['--network', network, '--read-only']);
  if (environment) options.push('--env-file', environment);
  if (volume) options.push('--volume', `${volume}:/run/verify:ro`);
  if (node) options.push('--entrypoint', 'node');
  const result = await engine(['run', ...options, run.imageId, ...args], { codes, timeout });
  run.diagnostics.push(result.stderr);
  return result;
}
async function setupVolume(role, source, volume, uid, gid) {
  run.volumes.add(volume);
  await engine(['volume', 'create', volume]);
  const program = `const fs=require('node:fs');function own(p){const s=fs.lstatSync(p);fs.chownSync(p,${uid},${gid});fs.chmodSync(p,s.isDirectory()?0o700:0o600);if(s.isDirectory())for(const n of fs.readdirSync(p))own(p+'/'+n)}own('/run/verify')`;
  const options = container(role, ['--network', 'none', '--user', '0', '--read-only', '--volume', `${volume}:/run/verify`, '--entrypoint', 'node']);
  await engine(['create', ...options, run.imageId, '-e', program]);
  await engine(['cp', `${source}/.`, `${run.names[role]}:/run/verify`]);
  await engine(['start', '--attach', run.names[role]]);
  const state = JSON.parse((await engine(['inspect', '--format', '{{json .State}}', run.names[role]])).stdout);
  assert.equal(state.ExitCode, 0);
}
async function service(role, environment, volume, network) {
  const options = container(role, ['--network', network, '--read-only', '--env-file', environment, '--volume', `${volume}:/run/verify:ro`]);
  await engine(['run', '--detach', ...options, run.imageId, 'service', role, '--config', '/run/verify/development.json']);
}
async function stopService(role, shutdownMs) {
  const began = performance.now();
  await engine(['kill', '--signal', 'TERM', run.names[role]]);
  const result = await engine(['wait', run.names[role]], { timeout: shutdownMs + 5000 });
  assert.equal(result.stdout.trim(), '0');
  assert.ok(performance.now() - began < shutdownMs + 5000);
  const captured = await engine(['logs', run.names[role]]);
  run.diagnostics.push(captured.stdout, captured.stderr);
  const events = (captured.stdout + captured.stderr).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const ready = events.findIndex(event => event.event === 'service_ready' && event.role === role);
  const stopping = events.findIndex(event => event.event === 'service_stopping' && event.role === role);
  const stopped = events.findIndex(event => event.event === 'service_stopped' && event.role === role);
  assert.ok(ready >= 0 && stopping > ready && stopped > stopping);
}
async function cleanup() {
  const deadline = performance.now() + 45_000;
  const recovery = [];
  const attempt = async args => {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new VerificationError('cleanup_timeout');
    return engine(args, { cleanup: true, timeout: Math.min(10_000, remaining), codes: [0, 1] });
  };
  for (const name of [...run.containers].reverse()) {
    try {
      await attempt(['rm', '--force', '--ignore', name]);
      if ((await attempt(['container', 'exists', name])).code !== 1) recovery.push(name);
    } catch { recovery.push(name); }
  }
  for (const name of [...run.volumes].reverse()) {
    try {
      if ((await attempt(['volume', 'exists', name])).code === 0) await attempt(['volume', 'rm', name]);
      if ((await attempt(['volume', 'exists', name])).code !== 1) recovery.push(name);
    } catch { recovery.push(name); }
  }
  if (run.scratch) {
    try { await rm(run.scratch, { recursive: true, force: true }); }
    catch { recovery.push(run.scratch); }
  }
  return recovery;
}
async function verify(image) {
  stage = 'image';
  await engine(['info', '--format', 'json']);
  const inspected = await engine(['image', 'inspect', image], { codes: [0, 125] });
  if (inspected.code !== 0) throw new VerificationError('image_missing');
  const metadata = JSON.parse(inspected.stdout);
  assert.ok(Array.isArray(metadata) && metadata.length === 1 && /^(sha256:)?[a-f0-9]{64}$/.test(metadata[0].Id));
  Object.defineProperty(run, 'imageId', { value: metadata[0].Id.replace(/^sha256:/, ''), writable: false });
  const identity = await imageCommand('identity', ['-e', `const fs=require('node:fs');for(const p of ['/app/.env','/app/.local','/app/secrets','/app/test','/app/src','/app/scripts','/app/.git'])if(fs.existsSync(p))process.exit(1);console.log(JSON.stringify({uid:process.getuid(),gid:process.getgid()}))`], { node: true });
  const { uid, gid } = JSON.parse(identity.stdout);
  assert.ok(Number.isInteger(uid) && uid > 0 && Number.isInteger(gid) && gid >= 0);
  const help = await imageCommand('help', ['--help']);
  for (const word of ['service', 'agent', 'inspect', '--model-module']) assert.ok(help.stdout.includes(word));
  run.checks.push('image_help_nonroot_and_private_file_exclusion');

  stage = 'configuration';
  run.scratch = await mkdtemp(join(tmpdir(), `${prefix}-`));
  await chmod(run.scratch, 0o700);
  await initializeDevelopment(run.scratch);
  const generated = join(run.scratch, '.local');
  const values = parseEnv(await readFile(join(generated, 'services.env'), 'utf8'));
  const credentials = ['TOOL_MANAGER_ALICE_TOKEN', 'TOOL_MANAGER_BOB_TOKEN', 'TOOL_MANAGER_PROVIDER_TOKEN'];
  for (const key of credentials) assert.match(values[key], /^[0-9a-f-]{36}$/);
  const serverSource = join(run.scratch, 'server');
  const clientSource = join(run.scratch, 'client');
  for (const directory of [serverSource, clientSource]) {
    await mkdir(join(directory, 'tls'), { recursive: true, mode: 0o700 });
    for (const path of ['development.json', 'catalog.json', 'tls/certificate.pem']) await copyFile(join(generated, path), join(directory, path));
  }
  await copyFile(join(generated, 'tls/key.pem'), join(serverSource, 'tls/key.pem'));
  const environments = {};
  for (const [role, keys] of Object.entries({ discovery: credentials.slice(0, 2), fixtures: credentials.slice(2), alice: [credentials[0], credentials[2]], bob: [credentials[1], credentials[2]], inspect: [credentials[1]] })) {
    environments[role] = join(run.scratch, `${role}.env`);
    await writeFile(environments[role], keys.map(key => `${key}=${values[key]}`).join('\n') + '\nNODE_EXTRA_CA_CERTS=/run/verify/tls/certificate.pem\n', { mode: 0o600 });
  }
  const serverVolume = `${prefix}-server`, clientVolume = `${prefix}-client`;
  await setupVolume('server-setup', serverSource, serverVolume, uid, gid);
  await setupVolume('client-setup', clientSource, clientVolume, uid, gid);
  const clientFiles = await imageCommand('client-files', ['-e', `const fs=require('node:fs');for(const p of ['development.json','catalog.json','tls/certificate.pem'])fs.accessSync('/run/verify/'+p,fs.constants.R_OK);if(fs.existsSync('/run/verify/tls/key.pem'))process.exit(1);console.log('public-client-files-only')`], { node: true, volume: clientVolume });
  assert.equal(clientFiles.stdout.trim(), 'public-client-files-only');
  run.checks.push('private_volume_ownership_and_public_client_files');

  stage = 'readiness';
  await service('fixtures', environments.fixtures, serverVolume, 'none');
  const network = `container:${run.names.fixtures}`;
  await service('discovery', environments.discovery, serverVolume, network);
  const readiness = `const deadline=Date.now()+20000;while(true){try{for(const port of [8443,8444]){const r=await fetch('https://127.0.0.1:'+port+'/readyz',{signal:AbortSignal.timeout(1000)});if(r.status!==200||(await r.json()).status!=='ready')throw Error()}console.log('https-services-ready');break}catch{if(Date.now()>deadline)process.exit(1);await new Promise(r=>setTimeout(r,100))}}`;
  const ready = await imageCommand('ready', ['--input-type=module', '-e', readiness], { node: true, environment: environments.inspect, volume: clientVolume, network, timeout: 25_000 });
  assert.equal(ready.stdout.trim(), 'https-services-ready');
  run.checks.push('independent_https_services_ready');

  stage = 'inspection';
  const cli = (role, args, environment, codes) => imageCommand(role, [...args, '--config', '/run/verify/development.json'], { environment, volume: clientVolume, network, codes });
  const inspectedTools = JSON.parse((await cli('inspect', ['inspect', '--caller', 'bob', '--json'], environments.inspect)).stdout);
  assert.deepEqual(inspectedTools.health, { discovery: 'ready', fixtures: 'ready' });
  const expected = [{"id":"billing.account_balance","version":"1.0"},{"id":"billing.dispute_policy","version":"1.0"},{"id":"billing.invoice_details","version":"1.0"},{"id":"billing.list_invoices","version":"1.0"},{"id":"billing.lookup_invoice","version":"1.2"},{"id":"billing.payment_history","version":"1.0"},{"id":"billing.payment_terms","version":"1.0"}];
  assert.deepEqual(inspectedTools.tools.map(({ id, version }) => ({ id, version })).sort((a, b) => a.id.localeCompare(b.id)), expected);
  assert.ok(!JSON.stringify(inspectedTools).includes('billing.restricted'));
  run.checks.push('caller_catalog_inspection');

  stage = 'scripted_tasks';
  const marker = `private-task-${randomUUID()}`;
  const ask = (role, caller, prompt, codes) => cli(role, ['agent', '--caller', caller, '--prompt', `${prompt} ${marker}`, '--model-module', '/app/examples/scripted-model.mjs', '--json'], environments[caller], codes);
  const invoice = JSON.parse((await ask('invoice', 'alice', 'How much is due on invoice 123?')).stdout);
  const policy = JSON.parse((await ask('policy', 'bob', 'How long can customers dispute an invoice?')).stdout);
  for (const [answer, text, selected] of [
    [invoice, 'Scripted example. Invoice 123 has USD 125.50 due.', [expected[1]]],
    [policy, 'Scripted example. Customers have 30 days to dispute an invoice.', [expected[0]]],
  ]) {
    assert.equal(answer.text, text); assert.deepEqual(answer.selected, selected);
    assert.equal(answer.metrics.inputTokens, null); assert.equal(answer.metrics.outputTokens, null);
  }
  const denied = await ask('denied', 'bob', 'How much is due on invoice 123?', [1]);
  assert.equal(denied.stdout, '');
  assert.ok(denied.stderr.trim().split('\n').some(line => { try { return JSON.parse(line).code === 'denied'; } catch { return false; } }));
  for (const selected of expected) assert.ok(run.diagnostics.some(log => log.split('\n').some(line => {
    try { const event = JSON.parse(line); return event.event === 'task_completed' && event.outcome === 'ok' && event.selected.some(tool => tool.id === selected.id && tool.version === selected.version); } catch { return false; }
  })));
  run.checks.push('literal_scripted_results_versions_usage_and_caller_denial');

  stage = 'shutdown';
  const { shutdownMs } = JSON.parse(await readFile(join(generated, 'development.json'), 'utf8'));
  await stopService('discovery', shutdownMs);
  await stopService('fixtures', shutdownMs);
  const privateKeyLines = (await readFile(join(generated, 'tls/key.pem'), 'utf8')).trim().split('\n').filter(line => !line.startsWith('-----'));
  for (const secret of [...credentials.map(key => values[key]), marker, ...privateKeyLines]) {
    assert.ok(run.diagnostics.every(log => !log.includes(secret)));
  }
  run.checks.push('bounded_sigterm_and_sanitized_operational_logs');
  run.outcome = 'passed';
}

let code;
try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') console.log(usage);
  else {
    if (args.length !== 2 || args[0] !== '--image' || !/^[a-zA-Z0-9][a-zA-Z0-9_./:@-]*$/.test(args[1])) throw new VerificationError('invalid_arguments');
    await verify(args[1]);
  }
} catch (error) { code = error instanceof VerificationError ? error.code : `verification_failed_${stage}`; }
finally {
  const recovery = await cleanup();
  process.off('SIGINT', onInterrupt); process.off('SIGTERM', onTerminate);
  if (process.argv.slice(2).join(' ') !== '--help' || code || recovery.length || run.interruption) {
    const passed = run.outcome === 'passed' && !code && !recovery.length && !run.interruption;
    console.log(JSON.stringify({ mode: 'local-image-scripted', imageId: run.imageId, verdict: passed ? 'verified' : run.interruption ? 'interrupted' : 'failed', stage, code,
      checks: run.checks, cleanup: recovery.length ? 'failed' : 'verified', recovery: recovery.length ? recovery : undefined, liveModel: 'not-run', hosted: 'not-run' }));
    if (!passed) process.exitCode = run.interruption === 'SIGINT' ? 130 : run.interruption ? 143 : code === 'invalid_arguments' ? 2 : 1;
  }
}
