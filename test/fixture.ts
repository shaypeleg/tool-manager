import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { parseCatalog } from '../src/catalog.ts';
import { createDiscoveryHandler } from '../src/discovery.ts';
import type { Catalog, Definition, JsonObject } from '../src/domain.ts';
import { createBillingDefinitions, createPolicyHandler, invoiceResult, policyResult } from '../src/developer/providers.ts';
import { additionalBillingResult, additionalBillingTools } from '../src/developer/billing.ts';
import type { BillingManual } from '../src/developer/providers.ts';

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
  const counts = { invoice: 0, policy: 0, policyRequests: 0, policyInitializations: 0, policyMetadataReads: 0, manual: 0,
    discoverySearches: 0, discoveryPreparations: 0 };
  const controls: Controls = { discoveryOnline: true, metadataOnline: true };
  let catalog: Catalog;
  let policyDefinition: Definition;
  let invoiceManual: BillingManual;
  const discovery = createDiscoveryHandler({
    getCatalog: () => catalog,
    principals: new Map([[tokens.alice, 'alice'], [tokens.bob, 'bob']]),
  });
  const policy = createPolicyHandler({
    tokens: () => [tokens.service, ...(controls.additionalServiceTokens ?? [])],
    definition: () => policyDefinition,
    additionalTools: () => additionalBillingTools.filter(tool => !tool.path).map(tool => tool.definition),
    executeTool: additionalBillingResult,
    beforeInitialize: async token => { if (controls.policyInitializeGate?.token === token) await controls.policyInitializeGate.wait; },
    beforeList: async () => {
      counts.policyMetadataReads++;
      await controls.metadataDelay;
      if (!controls.metadataOnline) throw new McpError(ErrorCode.InternalError, 'metadata_unavailable');
    },
    execute: token => {
      counts.policy++;
      return controls.policyResultForToken?.(token) ?? controls.policyResponse ?? policyResult();
    },
  });
  const servePolicy = async (request: IncomingMessage, response: ServerResponse) => {
    let body: unknown;
    if (request.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body !== null && typeof body === 'object' && 'method' in body && body.method === 'tools/call') counts.policyRequests++;
      if (body !== null && typeof body === 'object' && 'method' in body && body.method === 'initialize') counts.policyInitializations++;
    }
    if (controls.policyRedirect) {
      response.writeHead(302, { location: controls.policyRedirect });
      response.end();
      return;
    }
    await policy.handle(request, response, body);
  };
  const server = createServer({ cert: await readFile(certificate), key: await readFile(privateKey) }, (request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'https://localhost');
      const path = url.pathname;
      if (path === '/discovery') {
        if (!controls.discoveryOnline) return json(response, 503, { error: 'unavailable' });
        let body: unknown;
        if (request.method === 'POST') {
          const chunks: Buffer[] = [];
          for await (const chunk of request) chunks.push(Buffer.from(chunk));
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const rpc = body as { method?: string; params?: { name?: string } };
          if (rpc.method === 'tools/call' && rpc.params?.name === 'search_tools') counts.discoverySearches++;
          if (rpc.method === 'tools/call' && rpc.params?.name === 'prepare_tool') counts.discoveryPreparations++;
        }
        return discovery.handle(request, response, body);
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
      for (const { definition, path: template } of additionalBillingTools) {
        if (!template || request.method !== 'GET') continue;
        const match = path.match(new RegExp(`^${template.replace(/\{[^}]+\}/g, '([^/]+)')}$`));
        if (!match) continue;
        const key = template.match(/\{([^}]+)\}/)?.[1];
        const result = additionalBillingResult(definition.name, key ? { [key]: decodeURIComponent(match[1]!) } : Object.fromEntries(url.searchParams));
        return json(response, result ? 200 : 404, result ?? { error: 'not_found' });
      }
      if (request.method === 'GET' && path.startsWith('/invoices/')) {
        await controls.invoiceDelay;
        if (controls.invoiceRedirect) {
          response.writeHead(302, { location: controls.invoiceRedirect });
          response.end();
          return;
        }
        const result = controls.invoiceResponse ?? invoiceResult(decodeURIComponent(path.slice('/invoices/'.length)));
        return json(response, result ? 200 : 404, result ?? { error: 'not_found' });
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
  ({ invoiceManual, policyDefinition } = createBillingDefinitions(origin));
  return {
    origin, catalog, tokens, counts, controls, policyDefinition, invoiceManual,
    notifyPolicyChange: () => policy.notifyChange(),
    notifyDiscoveryChange: () => discovery.notifyChange(),
    async close() {
      await discovery.close();
      await policy.close();
      const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      server.closeAllConnections();
      await closed;
    },
  };
}
