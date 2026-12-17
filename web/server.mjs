import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createRuntimeAgentClient } from './runtime-agent.mjs';
import { createFlowTrace } from './flow.mjs';
import { deploymentOptions } from './deployment.mjs';
// Source execution in development; the container ships the compiled modules.
const { createWebToolManager, ToolManagerError } = await import('../src/tool-manager.ts').catch(error => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  return import('../dist/src/tool-manager.js');
});
const { additionalBillingResult, sampleInvoices } = await import('../src/developer/billing.ts').catch(error => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  return import('../dist/src/developer/billing.js');
});

const sessionLifetime = 30 * 60_000;
const sessionLimit = 64;
const turnLimit = 16;
const activeLimit = 8;
const hostPattern = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const securityHeaders = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(response, status, data) {
  response.writeHead(status, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function readJSON(request, maximum = 24_576) {
  if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'Send the message as JSON.');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maximum) {
      request.resume();
      throw new RequestError(413, 'The message is too long.');
    }
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new RequestError(400, 'The message could not be read.'); }
  return data;
}

async function readMessage(request) {
  const data = await readJSON(request);
  const message = typeof data?.message === 'string' ? data.message.trim() : '';
  const conversationId = data?.conversationId;
  if (!message || message.length > 4000 || (conversationId !== undefined &&
    (typeof conversationId !== 'string' || !/^[a-f0-9-]{36}$/i.test(conversationId))) ||
    Object.keys(data).some(key => key !== 'message' && key !== 'conversationId')) {
    throw new RequestError(400, 'Enter a message of 1 to 4,000 characters.');
  }
  return { message, conversationId };
}

