import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';

export const repository = new URL('../', import.meta.url).pathname;
export const entrypoint = new URL('../scripts/development.ts', import.meta.url).pathname;
export const launcher = new URL('../scripts/with-environment.mjs', import.meta.url).pathname;
export const scriptedModel = new URL('../examples/scripted-model.mjs', import.meta.url).pathname;

function cleanEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('TOOL_MANAGER_') || ['NODE_EXTRA_CA_CERTS', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AI_GATEWAY_API_KEY'].includes(key)) delete env[key];
  }
  return env;
}
export function startNode(directory: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, args, { cwd: directory, env: { ...cleanEnvironment(), ...env }, detached: true });
  let stdout = '';
  let stderr = '';
  let exited = false;
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => { exited = true; resolve({ code, signal }); });
  });
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  return {
    child, done,
    get stdout() { return stdout; }, get stderr() { return stderr; }, get exited() { return exited; },
    async stop() {
      if (!exited) child.kill('SIGTERM');
      const force = setTimeout(() => { if (!exited && child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} } }, 7000);
      try { return await done; } finally { clearTimeout(force); }
    },
  };
}
export async function completeNode(directory: string, args: string[], input?: string, env?: NodeJS.ProcessEnv) {
  const running = startNode(directory, args, env);
  running.child.stdin.end(input);
  const timeout = setTimeout(() => { if (!running.exited && running.child.pid) { try { process.kill(-running.child.pid, 'SIGKILL'); } catch {} } }, 15_000);
  try { return { ...await running.done, stdout: running.stdout, stderr: running.stderr }; }
  finally { clearTimeout(timeout); await running.stop(); }
}
async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}
export async function withDevelopment(body: (context: Awaited<ReturnType<typeof createDevelopment>>) => Promise<void>, beforeInit?: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-developer-'));
  let context: Awaited<ReturnType<typeof createDevelopment>> | undefined;
  try { await beforeInit?.(directory); context = await createDevelopment(directory); await body(context); }
  finally { await context?.close(); await rm(directory, { recursive: true, force: true }); }
}
async function createDevelopment(directory: string) {
  const discoveryPort = await availablePort();
  let fixturesPort = await availablePort();
  while (fixturesPort === discoveryPort) fixturesPort = await availablePort();
  const initialized = await completeNode(directory, [entrypoint, 'init', '--discovery-port', String(discoveryPort), '--fixtures-port', String(fixturesPort)]);
  assert.equal(initialized.code, 0, initialized.stderr);
  const configFile = join(directory, '.local/development.json');
  const envFile = join(directory, '.local/services.env');
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  const env = parseEnv(await readFile(envFile, 'utf8'));
  const certificate = await readFile(join(directory, '.local/tls/certificate.pem'));
  const processes: ReturnType<typeof startNode>[] = [];
  const cli = (command: string, args: string[] = [], selectedEnvFile = envFile) => [
    `--env-file-if-exists=${selectedEnvFile}`, launcher, entrypoint, command, ...args,
  ];
  return {
    directory, discoveryPort, fixturesPort, configFile, envFile, config, env, certificate, initialized, cli,
    async start(role: 'discovery' | 'fixtures', variables?: Record<string, string>) {
      let selected = envFile;
      if (variables) {
        selected = join(directory, `.local/${role}-only.env`);
        await writeFile(selected, Object.entries(variables).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n', { mode: 0o600 });
      }
      const running = startNode(directory, cli('service', [role], selected));
      processes.push(running);
      for (let attempt = 0; attempt < 1000; attempt++) {
        if (running.stderr.includes('"event":"service_ready"')) return running;
        if (running.exited) assert.fail(`service startup exited unexpectedly: ${running.stderr}`);
        await delay(10);
      }
      assert.fail('service readiness deadline exceeded');
    },
    async request(role: 'discovery' | 'fixtures', path: string, options: { method?: string; headers?: Record<string, string>; body?: string; chunked?: boolean } = {}) {
      return new Promise<{ status: number; body: string }>((resolve, reject) => {
        const request = httpsRequest({ hostname: '127.0.0.1', servername: 'localhost', port: role === 'discovery' ? discoveryPort : fixturesPort,
          path, method: options.method ?? 'GET', ca: certificate, headers: options.headers ?? {}, timeout: 3000 }, response => {
          let body = '';
          response.on('data', chunk => { body += chunk; });
          response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
        });
        request.once('error', reject);
        request.once('timeout', () => request.destroy(new Error('request_timeout')));
        if (options.chunked && options.body) { request.write(options.body.slice(0, 32_768)); request.end(options.body.slice(32_768)); }
        else request.end(options.body);
      });
    },
    async close() { await Promise.all(processes.map(process => process.stop())); },
  };
}
