import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { runAgent } from '../src/agent.ts';
import type { AgentRun } from '../src/agent.ts';
import { safeCode } from '../src/domain.ts';
import { DeveloperError, initializeDevelopment, readDeveloperConfig } from '../src/developer/config.ts';
import type { ServiceRole } from '../src/developer/config.ts';
import { createDeveloperHost } from '../src/developer/host.ts';
import { developerEvent, startDeveloperService, validateDeveloperService } from '../src/developer/service.ts';
import { loadConfiguredModel } from './model-setup.ts';

const usage = `Developer runtime commands
  npm run dev:init -- [--discovery-port PORT] [--fixtures-port PORT]
  npm run service -- discovery|fixtures [--config PATH] [--check]
  npm run agent -- --caller NAME --prompt TEXT [--config PATH] [--model-module PATH] [--json]
  npm run agent -- --caller NAME --interactive [--config PATH] [--model-module PATH] [--json]
  npm run inspect -- --caller NAME [--config PATH] [--query TEXT] [--json]
Use --help with any command. Default config is .local/development.json.
Service commands run in the foreground. Use terminal or container controls to stop and restart them.`;
function visibleRun(run: AgentRun) {
  return { text: run.text, selected: run.executions.map(({ id, version }) => ({ id, version })), metrics: run.metrics };
}
async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  if (command === '--help' || command === '-h') { console.log(usage); return 0; }
  let parsed: ReturnType<typeof parse>;
  try { parsed = parse(args); } catch { throw new DeveloperError('invalid_arguments'); }
  if (parsed.values.help) { console.log(usage); return 0; }
  if (!command || !['init', 'service', 'agent', 'inspect'].includes(command)) throw new DeveloperError('invalid_arguments');
  const allowed: Record<string, readonly string[]> = {
    init: ['discovery-port', 'fixtures-port'], service: ['config', 'check'],
    agent: ['config', 'caller', 'prompt', 'interactive', 'model-module', 'json'], inspect: ['config', 'caller', 'query', 'json'],
  };
  if (Object.keys(parsed.values).some(key => !allowed[command]!.includes(key))) throw new DeveloperError('invalid_arguments');
  if (command === 'init') {
    if (parsed.positionals.length) throw new DeveloperError('invalid_arguments');
    const port = (value: string | undefined, fallback: number) => value === undefined ? fallback : /^\d+$/.test(value) ? Number(value) : NaN;
    const discoveryPort = port(parsed.values['discovery-port'], 8443);
    const fixturesPort = port(parsed.values['fixtures-port'], 8444);
    if (![discoveryPort, fixturesPort].every(value => Number.isInteger(value) && value > 0 && value <= 65535) || discoveryPort === fixturesPort) throw new DeveloperError('invalid_arguments');
    const outcome = await initializeDevelopment(process.cwd(), discoveryPort, fixturesPort);
    developerEvent('initialization', { code: outcome });
    console.log(`Local development setup ${outcome}. Model endpoint, model ID and API key remain host configuration.`);
    return 0;
  }
  if (command === 'service') {
    const role = parsed.positionals[0];
    if (parsed.positionals.length !== 1 || role !== 'discovery' && role !== 'fixtures') throw new DeveloperError('invalid_arguments');
    const config = await readDeveloperConfig(parsed.values.config);
    if (parsed.values.check) { await validateDeveloperService(role, config, process.env); console.log(JSON.stringify({ status: 'valid', role })); return 0; }
    const service = await startDeveloperService(role, config, process.env);
    await new Promise<void>((resolve, reject) => {
      let stopping = false;
      const stop = () => {
        if (stopping) return;
        stopping = true;
        void service.close().then(() => { cleanup(); resolve(); }, error => { cleanup(); reject(error); });
      };
      const cleanup = () => { process.off('SIGINT', stop); process.off('SIGTERM', stop); };
      process.on('SIGINT', stop); process.on('SIGTERM', stop);
    });
    return 0;
  }
  if (parsed.positionals.length || !parsed.values.caller) throw new DeveloperError('invalid_arguments');
  if (command === 'agent' && ((parsed.values.prompt !== undefined) === Boolean(parsed.values.interactive)
    || parsed.values.prompt !== undefined && !parsed.values.prompt.trim())) throw new DeveloperError('invalid_arguments');
  const config = await readDeveloperConfig(parsed.values.config);
  const { caller, runtime } = createDeveloperHost(config, parsed.values.caller, process.env);
  let result = 0;
  let stopping = false;
  let lines: ReturnType<typeof createInterface> | undefined;
  let forced: ReturnType<typeof setTimeout> | undefined;
  const stop = (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    result = signal === 'SIGINT' ? 130 : 143;
    lines?.close();
    forced = setTimeout(() => process.exit(result), config.shutdownMs);
    forced.unref();
    void runtime.close();
  };
  const interrupt = () => stop('SIGINT');
  const terminate = () => stop('SIGTERM');
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
  try {
    if (command === 'inspect') {
      const health: Record<ServiceRole, string> = { discovery: 'unavailable', fixtures: 'unavailable' };
      await Promise.all((['discovery', 'fixtures'] as const).map(async role => {
        try {
          const url = new URL('/readyz', role === 'discovery' ? config.discoveryUrl : config.fixturesUrl);
          const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(config.limits.timeoutMs) });
          health[role] = response.ok ? 'ready' : 'unavailable';
          await response.body?.cancel();
        } catch { health[role] = 'unavailable'; }
      }));
      const tools = await runtime.task(caller, randomUUID(), task => task.search(parsed.values.query ?? ''));
      if (!stopping) console.log(JSON.stringify({ health, tools }, null, parsed.values.json ? undefined : 2));
      return result;
    }
    const setup = await loadConfiguredModel(parsed.values['model-module'] !== undefined ? ['--model-module', parsed.values['model-module']] : [], process.env);
    if (setup.kind !== 'ready') { console.error(setup.message); return 2; }
    const ask = async (prompt: string) => {
      const started = performance.now();
      try {
        const run = await runAgent({ runtime, caller, taskId: randomUUID(), prompt, model: setup.model });
        if (!stopping) {
          if (parsed.values.json) console.log(JSON.stringify(visibleRun(run)));
          else { console.log(run.text); console.log(`Selected ${run.executions.map(tool => `${tool.id}@${tool.version}`).join(', ') || 'none'}`); }
          developerEvent('task_completed', { durationMs: performance.now() - started, outcome: 'ok', selected: run.executions });
        }
      } catch (error) {
        if (!stopping) { developerEvent('error', { code: safeCode(error, 'provider_unavailable'), outcome: 'error' }); result = 1; }
      }
    };
    if (parsed.values.prompt) await ask(parsed.values.prompt);
    else {
      lines = createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) && !parsed.values.json });
      lines.on('SIGINT', interrupt);
      if (process.stdin.isTTY && !parsed.values.json) { lines.setPrompt('> '); lines.prompt(); }
      for await (const line of lines) {
        if (stopping) break;
        if (line.trim()) await ask(line);
        if (process.stdin.isTTY && !parsed.values.json && !stopping) lines.prompt();
      }
    }
    return result;
  } finally {
    lines?.close();
    await runtime.close();
    if (forced) clearTimeout(forced);
    process.off('SIGINT', interrupt); process.off('SIGTERM', terminate);
  }
}
function parse(args: string[]) {
  const parsed = parseArgs({ args, allowPositionals: true, tokens: true, options: {
    help: { type: 'boolean', short: 'h' }, config: { type: 'string' }, caller: { type: 'string' }, prompt: { type: 'string' },
    interactive: { type: 'boolean' }, json: { type: 'boolean' }, 'model-module': { type: 'string' }, query: { type: 'string' },
    check: { type: 'boolean' }, 'discovery-port': { type: 'string' }, 'fixtures-port': { type: 'string' },
  } });
  const names = new Set<string>();
  for (const token of parsed.tokens) if (token.kind === 'option') {
    if (names.has(token.name)) throw new DeveloperError('invalid_arguments');
    names.add(token.name);
  }
  return parsed;
}

try { process.exitCode = await main(); }
catch (error) {
  const code = error instanceof DeveloperError ? error.code : safeCode(error, 'provider_unavailable');
  developerEvent('error', { code });
  if (code === 'invalid_arguments') console.error(usage);
  if (code === 'missing_config' || code === 'setup_incomplete') console.error('Run npm run dev:init in a clean project directory, or restore the existing local setup.');
  process.exitCode = error instanceof DeveloperError ? 2 : 1;
}