async function previewReply({ messages }) {
  let question = messages.at(-1).content.toLowerCase();
  const previous = messages.slice(0, -1);
  const prompt = previous.findLast(message => message.role === 'user')?.content ?? '';
  const reply = previous.findLast(message => message.role === 'assistant')?.content ?? '';
  // A bare ID answers the preceding clarification, rather than starting a new task.
  if (/^\d+$/.test(question) && /Supply a[n]? (?:customer|invoice) ID/.test(reply)) {
    const resource = reply.includes('customer ID') ? 'customer' : 'invoice';
    question = prompt.toLowerCase() + ' ' + resource + ' ' + question;
  }
  let invoice;
  let customer;
  for (const message of [...previous, { role: 'user', content: question }]) {
    // Only successful preview results introduce related resource IDs. Help and
    // unavailable responses mention sample IDs that are not the user's context.
    if (message.role !== 'user' && !message.content.startsWith('### Sample')) continue;
    const content = message.content.replace(/\*/g, '');
    const customers = [...new Set([...content.matchAll(/\b(?:customer|client)(?:\s+(?:id|number))?\s*#?\s*(\d+)\b/gi)].map(match => match[1]))];
    const invoices = [...new Set([...content.matchAll(/\b(?:invoice|bill)(?:\s+(?:id|number))?\s*#?\s*(\d+)\b/gi)].map(match => match[1]))];
    const nextCustomer = customers.length === 1 ? customers[0] : undefined;
    const nextInvoice = invoices.length === 1 ? invoices[0] : undefined;
    if (customers.length > 1) { customer = undefined; invoice = undefined; }
    if (invoices.length > 1) invoice = undefined;
    if (nextCustomer && nextCustomer !== customer) invoice = undefined;
    customer = nextCustomer ?? customer;
    invoice = nextInvoice ?? invoice;
  }
  if (/payment terms|payment methods|accepted methods|how.*pay\b|days after/.test(question)) {
    return { answer: '### Sample payment terms\n\nInvoices are due **30 days** after issue. Accepted methods: **bank transfer** and **card**.' };
  }
  if (/payment history|payments|paid|received/.test(question)) {
    if (!invoice) return { answer: 'Supply an invoice ID to see sample payment history.' };
    const result = additionalBillingResult('payment_history', { invoice_id: invoice });
    return { answer: result ? `### Sample payment history\n\nInvoice **${invoice}** ${result.payments.map(payment => `received **${payment.amount.toFixed(2)} ${payment.currency}** on **${payment.received_date}** (payment ${payment.payment_id})`).join('; ') || 'has no payments received'}.`
      : 'That sample invoice is unavailable.' };
  }
  if (/\b(?:clients|customers)\b/.test(question) && !/invoice|balance/.test(question)) {
    const result = additionalBillingResult('list_clients', {});
    return { answer: `### Sample clients\n\n${result.clients.map(client => `- **${client.name}** — customer **${client.customer_id}**`).join('\n')}` };
  }
  if (/balance/.test(question)) {
    if (!customer) return { answer: 'Supply a customer ID to see a sample account balance.' };
    const result = additionalBillingResult('account_balance', { customer_id: customer });
    return { answer: result ? `### Sample account balance\n\nCustomer **${customer}** has **${result.amount_due.toFixed(2)} ${result.currency}** outstanding across **${result.open_invoices}** open invoices.` : 'That sample customer is unavailable.' };
  }
  if (/list|all invoices|invoices.*(?:customer|client)/.test(question)) {
    const all = /all (?:clients|customers)|all invoices/.test(question) && !/\b(?:customer|client)\s+\d+/.test(question);
    if (!customer && !all) return { answer: 'Select all clients or supply a specific customer ID to list sample invoices.' };
    const result = additionalBillingResult('list_invoices', { customer_id: all ? 'all' : customer });
    return { answer: result ? `### Sample customer invoices\n\n${result.invoices.map(value => `Customer **${value.customer_id}**: invoice **${value.invoice_id}** is **${value.status}**, with **${value.amount_due.toFixed(2)} ${value.currency}** due on **${value.due_date}**.`).join('\n\n')}` : 'That sample customer is unavailable.' };
  }
  if (/details|status|due date|when.*due|issued/.test(question)) {
    if (!invoice) return { answer: 'Supply an invoice ID to see sample invoice details.' };
    const result = additionalBillingResult('invoice_details', { invoice_id: invoice });
    return { answer: result ? `### Sample invoice details\n\nInvoice **${invoice}** for customer **${result.customer_id}** is **${result.status}**. Issued **${result.issued_date}**, due **${result.due_date}**. Total **${result.amount_total.toFixed(2)} USD**, paid **${result.amount_paid.toFixed(2)} USD**, amount due **${result.amount_due.toFixed(2)} USD**.` : 'That sample invoice is unavailable.' };
  }
  if (question.includes('dispute')) return { answer: '### Dispute policy\n\nIn the sample billing policy, customers have **30 days** to dispute an invoice.' };
  const selected = sampleInvoices.find(value => value.invoice_id === invoice);
  if (selected) return { answer: [
    `### Sample invoice ${invoice}`,
    '',
    '| Field | Details |',
    '| --- | --- |',
    `| Invoice ID | ${invoice} |`,
    `| Amount due | **${selected.amount_due.toFixed(2)} ${selected.currency}** |`,
  ].join('\n') };
  if (invoice) return { answer: 'That sample invoice is unavailable.' };
  if (/\binvoice\b/.test(question) && /amount due|owe|this invoice|that invoice/.test(question)) {
    return { answer: 'Supply an invoice ID to see the sample amount due.' };
  }
  return { answer: 'This local preview supports listing clients, invoices for one or all clients, invoice details, payment history, account balances, payment terms and dispute policy. There are five sample clients with four invoices each. Try “List all clients”, “List all invoices”, or “List invoices for customer 456”.' };
}

export async function createWebServer(env = process.env, dependencies) {
  const deployment = deploymentOptions(env);
  let manager;
  const toolManager = () => manager ??= createWebToolManager(env);
  const agentClient = dependencies?.agentClient ?? await createRuntimeAgentClient(env, dependencies);
  const answerMessage = agentClient ?? previewReply;
  const mode = agentClient ? 'watsonx' : 'preview';
  const sessions = new Map();
  let activeRequests = 0;
  const assets = new Map(await Promise.all([
    ['/', './public/index.html', 'text/html'],
    ['/app.css', './public/app.css', 'text/css'],
    ['/app.js', './public/app.js', 'text/javascript'],
    ['/flow.js', './public/flow.js', 'text/javascript'],
    ['/flow.css', './public/flow.css', 'text/css'],
    ['/tools', './public/tools.html', 'text/html'],
    ['/tools.css', './public/tools.css', 'text/css'],
    ['/tools.js', './public/tools.js', 'text/javascript'],
    ['/chat-markdown.mjs', './chat-markdown.mjs', 'text/javascript'],
    ['/vendor/markdown-it.mjs', import.meta.resolve('markdown-it/browser'), 'text/javascript'],
  ].map(async ([url, file, media]) => [url, { data: await readFile(new URL(file, import.meta.url)), media }])));

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 8_000 }, async (request, response) => {
    try {
      const host = request.headers.host;
      const path = request.url;
      // Code Engine probes use an internal host; this endpoint reveals no configuration.
      if (deployment.origin && request.method === 'GET' && path === '/healthz') return json(response, 200, { status: 'ok' });
      if (!host || !hostPattern.test(host) && host !== deployment.host) throw new RequestError(403, 'Open the app through its configured address.');
      const requestOrigin = host === deployment.host ? deployment.origin : `http://${host}`;
      if (request.method === 'GET' && assets.has(path)) {
        const asset = assets.get(path);
        response.writeHead(200, { ...securityHeaders, 'Content-Type': `${asset.media}; charset=utf-8` });
        response.end(asset.data);
        return;
      }
      if (request.method === 'GET' && path === '/healthz') return json(response, 200, { status: 'ok' });
      if (request.method === 'GET' && path === '/api/status') return json(response, 200, { mode,
        ...(mode === 'watsonx' ? { model: env.TOOL_MANAGER_WATSONX_MODEL ?? null, execution: 'utcp',
          ...(env.TOOL_MANAGER_DISCOVERY_MODE === 'wxo' ? { discovery: 'wxo-workflows', endpointScope: 'fixtures' } : {}) } : {}) });
      if (path === '/v1/chat/completions' && env.TOOL_MANAGER_EXTERNAL_AGENT_TOKEN) {
        if (request.method !== 'POST') throw new RequestError(405, 'Use POST to send a message.');
        const digest = value => createHash('sha256').update(value).digest();
        if (!timingSafeEqual(digest(request.headers.authorization ?? ''), digest(`Bearer ${env.TOOL_MANAGER_EXTERNAL_AGENT_TOKEN}`))) {
          throw new RequestError(401, 'Authentication required.');
        }
        const body = await readJSON(request);
        if (body?.stream || !Array.isArray(body?.messages) || !body.messages.length || body.messages.length > 32
          || body.messages.at(-1)?.role !== 'user' || body.messages.some(message => !['user', 'assistant', 'system'].includes(message?.role)
            || typeof message.content !== 'string' || !message.content.trim() || message.content.length > 4000)) {
          throw new RequestError(400, 'Send a non-streaming conversation ending with a user message.');
        }
        if (activeRequests >= activeLimit) throw new RequestError(429, 'The agent is busy. Try again later.');
        activeRequests++;
        const signal = new AbortController();
        response.once('close', () => signal.abort());
        try {
          const conversationId = typeof request.headers['x-ibm-thread-id'] === 'string'
            && /^[a-f0-9-]{36}$/i.test(request.headers['x-ibm-thread-id']) ? request.headers['x-ibm-thread-id'] : randomUUID();
          const reply = await answerMessage({ messages: body.messages, conversationId, signal: signal.signal });
          return json(response, 200, { id: `chatcmpl-${randomUUID()}`, object: 'chat.completion', created: Math.floor(Date.now() / 1000),
            model: env.TOOL_MANAGER_WATSONX_MODEL ?? 'tool-manager', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: reply.answer } }] });
        } finally { activeRequests--; }
      }
      if (request.method === 'GET' && path === '/api/tools/export') {
        response.setHeader('Content-Disposition', 'attachment; filename="tool-manager.json"');
        return json(response, 200, toolManager().exportState());
      }
      if (path?.split('?')[0] === '/api/tools/manual/download') {
        if (request.method !== 'GET') throw new RequestError(405, 'Use GET to download a manual.');
        const parameters = new URL(path, requestOrigin).searchParams;
        if (parameters.getAll('id').length !== 1 || parameters.getAll('version').length !== 1
          || [...parameters.keys()].some(key => !['id', 'version'].includes(key))) {
          throw new RequestError(400, 'Choose one tool ID and version to download.');
        }
        const id = parameters.get('id');
        const version = parameters.get('version');
        const manual = toolManager().exportManual({ id, version });
        response.setHeader('Content-Disposition', `attachment; filename="${id}-${version.replace(/[^A-Za-z0-9_.-]/g, '_')}.utcp.json"`);
        return json(response, 200, manual);
      }
      if (path === '/api/tools/manual') {
        if (deployment.publicDemo) throw new RequestError(403, 'The public demo supports sample endpoints only.');
        if (request.method !== 'POST') throw new RequestError(405, 'Use POST to load a manual.');
        if (request.headers.origin !== requestOrigin) throw new RequestError(403, 'Load manuals from this app.');
        return json(response, 200, await toolManager().previewManual(await readJSON(request), env));
      }
      if (path === '/api/tools') {
        if (request.method === 'GET') return json(response, 200, { ...toolManager().snapshot(),
          scope: deployment.publicDemo ? 'public-demo' : 'local' });
        if (request.method !== 'POST') throw new RequestError(405, 'Use POST to change a tool.');
        if (request.headers.origin !== requestOrigin) throw new RequestError(403, 'Make tool changes from this app.');
        const change = await readJSON(request, 131_072);
        if (deployment.publicDemo && !['add', 'enable', 'disable', 'remove', 'restore'].includes(change?.action)) {
          throw new RequestError(403, 'The public demo supports sample endpoints only.');
        }
        if (change?.action === 'save-manual') throw new RequestError(400, 'Import a manual through its URL.');
        return json(response, 200, change?.action === 'add-manual'
          ? await toolManager().registerManual(change, env) : toolManager().mutate(change));
      }
      if (path !== '/api/chat') throw new RequestError(404, 'Page not found.');
      if (request.method !== 'POST') throw new RequestError(405, 'Use POST to send a message.');
      if (request.headers.origin !== requestOrigin) throw new RequestError(403, 'Send messages from this chat app.');
      const { message, conversationId } = await readMessage(request);
      const now = Date.now();
      for (const [id, session] of sessions) {
        if (!session.pending && session.expiresAt <= now) sessions.delete(id);
      }
      const existing = conversationId ? sessions.get(conversationId) : undefined;
      if (conversationId && !existing) throw new RequestError(409, 'This chat expired. Start a new chat.');
      if (existing?.pending) throw new RequestError(409, 'Wait for the current reply before sending another message.');
      if (existing?.messages.length >= turnLimit * 2) throw new RequestError(409, 'This chat reached its limit. Start a new chat.');
      if (activeRequests >= activeLimit || (!existing && sessions.size >= sessionLimit)) {
        throw new RequestError(429, 'The local chat is busy. Try again later.');
      }
      const id = conversationId ?? randomUUID();
      const session = existing ?? { messages: [], threadId: undefined, pending: false, expiresAt: now + sessionLifetime };
      sessions.set(id, session);
      session.pending = true;
      activeRequests++;
      const disconnect = new AbortController();
      response.once('close', () => disconnect.abort());
      const streaming = request.headers.accept?.split(',').some(value => value.trim() === 'application/x-ndjson');
      const emit = event => {
        if (streaming && !response.destroyed) response.write(JSON.stringify(event) + '\n');
      };
      const trace = createFlowTrace(emit);
      if (streaming) {
        response.writeHead(200, { ...securityHeaders, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
        emit({ type: 'status', state: 'running', source: mode, label: mode === 'preview' ? 'Local preview · simulated flow' : 'Waiting for agent activity' });
      }
      try {
        const messages = [...session.messages, { role: 'user', content: message }];
        if (streaming && mode === 'preview') {
          // Preview generates sample text locally; these events are explicitly simulated.
          const { setTimeout: delay } = await import('node:timers/promises');
          for (const [index, name] of ['search_tools', 'describe_tool', 'sample_reply'].entries()) {
            trace.step({ type: 'tool_calls', source: 'preview', tool_calls: [{ id: String(index), name }] });
            await delay(220, undefined, { signal: disconnect.signal });
            trace.step({ type: 'tool_response', tool_call_id: String(index) });
          }
        }
        const reply = await answerMessage({ messages, conversationId: id, threadId: session.threadId, signal: disconnect.signal,
          ...(streaming && agentClient ? { onEvent: details => trace.step(details) } : {}) });
        const callCount = trace.finish();
        session.messages = [...messages, { role: 'assistant', content: reply.answer }];
        session.threadId = reply.threadId;
        session.expiresAt = Date.now() + sessionLifetime;
        const result = { conversationId: id, answer: reply.answer };
        if (streaming) {
          emit({ type: 'status', state: 'completed', source: mode, label: mode === 'preview' ? 'Simulated flow complete'
            : callCount ? 'Flow complete' : 'Agent replied · no tool trace provided' });
          emit({ type: 'complete', ...result });
          response.end();
        } else json(response, 200, result);
      } catch (failure) {
        if (!existing) sessions.delete(id);
        trace.finish(true);
        if (!response.destroyed) {
          const modelFailure = failure?.source === 'model';
          const status = failure?.upstreamStatus;
          const error = modelFailure ? status === 525
            ? 'WxO model gateway returned HTTP 525: its upstream SSL handshake failed. Retry later or configure an available model route.'
            : `The WxO model connection failed${Number.isInteger(status) ? ` (HTTP ${status})` : ''}. Check the model route, access and Service ID credential.`
            : 'The agent could not finish. Check model settings, tool availability and access, then try again.';
          const details = { error, ...(modelFailure ? { code: 'model_unavailable' } : {}) };
          if (streaming) { emit({ type: 'error', ...details }); response.end(); }
          else json(response, 502, details);
        }
      } finally {
        activeRequests--;
        session.pending = false;
      }
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof RequestError || error instanceof ToolManagerError) json(response, error.status, { error: error.message });
      else json(response, 500, { error: 'The local app could not complete the request.' });
    }
  });
  server.once('close', () => { void agentClient?.close?.(); });
  return { server, mode };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { server, mode } = await createWebServer();
    const port = Number(process.env.TOOL_MANAGER_WEB_PORT ?? 8080);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid_port');
    server.once('error', () => { console.error('Could not bind the web server. Check the configured port.'); process.exitCode = 1; });
    server.listen(port, process.env.TOOL_MANAGER_WEB_HOST ?? '127.0.0.1', () => {
      console.log(`Tool Manager web listening on port ${port} (${mode}).`);
    });
    const stop = () => {
      server.close();
      const timer = setTimeout(() => server.closeAllConnections(), 1000);
      timer.unref();
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch {
    console.error('Could not start Tool Manager web. Check the WxO instance URL, Service ID key, agent UUID, and port.');
    process.exitCode = 1;
  }
}
