import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import { parseCatalog } from '../src/catalog.ts';
import { createDiscoveryHandler } from '../src/discovery.ts';
import type { Catalog, Definition, JsonObject, JsonSchema } from '../src/domain.ts';

interface Controls {
  discoveryOnline: boolean;
  metadataOnline: boolean;
  invoiceDelay?: Promise<void>;
  invoiceResponse?: JsonObject;
  invoiceRedirect?: string;
  policyRedirect?: string;
  metadataDelay?: Promise<void>;
  manualResponse?: unknown;
  policyResponse?: JsonObject;
  additionalServiceTokens?: string[];
  policyInitializeGate?: { token: string; wait: Promise<void> };
  policyResultForToken?: (token: string) => JsonObject;
}
interface Manual {
  manual_version: string;
  utcp_version: string;
  tools: Array<{
    name: string;
    description: string;
    inputs: JsonSchema;
    outputs: JsonSchema;
    tool_call_template: Record<string, unknown>;
  }>;
}
interface PolicySession {
  token: string;
  server: Server;
  transport: StreamableHTTPServerTransport;
}

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

export async function startFixture() {
  const certificate = process.env.TOOL_MANAGER_TEST_CERT;
  const privateKey = process.env.TOOL_MANAGER_TEST_KEY;
  if (!certificate || !privateKey) throw new Error('test_certificate_required');
  const tokens = {
    alice: `fixture-alice-${randomUUID()}`,
    bob: `fixture-bob-${randomUUID()}`,
    service: `fixture-service-${randomUUID()}`,
  };
  const counts = { invoice: 0, policy: 0, policyRequests: 0, policyInitializations: 0, policyMetadataReads: 0, manual: 0 };
  const controls: Controls = { discoveryOnline: true, metadataOnline: true };
  const sessions = new Map<string, PolicySession>();
  let catalog: Catalog;
  let policyDefinition: Definition;
  let invoiceManual: Manual;
  const discovery = createDiscoveryHandler({
    getCatalog: () => catalog,
    principals: new Map([[tokens.alice, 'alice'], [tokens.bob, 'bob']]),
  });
  const servePolicy = async (request: IncomingMessage, response: ServerResponse) => {
    let body: unknown;
    if (request.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body !== null && typeof body === 'object' && 'method' in body && body.method === 'tools/call') {
        counts.policyRequests += 1;
      }
      if (body !== null && typeof body === 'object' && 'method' in body && body.method === 'initialize') {
        counts.policyInitializations += 1;
      }
    }
    if (controls.policyRedirect) {
      response.writeHead(302, { location: controls.policyRedirect });
      response.end();
      return;
    }
    const authorization = request.headers.authorization;
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
    if (!token || token !== tokens.service && !controls.additionalServiceTokens?.includes(token)) {
      json(response, 401, { error: 'unauthorized' });
      return;
    }
    const sessionHeader = request.headers['mcp-session-id'];
    const sessionId = typeof sessionHeader === 'string' ? sessionHeader : undefined;
    let session = sessionId ? sessions.get(sessionId) : undefined;
    if (sessionId && !session) {
      json(response, 404, { error: 'unknown_session' });
      return;
    }
    if (session && session.token !== token) {
      json(response, 403, { error: 'unauthorized' });
      return;
    }
    if (!session) {
      if (request.method !== 'POST') {
        json(response, 400, { error: 'initialization_required' });
        return;
      }
      if (controls.policyInitializeGate?.token === token) await controls.policyInitializeGate.wait;
      const id = randomUUID();
      const server = new Server({ name: 'billing-policy-fixture', version: '1.0' }, {
        capabilities: { tools: { listChanged: true } },
      });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => id });
      server.setRequestHandler(ListToolsRequestSchema, async () => {
        counts.policyMetadataReads++;
        await controls.metadataDelay;
        if (!controls.metadataOnline) throw new McpError(ErrorCode.InternalError, 'metadata_unavailable');
        return { tools: [{
          ...structuredClone(policyDefinition),
          inputSchema: { ...structuredClone(policyDefinition.inputSchema), type: 'object' },
          outputSchema: { ...structuredClone(policyDefinition.outputSchema), type: 'object' },
        }] };
      });
      server.setRequestHandler(CallToolRequestSchema, async request => {
        if (request.params.name !== policyDefinition.name) {
          throw new McpError(ErrorCode.InvalidParams, 'unknown_tool');
        }
        if (Object.keys(request.params.arguments ?? {}).length !== 0) {
          throw new McpError(ErrorCode.InvalidParams, 'invalid_arguments');
        }
        counts.policy += 1;
        const result = controls.policyResultForToken?.(token) ?? controls.policyResponse ?? { dispute_days: 30 };
        return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
      });
      session = { token, server, transport };
      sessions.set(id, session);
      await server.connect(transport);
    }
    await session.transport.handleRequest(request, response, body);
  };
  const server = createServer({ cert: await readFile(certificate), key: await readFile(privateKey) }, (request, response) => {
    void (async () => {
      const path = new URL(request.url ?? '/', 'https://localhost').pathname;
      if (path === '/discovery') {
        if (!controls.discoveryOnline) return json(response, 503, { error: 'unavailable' });
        return discovery.handle(request, response);
      }
      if (path === '/policy') return servePolicy(request, response);
      if (request.method === 'GET' && path.startsWith('/invoices/')) counts.invoice += 1;
      if (request.headers.authorization !== `Bearer ${tokens.service}`) {
        return json(response, 401, { error: 'unauthorized' });
      }
      if (request.method === 'GET' && path === '/manual') {
        counts.manual += 1;
        await controls.metadataDelay;
        if (!controls.metadataOnline) return json(response, 503, { error: 'metadata_unavailable' });
        return json(response, 200, controls.manualResponse ?? invoiceManual);
      }
      if (request.method === 'GET' && path.startsWith('/invoices/')) {
        await controls.invoiceDelay;
        if (controls.invoiceRedirect) {
          response.writeHead(302, { location: controls.invoiceRedirect });
          response.end();
          return;
        }
        return json(response, 200, controls.invoiceResponse ?? {
          invoice_id: decodeURIComponent(path.slice('/invoices/'.length)), amount_due: 125.5, currency: 'USD',
        });
      }
      return json(response, 404, { error: 'not_found' });
    })().catch(() => {
      if (!response.headersSent) json(response, 500, { error: 'fixture_failure' });
      else response.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture_address_unavailable');
  const origin = `https://127.0.0.1:${address.port}`;
  const template = await readFile(new URL('../catalog/reviewed.json', import.meta.url), 'utf8');
  catalog = parseCatalog(JSON.parse(template.replaceAll('https://fixture.invalid', origin)));
  const invoice = catalog.tools.find(tool => tool.id === 'billing.lookup_invoice');
  const policy = catalog.tools.find(tool => tool.id === 'billing.dispute_policy');
  if (!invoice || !policy || invoice.target.protocol !== 'utcp') throw new Error('fixture_catalog_invalid');
  policyDefinition = structuredClone(policy.definition);
  invoiceManual = {
    manual_version: '1.0.0',
    utcp_version: '1.0.1',
    tools: [{
      name: invoice.definition.name,
      description: invoice.definition.description,
      inputs: structuredClone(invoice.definition.inputSchema),
      outputs: structuredClone(invoice.definition.outputSchema),
      tool_call_template: structuredClone(invoice.target.callTemplate),
    }],
  };
  return {
    origin, catalog, tokens, counts, controls, policyDefinition, invoiceManual,
    async notifyPolicyChange() {
      await Promise.all([...sessions.values()].map(async session => {
        await session.server.notification({ method: 'notifications/tools/list_changed' });
        await session.server.ping();
      }));
    },
    async close() {
      await discovery.close();
      await Promise.all([...sessions.values()].map(session => session.server.close()));
      sessions.clear();
      const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      server.closeAllConnections();
      await closed;
    },
  };
}
