import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { Definition, JsonObject, JsonSchema } from '../domain.ts';
import { validator } from '../catalog.ts';
import { additionalBillingTools, optionalUtcpTools, sampleInvoices } from './billing.ts';

export interface BillingManual {
  manual_version: string;
  utcp_version: string;
  tools: Array<{ name: string; description: string; inputs: JsonSchema; outputs: JsonSchema; tool_call_template: Record<string, unknown> }>;
}

export function createBillingDefinitions(origin: string): { invoiceManual: BillingManual; policyDefinition: Definition } {
  const definitions: { invoiceManual: BillingManual; policyDefinition: Definition } = {
    invoiceManual: { manual_version: '1.0.0', utcp_version: '1.0.1', tools: [{
      name: 'lookup_invoice',
      description: 'Retrieve the amount due and currency for one invoice by its invoice ID.',
      inputs: { type: 'object', properties: { invoice_id: { type: 'string', minLength: 1 } }, required: ['invoice_id'], additionalProperties: false },
      outputs: { type: 'object', properties: { invoice_id: { type: 'string' }, amount_due: { type: 'number' }, currency: { type: 'string' } }, required: ['invoice_id', 'amount_due', 'currency'], additionalProperties: false },
      tool_call_template: { call_template_type: 'http', http_method: 'GET', url: `${origin}/invoices/{invoice_id}` },
    }] },
    policyDefinition: { name: 'dispute_policy', description: 'Read the billing policy that states how many days customers have to dispute an invoice.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema: { type: 'object', properties: { dispute_days: { type: 'integer' } }, required: ['dispute_days'], additionalProperties: false } },
  };
  for (const { definition, path } of [...additionalBillingTools, ...optionalUtcpTools]) {
    if (path) definitions.invoiceManual.tools.push({ name: definition.name, description: definition.description,
      inputs: definition.inputSchema, outputs: definition.outputSchema,
      tool_call_template: { call_template_type: 'http', http_method: 'GET', url: `${origin}${path}` } });
  }
  return definitions;
}
export function invoiceResult(invoiceId: string): JsonObject | undefined {
  const invoice = sampleInvoices.find(value => value.invoice_id === invoiceId);
  return invoice ? { invoice_id: invoice.invoice_id, amount_due: invoice.amount_due, currency: invoice.currency } : undefined;
}
export function policyResult(): JsonObject { return { dispute_days: 30 }; }

interface PolicyOptions {
  tokens(): readonly string[];
  definition(): Definition | Promise<Definition>;
  execute?(token: string): JsonObject | Promise<JsonObject>;
  additionalTools?(): Definition[];
  executeTool?(name: string, args: JsonObject): JsonObject | undefined;
  beforeInitialize?(token: string): Promise<void>;
  beforeList?(): Promise<void>;
  observe?(method: 'initialize' | 'tools/list' | 'tools/call' | 'other'): void;
}
interface PolicySession { token: string; server: Server; transport: StreamableHTTPServerTransport }

function json(response: ServerResponse, status: number, code: string) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ error: code }));
}

export function createPolicyHandler(options: PolicyOptions) {
  const sessions = new Map<string, PolicySession>();
  const servers = new Set<Server>();
  let closed = false;
  return {
    async handle(request: IncomingMessage, response: ServerResponse, body?: unknown): Promise<void> {
      if (closed) { json(response, 503, 'unavailable'); return; }
      const method = body !== null && typeof body === 'object' && 'method' in body ? body.method : undefined;
      options.observe?.(method === 'initialize' || method === 'tools/list' || method === 'tools/call' ? method : 'other');
      const authorization = request.headers.authorization;
      const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
      if (!token || !options.tokens().includes(token)) { json(response, 401, 'unauthorized'); return; }
      const header = request.headers['mcp-session-id'];
      const id = typeof header === 'string' ? header : undefined;
      let session = id ? sessions.get(id) : undefined;
      if (id && !session) { json(response, 404, 'unknown_session'); return; }
      if (session && session.token !== token) { json(response, 403, 'unauthorized'); return; }
      if (!session) {
        if (request.method !== 'POST') { json(response, 400, 'initialization_required'); return; }
        await options.beforeInitialize?.(token);
        if (closed) { json(response, 503, 'unavailable'); return; }
        const sessionId = randomUUID();
        const server = new Server({ name: 'billing-policy-fixture', version: '1.0' }, { capabilities: { tools: { listChanged: true } } });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => sessionId,
          onsessioninitialized: id => { sessions.set(id, { token, server, transport }); } });
        transport.onclose = () => { sessions.delete(sessionId); servers.delete(server); };
        server.setRequestHandler(ListToolsRequestSchema, async () => {
          await options.beforeList?.();
          const definition = await options.definition();
          return { tools: [definition, ...(options.additionalTools?.() ?? [])].map(tool => ({ ...structuredClone(tool),
            inputSchema: { ...structuredClone(tool.inputSchema), type: 'object' as const },
            outputSchema: { ...structuredClone(tool.outputSchema), type: 'object' as const } })) };
        });
        server.setRequestHandler(CallToolRequestSchema, async call => {
          const definition = await options.definition();
          const selected = [definition, ...(options.additionalTools?.() ?? [])].find(tool => tool.name === call.params.name);
          if (!selected) throw new McpError(ErrorCode.InvalidParams, 'unknown_tool');
          const args = call.params.arguments ?? {};
          if (!validator(selected.inputSchema)(args)) throw new McpError(ErrorCode.InvalidParams, 'invalid_arguments');
          const result = selected.name === definition.name ? (options.execute ? await options.execute(token) : policyResult())
            : options.executeTool?.(selected.name, args as JsonObject);
          if (!result) throw new McpError(ErrorCode.InvalidParams, 'not_found');
          return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
        });
        session = { token, server, transport };
        servers.add(server);
        try { await server.connect(transport); }
        catch (error) { await server.close(); throw error; }
        if (closed) { await server.close(); json(response, 503, 'unavailable'); return; }
      }
      try { await session.transport.handleRequest(request, response, body); }
      finally { if (!session.transport.sessionId) await session.server.close(); }
    },
    async notifyChange(): Promise<void> {
      await Promise.all([...sessions.values()].map(async session => {
        await session.server.notification({ method: 'notifications/tools/list_changed' });
        await session.server.ping();
      }));
    },
    async close(): Promise<void> {
      closed = true;
      await Promise.all([...servers].map(server => server.close()));
      sessions.clear();
      servers.clear();
    },
  };
}
