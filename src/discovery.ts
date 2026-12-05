import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { parseCatalog, visibleTool } from './catalog.ts';
import { fail, publicCandidate, safeCode, ToolError } from './domain.ts';
import type { ApprovedTool, Candidate, Catalog, FailureCode } from './domain.ts';
import { openMcp } from './network.ts';
import type { NetworkLimits } from './network.ts';

export function rankCandidates(candidates: readonly Candidate[], query: string): Candidate[] {
  const terms = query.toLowerCase().split(/\W+/).filter(Boolean);
  return candidates.map(candidate => ({ candidate,
    rank: terms.filter(term => `${candidate.id} ${candidate.description}`.toLowerCase().includes(term)).length,
  })).sort((a, b) => b.rank - a.rank || a.candidate.id.localeCompare(b.candidate.id)).map(({ candidate }) => candidate);
}

export function createDiscoveryServer(options: { getCatalog: () => Catalog; principal: string; allowPrepare?: boolean;
  isExposed?: (id: string, version: string, catalog: Catalog) => boolean }) {
  const { getCatalog, principal, allowPrepare = true } = options;
  const server = new Server({ name: 'reviewed-tool-discovery', version: '0.1.0' }, { capabilities: { tools: { listChanged: true } } });
  const exactVersionSchema = { type: 'object' as const, properties: { id: { type: 'string' }, version: { type: 'string' } }, required: ['id', 'version'], additionalProperties: false };
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [
    { name: 'search_tools', description: 'Find approved tools visible to this caller.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false } },
    { name: 'describe_tool', description: 'Inspect an exact approved tool version.', inputSchema: exactVersionSchema },
    ...(allowPrepare ? [{ name: 'prepare_tool', description: 'Inspect an exact approved tool version.', inputSchema: exactVersionSchema }] : []),
  ] }));
  server.setRequestHandler(CallToolRequestSchema, async request => {
    try {
      const catalog = parseCatalog(getCatalog());
      let value: unknown;
      if (request.params.name === 'search_tools') {
        const { query } = z.strictObject({ query: z.string().max(2000) }).parse(request.params.arguments);
        value = rankCandidates(catalog.tools.filter(tool => tool.status === 'approved' && tool.visibility.includes(principal)).map(publicCandidate), query);
      } else {
        const { id, version } = z.strictObject({ id: z.string(), version: z.string() }).parse(request.params.arguments);
        if (options.isExposed && !options.isExposed(id, version, catalog)) fail('approval_unavailable');
        const tool = visibleTool(catalog, principal, id, version);
        if (request.params.name === 'describe_tool') value = publicCandidate(tool);
        else if (request.params.name === 'prepare_tool' && allowPrepare) value = { principal, revision: catalog.revision, tool };
        else fail('not_found');
      }
      return { structuredContent: { ok: true, principal, value }, content: [{ type: 'text', text: JSON.stringify({ ok: true, principal, value }) }] };
    } catch (error) {
      const code = safeCode(error, 'invalid_arguments');
      return { isError: true, structuredContent: { ok: false, code }, content: [{ type: 'text', text: code }] };
    }
  });
  return server;
}

export function createDiscoveryHandler(options: { getCatalog: () => Catalog; principals: ReadonlyMap<string, string>;
  isExposed?: (id: string, version: string, catalog: Catalog) => boolean }) {
  const sessions = new Map<string, { principal: string; server: Server; transport: StreamableHTTPServerTransport }>();
  const servers = new Set<Server>();
  let closed = false;
  return {
    async handle(req: IncomingMessage, res: ServerResponse, parsedBody?: unknown): Promise<void> {
      if (closed) { res.writeHead(503).end('unavailable'); req.resume(); return; }
      const authorization = req.headers.authorization;
      const principal = authorization?.startsWith('Bearer ') ? options.principals.get(authorization.slice(7)) : undefined;
      if (!principal) { res.writeHead(401).end('unauthorized'); return; }
      const sessionId = req.headers['mcp-session-id'];
      if (sessionId) {
        const session = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined;
        if (!session || session.principal !== principal) { res.writeHead(404).end('not_found'); return; }
        await session.transport.handleRequest(req, res, parsedBody);
        return;
      }
      if (req.method !== 'POST') { res.writeHead(400).end('invalid_request'); return; }
      const server = createDiscoveryServer({ getCatalog: options.getCatalog, principal,
        ...(options.isExposed ? { isExposed: options.isExposed } : {}) });
      servers.add(server);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID,
        enableJsonResponse: true, onsessioninitialized: id => { sessions.set(id, { principal, server, transport }); } });
      transport.onclose = () => { if (transport.sessionId) sessions.delete(transport.sessionId); servers.delete(server); };
      try {
        await server.connect(transport);
        if (closed) { res.writeHead(503).end('unavailable'); return; }
        await transport.handleRequest(req, res, parsedBody);
      } finally {
        if (!transport.sessionId || !sessions.has(transport.sessionId)) {
          servers.delete(server);
          await server.close().catch(() => {});
        }
      }
    },
    async notifyChange() {
      await Promise.all([...servers].map(async server => {
        try { await server.sendToolListChanged(); await server.ping(); } catch { /* A disconnected client will revalidate on reconnect. */ }
      }));
    },
    async close() { closed = true; await Promise.all([...servers].map(server => server.close())); sessions.clear(); servers.clear(); },
  };
}

const reply = z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), principal: z.string(), value: z.unknown() }),
  z.object({ ok: z.literal(false), code: z.string() })]);
function decode<T>(schema: z.ZodType<T>, value: unknown): T {
  try { return schema.parse(value); } catch { return fail('approval_unavailable'); }
}
const allowedErrors = new Set<FailureCode>(['not_found', 'retired', 'denied', 'unauthorized', 'invalid_arguments', 'invalid_catalog']);
export async function connectDiscovery(endpoint: string, secret: string, principal: string, limits?: NetworkLimits, changed: () => void = () => {}) {
  const connection = await openMcp(endpoint, secret, changed, limits);
  connection.client.setNotificationHandler(ToolListChangedNotificationSchema, changed);
  async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
    try {
      const result = await connection.client.callTool({ name, arguments: args });
      const response = reply.parse(result.structuredContent);
      if (!response.ok) throw new ToolError(allowedErrors.has(response.code as FailureCode) ? response.code as FailureCode : 'approval_unavailable');
      if (response.principal !== principal) fail('unauthorized');
      return response.value;
    } catch (error) { throw new ToolError(safeCode(error, 'approval_unavailable')); }
  }
  return {
    async search(query: string): Promise<Candidate[]> {
      return decode(z.array(z.object({ id: z.string(), version: z.string(), description: z.string(), inputSchema: z.record(z.string(), z.unknown()) })), await call('search_tools', { query }));
    },
    async describe(id: string, version: string): Promise<Candidate> {
      return decode(z.object({ id: z.string(), version: z.string(), description: z.string(), inputSchema: z.record(z.string(), z.unknown()) }), await call('describe_tool', { id, version }));
    },
    async prepare(id: string, version: string): Promise<{ principal: string; revision: number; tool: ApprovedTool }> {
      const value = decode(z.object({ principal: z.string(), revision: z.number().int().positive(), tool: z.unknown() }), await call('prepare_tool', { id, version }));
      const tool = parseCatalog({ revision: value.revision, tools: [value.tool] }).tools[0];
      if (!tool || tool.id !== id || tool.version !== version || tool.status !== 'approved') fail('approval_unavailable');
      return { principal: value.principal, revision: value.revision, tool };
    },
    close: connection.close,
  };
}
