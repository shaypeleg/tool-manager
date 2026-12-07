import { readFile } from 'node:fs/promises';
import { watchFile, unwatchFile } from 'node:fs';
import { createServer } from 'node:https';
import { createSecureContext } from 'node:tls';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { createDiscoveryHandler } from '../discovery.ts';
import { createBillingDefinitions, createPolicyHandler, invoiceResult } from './providers.ts';
import { additionalBillingResult, additionalBillingTools, optionalUtcpTools } from './billing.ts';
import { createToolManager, registryFile } from '../tool-manager.ts';
import { DeveloperError, discoveryPrincipals, resolveSecret } from './config.ts';
import type { DeveloperConfig, ServiceRole } from './config.ts';

export function developerEvent(event: 'service_ready' | 'service_stopping' | 'service_stopped' | 'task_completed' | 'error' | 'initialization', fields: {
  role?: ServiceRole; port?: number; durationMs?: number; code?: string; outcome?: 'ok' | 'error'; selected?: readonly { id: string; version: string }[];
} = {}) {
  const { role, port, durationMs, code, outcome } = fields;
  const selected = fields.selected?.map(({ id, version }) => ({ id, version }));
  process.stderr.write(JSON.stringify({ time: new Date().toISOString(), event, role, port, durationMs, code, outcome, selected }) + '\n');
}
async function serviceInputs(role: ServiceRole, config: DeveloperConfig, env: Readonly<NodeJS.ProcessEnv>) {
  try {
    const principals = role === 'discovery' ? discoveryPrincipals(config, env) : undefined;
    const providerToken = role === 'fixtures' ? resolveSecret(config.providerCredential, env) : undefined;
    const selected = config.listeners[role];
    const cert = await readFile(selected.certificateFile);
    const key = await readFile(selected.privateKeyFile);
    createSecureContext({ cert, key });
    return { cert, key, principals, providerToken };
  } catch (error) { if (error instanceof DeveloperError) throw error; throw new DeveloperError('invalid_config'); }
}
export async function validateDeveloperService(role: ServiceRole, config: DeveloperConfig, env: Readonly<NodeJS.ProcessEnv>): Promise<void> {
  await serviceInputs(role, config, env);
}
function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}
class RequestError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) { super(code); this.status = status; this.code = code; }
}
async function bodyJSON(request: IncomingMessage, maximum: number): Promise<unknown> {
  if (Number(request.headers['content-length']) > maximum) { request.resume(); throw new RequestError(413, 'request_too_large'); }
  return new Promise((resolve, reject) => {
    let bytes = 0;
    let settled = false;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > maximum) {
        settled = true; chunks.length = 0; reject(new RequestError(413, 'request_too_large'));
      } else chunks.push(chunk);
    });
    request.once('end', () => {
      if (settled) return;
      settled = true;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown); }
      catch { reject(new RequestError(400, 'invalid_json')); }
    });
    request.once('error', () => { if (!settled) { settled = true; reject(new RequestError(400, 'invalid_request')); } });
    request.once('aborted', () => { if (!settled) { settled = true; reject(new RequestError(400, 'invalid_request')); } });
  });
}
export async function startDeveloperService(role: ServiceRole, config: DeveloperConfig, env: Readonly<NodeJS.ProcessEnv>) {
  const listener = config.listeners[role];
  const { principals, providerToken, cert, key } = await serviceInputs(role, config, env);
  const definitions = createBillingDefinitions(config.fixturesUrl);
  const manager = role === 'discovery' && config.catalog.tools.some(tool => tool.target.protocol === 'utcp')
    ? createToolManager(config.catalog, registryFile({ ...process.env, ...env })) : undefined;
  const discovery = role === 'discovery' ? createDiscoveryHandler({ getCatalog: () => manager?.catalog() ?? config.catalog, principals: principals!,
    ...(manager ? { isExposed: manager.isExposed } : {}) }) : undefined;
  const registry = registryFile({ ...process.env, ...env });
  const changed = () => { void discovery?.notifyChange(); };
  const policy = role === 'fixtures' ? createPolicyHandler({ tokens: () => [providerToken!], definition: () => definitions.policyDefinition,
    additionalTools: () => additionalBillingTools.filter(tool => !tool.path).map(tool => tool.definition),
    executeTool: additionalBillingResult }) : undefined;
  let accepting = true;
  let closing: Promise<void> | undefined;
  const sockets = new Set<Duplex>();
  const server = createServer({ cert, key }, (request, response) => {
    void (async () => {
      if (!accepting) { json(response, 503, { error: 'stopping' }); return; }
      if (!request.headers.host || !listener.allowedHosts.includes(request.headers.host)) { json(response, 403, { error: 'invalid_host' }); request.resume(); return; }
      const origin = request.headers.origin;
      if (origin !== undefined && !listener.allowedOrigins.includes(origin)) { json(response, 403, { error: 'invalid_origin' }); request.resume(); return; }
      if (!request.url?.startsWith('/') || request.url.startsWith('//')) { json(response, 400, { error: 'invalid_request' }); request.resume(); return; }
      const url = new URL(request.url, role === 'discovery' ? config.discoveryUrl : config.fixturesUrl);
      if (url.search || url.hash) { json(response, 400, { error: 'invalid_request' }); request.resume(); return; }
      const path = url.pathname;
      if (path === '/healthz' || path === '/readyz') {
        if (request.method !== 'GET') { json(response, 405, { error: 'method_not_allowed' }); request.resume(); return; }
        json(response, 200, { status: path === '/healthz' ? 'ok' : 'ready' }); request.resume(); return;
      }
      const mcp = role === 'discovery' ? path === '/discovery' : path === '/policy';
      if (mcp) {
        if (!['GET', 'POST', 'DELETE'].includes(request.method ?? '')) { json(response, 405, { error: 'method_not_allowed' }); request.resume(); return; }
        let body: unknown;
        if (request.method === 'POST') {
          if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) throw new RequestError(415, 'invalid_content_type');
          body = await bodyJSON(request, config.limits.maxRequestBytes);
        } else if (request.headers['transfer-encoding'] || Number(request.headers['content-length']) > 0) throw new RequestError(400, 'invalid_request');
        if (discovery) await discovery.handle(request, response, body);
        else await policy!.handle(request, response, body);
        return;
      }
      const extra = [...additionalBillingTools, ...optionalUtcpTools].filter(tool => tool.path).map(tool => ({ ...tool,
        match: path.match(new RegExp(`^${tool.path!.replace(/\{[^}]+\}/g, '([^/]+)')}$`)) })).find(tool => tool.match);
      if (role !== 'fixtures' || path !== '/manual' && !/^\/invoices\/[^/]+$/.test(path) && !extra) { json(response, 404, { error: 'not_found' }); request.resume(); return; }
      if (request.method !== 'GET') { json(response, 405, { error: 'method_not_allowed' }); request.resume(); return; }
      if (request.headers.authorization !== `Bearer ${providerToken}`) { json(response, 401, { error: 'unauthorized' }); request.resume(); return; }
      if (extra) {
        const key = extra.path!.match(/\{([^}]+)\}/)?.[1];
        const result = additionalBillingResult(extra.definition.name, key ? { [key]: decodeURIComponent(extra.match![1]!) } : {});
        json(response, result ? 200 : 404, result ?? { error: 'not_found' });
        request.resume(); return;
      }
      const result = path === '/manual' ? definitions.invoiceManual : invoiceResult(decodeURIComponent(path.slice('/invoices/'.length)));
      json(response, result ? 200 : 404, result ?? { error: 'not_found' });
      request.resume();
    })().catch(error => {
      request.resume();
      if (response.headersSent) { response.destroy(); return; }
      json(response, error instanceof RequestError ? error.status : 500, { error: error instanceof RequestError ? error.code : 'request_failed' });
    });
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.requestTimeout = config.limits.timeoutMs;
  server.headersTimeout = Math.min(config.limits.timeoutMs, 60_000);
  server.keepAliveTimeout = 1000;
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(listener.port, listener.host, resolve); });
  } catch {
    accepting = false;
    await discovery?.close().catch(() => {});
    await policy?.close().catch(() => {});
    server.closeAllConnections();
    throw new DeveloperError('service_start_failed');
  }
  developerEvent('service_ready', { role, port: listener.port });
  if (discovery && manager) watchFile(registry, { interval: 250, persistent: false }, changed);
  return {
    async close() {
      if (discovery && manager) unwatchFile(registry, changed);
      closing ??= (async () => {
        accepting = false;
        developerEvent('service_stopping', { role });
        const closed = new Promise<void>(resolve => server.close(() => resolve()));
        const deadline = setTimeout(() => {
          server.closeAllConnections();
          for (const socket of sockets) socket.destroy();
        }, config.shutdownMs);
        try {
          await Promise.all([discovery?.close().catch(() => {}), policy?.close().catch(() => {})]);
          server.closeAllConnections();
          await closed;
        } finally { clearTimeout(deadline); }
        developerEvent('service_stopped', { role });
      })();
      return closing;
    },
  };
}
