import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { getCACertificates } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';
import { callerProfile, DeveloperError, initializeDevelopment, readDeveloperConfig, resolveSecret } from '../src/developer/config.ts';
import type { DeveloperConfig } from '../src/developer/config.ts';
import { developerEvent, startDeveloperService } from '../src/developer/service.ts';

type StartOptions = Readonly<{
  config: { kind: 'default' } | { kind: 'explicit'; path: string };
  caller: string;
  input: { kind: 'interactive' } | { kind: 'prompt'; text: string };
  model: { kind: 'configured' } | { kind: 'module'; path: string } | { kind: 'scripted' };
  json: boolean;
}>;
type RunningService = Awaited<ReturnType<typeof startDeveloperService>>;
const usage = `Usage: npm start -- [--scripted | --model-module PATH] [--caller NAME] [--prompt TEXT] [--config PATH] [--json]
Defaults to caller alice and interactive input. Configure a model in .env, or use --scripted for the synthetic billing example.`;
class StartError extends Error {
  readonly code: 'interrupted' | 'readiness_failed' | 'cleanup_failed';
  constructor(code: StartError['code']) { super(code); this.code = code; }
}
function options(): StartOptions | undefined {
  try {
    const parsed = parseArgs({ options: {
      help: { type: 'boolean', short: 'h' }, scripted: { type: 'boolean' }, 'model-module': { type: 'string' },
      caller: { type: 'string' }, prompt: { type: 'string' }, config: { type: 'string' }, json: { type: 'boolean' },
    }, tokens: true });
    const seen = new Set<string>();
    for (const token of parsed.tokens) if (token.kind === 'option') {
      if (seen.has(token.name)) throw new DeveloperError('invalid_arguments');
      seen.add(token.name);
    }
    const values = parsed.values;
    for (const value of Object.values(values)) if (typeof value === 'string' && !value.trim()) throw new DeveloperError('invalid_arguments');
    if (values.scripted && values['model-module'] !== undefined) throw new DeveloperError('invalid_arguments');
    if (values.help) return undefined;
    return {
      config: values.config === undefined ? { kind: 'default' } : { kind: 'explicit', path: values.config },
      caller: values.caller ?? 'alice', input: values.prompt === undefined ? { kind: 'interactive' } : { kind: 'prompt', text: values.prompt },
      model: values.scripted ? { kind: 'scripted' } : values['model-module'] === undefined ? { kind: 'configured' } : { kind: 'module', path: values['model-module'] },
      json: Boolean(values.json),
    };
  } catch { throw new DeveloperError('invalid_arguments'); }
}
async function optionalEnvironment(path: string): Promise<NodeJS.ProcessEnv> {
  try { return parseEnv(await readFile(path, 'utf8')); }
  catch (error) {
    if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return {};
    throw new DeveloperError('invalid_config');
  }
}
async function ready(url: URL, ca: (string | Buffer)[]): Promise<boolean> {
  return new Promise(resolveReady => {
    const request = httpsRequest(url, { ca, agent: false }, response => {
      let body = '';
      response.on('data', (chunk: Buffer) => {
        if (Buffer.byteLength(body) + chunk.length > 2048) request.destroy();
        else body += chunk.toString('utf8');
      });
      response.once('end', () => {
        try { resolveReady(response.statusCode === 200 && JSON.parse(body).status === 'ready'); }
        catch { resolveReady(false); }
      });
      response.once('error', () => resolveReady(false));
    });
    const timer = setTimeout(() => request.destroy(), 1000);
    request.once('close', () => clearTimeout(timer));
    request.once('error', () => resolveReady(false));
    request.end();
  });
}
async function start(selected: StartOptions): Promise<number> {
  const owner: {
    phase: 'preparing' | 'starting' | 'interacting' | 'stopping' | 'stopped';
    services: RunningService[]; agent: ChildProcess | undefined; agentDone: Promise<number> | undefined;
    interruption: NodeJS.Signals | undefined; trustDirectory: string | undefined; shutdownMs: number; forced: boolean;
  } = { phase: 'preparing', services: [], agent: undefined, agentDone: undefined, interruption: undefined, trustDirectory: undefined, shutdownMs: 5000, forced: false };
  let agentStopping: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  const active = () => { if (owner.interruption || owner.phase === 'stopping' || owner.phase === 'stopped') throw new StartError('interrupted'); };
  const stopAgent = (signal: NodeJS.Signals = 'SIGTERM') => {
    if (!owner.agent || !owner.agentDone) return Promise.resolve();
    return agentStopping ??= (async () => {
      const child = owner.agent!;
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) { owner.forced = true; child.kill('SIGKILL'); }
      }, owner.shutdownMs);
      try { await owner.agentDone; } finally { clearTimeout(timer); }
    })();
  };
  const interrupt = (signal: NodeJS.Signals) => {
    owner.interruption ??= signal;
    void stopAgent(signal);
  };
  const onInterrupt = () => interrupt('SIGINT');
  const onTerminate = () => interrupt('SIGTERM');
  process.on('SIGINT', onInterrupt); process.on('SIGTERM', onTerminate);
  const close = () => closing ??= (async () => {
    owner.phase = 'stopping';
    await stopAgent();
    let failed = owner.forced;
    for (const service of owner.services.reverse()) {
      try { await service.close(); } catch { failed = true; }
    }
    if (owner.trustDirectory) {
      try { await rm(owner.trustDirectory, { recursive: true, force: true }); } catch { failed = true; }
    }
    owner.phase = 'stopped';
    if (failed) throw new StartError('cleanup_failed');
  })();
  let result = 1;
  try {
    if (selected.config.kind === 'default') { await initializeDevelopment(); active(); }
    const config = await readDeveloperConfig(selected.config.kind === 'explicit' ? selected.config.path : undefined); active();
    owner.shutdownMs = config.shutdownMs;
    const caller = callerProfile(config, selected.caller);
    const serviceEnvironment = { ...await optionalEnvironment('.local/services.env'), ...process.env }; active();
    const discoveryEnvironment = Object.fromEntries(config.callers.map(profile => [profile.discoveryCredential.env, resolveSecret(profile.discoveryCredential, serviceEnvironment)]));
    const fixturesEnvironment = { [config.providerCredential.env]: resolveSecret(config.providerCredential, serviceEnvironment) };
    const modelEnvironment = selected.model.kind === 'scripted' ? {} : await optionalEnvironment('.env'); active();
    const agentEnvironment: NodeJS.ProcessEnv = { ...await optionalEnvironment('.env.tools'), ...modelEnvironment, ...process.env };
    for (const profile of config.callers) delete agentEnvironment[profile.discoveryCredential.env];
    delete agentEnvironment[config.providerCredential.env];
    Object.assign(agentEnvironment, fixturesEnvironment, { [caller.discoveryCredential.env]: resolveSecret(caller.discoveryCredential, serviceEnvironment) });
    const certificates = await Promise.all((['discovery', 'fixtures'] as const).map(role => readFile(config.listeners[role].certificateFile))); active();
    const extraCA = process.env.NODE_EXTRA_CA_CERTS ?? modelEnvironment.NODE_EXTRA_CA_CERTS ?? serviceEnvironment.NODE_EXTRA_CA_CERTS;
    if (extraCA) { certificates.push(await readFile(resolve(extraCA))); active(); }
    owner.trustDirectory = await mkdtemp(join(tmpdir(), 'tool-manager-start-')); active();
    const trust = join(owner.trustDirectory, 'trust.pem');
    await writeFile(trust, Buffer.concat(certificates.flatMap(certificate => [certificate, Buffer.from('\n')])), { mode: 0o600 }); active();
    agentEnvironment.NODE_EXTRA_CA_CERTS = trust;
    owner.phase = 'starting';
    owner.services.push(await startDeveloperService('fixtures', config, fixturesEnvironment)); active();
    owner.services.push(await startDeveloperService('discovery', config, discoveryEnvironment)); active();
    await waitUntilReady(config, certificates, active); active();
    const source = import.meta.url.endsWith('.ts');
    const args = [fileURLToPath(new URL(source ? './development.ts' : './development.js', import.meta.url)), 'agent', '--caller', selected.caller, '--config', selected.config.kind === 'explicit' ? selected.config.path : '.local/development.json'];
    if (selected.model.kind !== 'configured') args.push('--model-module', selected.model.kind === 'scripted' ? fileURLToPath(new URL(source ? '../examples/scripted-model.mjs' : '../../examples/scripted-model.mjs', import.meta.url)) : selected.model.path);
    if (selected.input.kind === 'prompt') args.push('--prompt', selected.input.text); else args.push('--interactive');
    if (selected.json) args.push('--json');
    active();
    owner.agent = spawn(process.execPath, args, { env: agentEnvironment, stdio: 'inherit' });
    owner.agentDone = new Promise(resolveExit => {
      owner.agent!.once('error', () => resolveExit(1));
      owner.agent!.once('close', (code, signal) => resolveExit(code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1)));
    });
    owner.phase = 'interacting';
    result = await owner.agentDone;
  } catch (error) {
    if (!owner.interruption) {
      const code = error instanceof DeveloperError || error instanceof StartError ? error.code : 'startup_failed';
      developerEvent('error', { code });
      result = error instanceof DeveloperError ? 2 : 1;
    }
  } finally {
    try { await close(); } catch { developerEvent('error', { code: 'cleanup_failed' }); result = 1; }
    process.off('SIGINT', onInterrupt); process.off('SIGTERM', onTerminate);
  }
  return owner.interruption === 'SIGINT' ? 130 : owner.interruption ? 143 : result;
}
async function waitUntilReady(config: DeveloperConfig, certificates: readonly Buffer[], active: () => void) {
  const deadline = Date.now() + Math.min(config.limits.timeoutMs, 10_000);
  const trust = [...getCACertificates('default'), ...certificates];
  while (Date.now() < deadline) {
    active();
    const readyRoles = await Promise.all((['discovery', 'fixtures'] as const).map(role => ready(new URL('/readyz', role === 'discovery' ? config.discoveryUrl : config.fixturesUrl), trust)));
    active();
    if (readyRoles.every(Boolean)) return;
    await delay(50);
  }
  throw new StartError('readiness_failed');
}

try {
  const selected = options();
  if (selected) process.exitCode = await start(selected); else console.log(usage);
} catch { developerEvent('error', { code: 'invalid_arguments' }); console.error(usage); process.exitCode = 2; }
