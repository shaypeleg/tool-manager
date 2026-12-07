import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

const { createWebServer } = await import(new URL('../web/server.mjs', import.meta.url).href);
const { createAgentClient } = await import(new URL('../web/watsonx.mjs', import.meta.url).href);
const { createChatMarkdown } = await import(new URL('../web/chat-markdown.mjs', import.meta.url).href);
const { default: MarkdownIt } = await import(import.meta.resolve('markdown-it/browser'));
const agentId = '3b798854-1584-4f16-a88c-902ba4986acc';
const base = 'https://wxo.invalid/instances/test';
const key = 'fixture-service-id-key';
const token = 'fixture-wxo-token';
const authUrl = 'https://account-iam.platform.saas.ibm.com/api/2.0/apikeys/token';
const liveEnv = {
  TOOL_MANAGER_WATSONX_URL: base,
  TOOL_MANAGER_WATSONX_API_KEY: key,
  TOOL_MANAGER_WATSONX_AGENT_ID: agentId,
};

async function start(env: Record<string, string>, upstream?: typeof fetch) {
  // Keep transport/session tests independent of the production UTCP agent loop.
  const { server } = await createWebServer(env, upstream ? { agentClient: createAgentClient(env, { fetch: upstream }) } : undefined);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    async chat(body: unknown, requestOrigin = origin, accept = 'application/json') {
      return fetch(`${origin}/api/chat`, {
        method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json', Accept: accept },
        body: JSON.stringify(body),
      });
    },
    async close() { await new Promise<void>((resolve, reject) => server.close((error?: Error) => error ? reject(error) : resolve())); },
  };
}

test('chat Markdown renders the agent format and treats embedded HTML as text', () => {
  const markdown = createChatMarkdown(MarkdownIt);
  const reply = markdown.render([
    '### Invoice lookup', '', '- **Amount due**', '- *Currency*', '', '---', '',
    '| Field | Details |', '| --- | --- |', '| Invoice ID | 123 |', '',
    'First line', 'Second line', '', '<em>Raw HTML</em>',
    '![Invoice image](https://images.example.test/invoice.png)',
    '[Billing policy](https://example.test/policy) [Invalid link](file:///etc/passwd)',
  ].join('\n'));
  assert.match(reply, /<h3>Invoice lookup<\/h3>/);
  assert.match(reply, /<ul>\s*<li><strong>Amount due<\/strong><\/li>\s*<li><em>Currency<\/em><\/li>/);
  assert.match(reply, /<hr>/);
  assert.match(reply, /<div class="markdown-table"><table>[\s\S]*<th>Field<\/th>[\s\S]*<td>123<\/td>[\s\S]*<\/table><\/div>/);
  assert.match(reply, /First line<br>\s*Second line/);
  assert.match(reply, /&lt;em&gt;Raw HTML&lt;\/em&gt;/);
  assert.match(reply, /<a href="https:\/\/example\.test\/policy">Billing policy<\/a>/);
  assert.match(reply, /Invoice image/);
  assert.doesNotMatch(reply, /<img\b|href="file:/);
});

test('web preview serves the chat and flow visualization and prevents cross-origin requests', async () => {
  const app = await start({});
  try {
    const page = await fetch(app.origin).then(response => response.text());
    assert.match(page, /Billing assistant/);
    assert.deepEqual([...page.matchAll(/data-prompt="([^"]+)"/g)].map(match => match[1]), [
      'What can you do?', 'How much is due on invoice 123?', 'What is the balance for customer 456?',
    ]);
    assert.match(page, /Flow visualization/);
    assert.doesNotMatch(page, /Placeholder/);
    for (const path of ['/chat-markdown.mjs', '/vendor/markdown-it.mjs', '/flow.js']) {
      const asset = await fetch(`${app.origin}${path}`);
      assert.equal(asset.status, 200);
      assert.match(asset.headers.get('Content-Type') ?? '', /^text\/javascript/);
      await asset.text();
    }
    assert.deepEqual(await fetch(`${app.origin}/api/status`).then(response => response.json()), { mode: 'preview' });
    assert.equal((await app.chat({ message: 'Invoice 123' }, 'https://other.invalid')).status, 403);
    assert.equal((await app.chat({ message: 'Invoice 123', thread_id: 'foreign-thread' })).status, 400);
    assert.equal((await app.chat({ message: 'Invoice 123', conversationId: agentId })).status, 409);
    const first = await app.chat({ message: 'Invoice 123' }).then(response => response.json());
    assert.match(first.answer, /\| Amount due \| \*\*125\.50 USD\*\* \|/);
    const next = await app.chat({ message: 'Dispute window?', conversationId: first.conversationId }).then(response => response.json());
    assert.match(next.answer, /30 days/);
    assert.equal(next.conversationId, first.conversationId);
  } finally { await app.close(); }
});

test('web chat calls the native agent and resumes its thread without returning credentials or upstream IDs', async () => {
  let authenticationCount = 0;
  const recorded: unknown[] = [];
  const threads: Array<string | null> = [];
  const app = await start(liveEnv, async (input, init) => {
    const headers = new Headers(init?.headers);
    if (String(input) === authUrl) {
      authenticationCount++;
      assert.equal(headers.get('X-API-Key'), key);
      assert.equal(headers.has('Authorization'), false);
      return Response.json({ token, expires_in: 7200 });
    }
    assert.equal(String(input), `${base}/v1/orchestrate/${agentId}/chat/completions`);
    assert.equal(headers.get('Authorization'), `Bearer ${token}`);
    assert.equal(headers.has('X-API-Key'), false);
    threads.push(headers.get('X-IBM-THREAD-ID'));
    recorded.push(JSON.parse(String(init?.body)));
    return Response.json({ thread_id: 'server-thread-1', choices: [{ message: { content: 'Fixture answer' } }] });
  });
  try {
    const first = await app.chat({ message: 'First question' }).then(response => response.json());
    const second = await app.chat({ message: 'Follow up', conversationId: first.conversationId }).then(response => response.json());
    assert.deepEqual(second, { answer: 'Fixture answer', conversationId: first.conversationId });
    assert.equal(authenticationCount, 1);
    assert.match(threads[0]!, /^[a-f\d-]{36}$/i);
    assert.equal(threads[1], 'server-thread-1');
    assert.deepEqual(recorded, [
      { messages: [{ role: 'user', content: 'First question' }], stream: false },
      { messages: [{ role: 'user', content: 'Follow up' }], stream: false },
    ]);
  } finally { await app.close(); }
});

test('web chat selects the hosted MCP agent in remote mode and keeps the native agent in local mode', async () => {
  const mcpAgentId = '11111111-2222-4333-8444-555555555555';
  for (const [mode, expected] of [['remote', mcpAgentId], ['local', agentId]] as const) {
    const upstreamUrls: string[] = [];
    const app = await start({ ...liveEnv, TOOL_MANAGER_MCP_MODE: mode, TOOL_MANAGER_WATSONX_MCP_AGENT_ID: mcpAgentId }, async input => {
      upstreamUrls.push(String(input));
      return String(input) === authUrl
        ? Response.json({ token, expires_in: 7200 })
        : Response.json({ choices: [{ message: { content: 'Fixture answer' } }] });
    });
    try {
      assert.equal((await app.chat({ message: 'Invoice 123' })).status, 200);
      assert.deepEqual(upstreamUrls, [authUrl, `${base}/v1/orchestrate/${expected}/chat/completions`]);
    } finally { await app.close(); }
  }
});

test('web preview supports the expanded billing questions and rejects unknown sample IDs', async () => {
  const app = await start({});
  try {
    for (const [message, expected] of [
      ['Show invoice 123 details', /200\.00 USD.*74\.50 USD.*125\.50 USD/],
      ['List invoices for customer 456', /invoice \*\*123\*\*.*2026-12-15/],
      ['List all clients', /Northstar Studio[\s\S]*Willow Foods/],
      ['List all invoices', /invoice \*\*142\*\*/],
      ['List invoices for client 457', /invoice \*\*127\*\*/],
      ['List invoices', /Select all clients or supply a specific customer ID/],
      ['Show payment history for invoice 123', /74\.50 USD.*2026-11-20/],
      ['What is the balance for customer 456?', /775\.50 USD.*3/],
      ['What are the payment terms?', /30 days.*bank transfer.*card/],
      ['Invoice 1234', /unavailable/],
      ['Show payment history for invoice 999', /unavailable/],
      ['List invoices for customer 999', /unavailable/],
      ['Show payment history', /Supply an invoice ID/],
      ['What is the account balance?', /Supply a customer ID/],
    ] as const) {
      const reply = await app.chat({ message }).then(response => response.json());
      assert.match(reply.answer, expected);
    }
  } finally { await app.close(); }
});

test('native chat keeps follow-up context in the same WxO header thread, including bare IDs', async () => {
  const threads = new Map<string, Array<{ role: string; content: string }>>();
  const replies = [
    'Customer 456 has invoice 123, with USD 125.50 due.',
    'Customer 456 has USD 125.50 outstanding.',
    'Please provide the invoice ID for payment history.',
    'Invoice 123 received USD 74.50 on 2026-11-20.',
    'Invoice 123 has USD 125.50 due.',
  ];
  const prompts = [
    'list customer 456 invoices', 'check account balance for this customer',
    'Payment history for an invoice', '123', 'whats the amount due for this invoice',
  ];
  let calls = 0;
  const app = await start(liveEnv, async (input, init) => {
    if (String(input) === authUrl) return Response.json({ token, expires_in: 7200 });
    const thread = new Headers(init?.headers).get('X-IBM-THREAD-ID');
    assert.ok(thread);
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body, { messages: [{ role: 'user', content: prompts[calls] }], stream: false });
    const history = threads.get(thread) ?? [];
    assert.equal(history.length, calls * 2, 'every follow-up must continue the same native agent thread');
    history.push({ role: 'user', content: prompts[calls]! });
    history.push({ role: 'assistant', content: replies[calls]! });
    threads.set(thread, history);
    // Some compatible responses omit thread_id: the supplied header must still persist.
    return Response.json({ choices: [{ message: { content: replies[calls++] } }] });
  });
  try {
    let conversationId;
    for (let index = 0; index < prompts.length; index++) {
      const response = await app.chat({ message: prompts[index], conversationId });
      assert.equal(response.status, 200);
      const reply = await response.json();
      assert.equal(reply.answer, replies[index]);
      conversationId = reply.conversationId;
      assert.doesNotMatch(JSON.stringify(reply), /thread_id|X-IBM-THREAD-ID/);
    }
    assert.equal(threads.size, 1);
  } finally { await app.close(); }
});

test('new native chats get separate threads even when WxO does not return a thread ID', async () => {
  const threads: string[] = [];
  const app = await start(liveEnv, async (input, init) => {
    if (String(input) === authUrl) return Response.json({ token, expires_in: 7200 });
    const thread = new Headers(init?.headers).get('X-IBM-THREAD-ID');
    assert.ok(thread);
    threads.push(thread);
    return Response.json({ choices: [{ message: { content: 'Fixture answer' } }] });
  });
  try {
    const first = await app.chat({ message: 'Customer 456 invoices' }).then(response => response.json());
    await app.chat({ message: 'This customer balance', conversationId: first.conversationId });
    const second = await app.chat({ message: 'This customer balance' }).then(response => response.json());
    assert.notEqual(first.conversationId, second.conversationId);
    assert.equal(threads[0], threads[1]);
    assert.notEqual(threads[0], threads[2]);
  } finally { await app.close(); }
});

test('preview resolves customer and invoice follow-ups from the same conversation', async () => {
  const app = await start({});
  try {
    const first = await app.chat({ message: 'list customer 456 invoices' }).then(response => response.json());
    const balance = await app.chat({ message: 'check account balance for this customer', conversationId: first.conversationId }).then(response => response.json());
    assert.match(balance.answer, /Customer \*\*456\*\* has \*\*775\.50 USD/);
    const ambiguous = await app.chat({ message: 'Payment history for this invoice', conversationId: first.conversationId }).then(response => response.json());
    assert.match(ambiguous.answer, /Supply an invoice ID/);
    const related = await app.chat({ message: 'Payment history for invoice 123', conversationId: first.conversationId }).then(response => response.json());
    assert.match(related.answer, /Invoice \*\*123\*\* received \*\*74\.50 USD/);
    await app.chat({ message: 'Payment History for invoice 123', conversationId: first.conversationId });
    const due = await app.chat({ message: 'whats the amount due for this invoice', conversationId: first.conversationId }).then(response => response.json());
    assert.match(due.answer, /125\.50 USD/);
    const fresh = await app.chat({ message: 'check account balance for this customer' }).then(response => response.json());
    assert.match(fresh.answer, /Supply a customer ID/);
    const clarified = await app.chat({ message: '456', conversationId: fresh.conversationId }).then(response => response.json());
    assert.match(clarified.answer, /Customer \*\*456\*\* has \*\*775\.50 USD/);
    const invoiceChat = await app.chat({ message: 'Payment history for this invoice' }).then(response => response.json());
    assert.match(invoiceChat.answer, /Supply an invoice ID/);
    const invoiceReply = await app.chat({ message: '123', conversationId: invoiceChat.conversationId }).then(response => response.json());
    assert.match(invoiceReply.answer, /Invoice \*\*123\*\* received/);
    const freshDue = await app.chat({ message: 'whats the amount due for this invoice' }).then(response => response.json());
    assert.match(freshDue.answer, /Supply an invoice ID/);
    const clarifiedDue = await app.chat({ message: '123', conversationId: freshDue.conversationId }).then(response => response.json());
    assert.match(clarifiedDue.answer, /125\.50 USD/);
    const changed = await app.chat({ message: 'Show balance for customer 999', conversationId: first.conversationId }).then(response => response.json());
    assert.match(changed.answer, /unavailable/);
    const unknown = await app.chat({ message: 'check account balance for this customer', conversationId: first.conversationId }).then(response => response.json());
    assert.match(unknown.answer, /unavailable/);
    const noInvoice = await app.chat({ message: 'Payment history for this invoice', conversationId: first.conversationId }).then(response => response.json());
    assert.match(noInvoice.answer, /Supply an invoice ID/);
  } finally { await app.close(); }
});

const { createFlowTrace } = await import(new URL('../web/flow.mjs', import.meta.url).href);
const { readChatStream } = await import(new URL('../web/public/flow.js', import.meta.url).href);
const streamingAccept = 'application/x-ndjson';
const encoder = new TextEncoder();
const sse = (object: string, delta: unknown) => `event: ${object}\r\ndata: ${JSON.stringify({ object, thread_id: 'stream-thread', choices: [{ delta }] })}\r\n\r\n`;

test('flow tracing routes discovery to MCP, direct calls to tools, and keeps payloads private', () => {
  const events: any[] = [];
  const trace = createFlowTrace((event: unknown) => events.push(event));
  trace.step({ type: 'thinking', content: 'private reasoning' });
  trace.step({ type: 'tool_calls', tool_calls: [
    { id: 'upstream-1', name: 'billing__search_tools', args: { query: 'private query' } },
    { id: 'upstream-2', name: 'tool_manager_lookup_sample_invoice', args: { invoice_id: 'private invoice' } },
    { id: 'upstream-3', name: 'run_tool', args: { id: 'billing.lookup_invoice' } },
  ] });
  trace.step({ type: 'tool_response', tool_call_id: 'unknown', content: 'ignored' });
  trace.step({ type: 'tool_response', tool_call_id: 'upstream-2', content: '{"ok":false,"secret":"private result"}' });
  trace.step({ type: 'tool_response', tool_call_id: 'upstream-1', content: 'private result' });
  trace.step({ type: 'tool_response', tool_call_id: 'upstream-1' });
  assert.equal(trace.finish(), 3);
  assert.deepEqual(events.map(event => [event.to, event.status]), [
    ['mcp', 'running'], ['tool', 'running'], ['mcp', 'running'], ['tool', 'failed'], ['mcp', 'completed'], ['mcp', 'unconfirmed'],
  ]);
  assert.doesNotMatch(JSON.stringify(events), /private|upstream|reasoning|invoice_id/);
});

test('chat streams call starts before upstream finishes, then correlated returns and the answer', async () => {
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  let requestBody: any;
  const app = await start(liveEnv, async (input, init) => {
    if (String(input) === authUrl) return Response.json({ token, expires_in: 7200 });
    requestBody = JSON.parse(String(init?.body));
    return new Response(new ReadableStream({ start(controller) {
      upstream = controller;
      controller.enqueue(encoder.encode(sse('thread.run.step.delta', { step_details: {
        type: 'tool_calls', tool_calls: [{ id: 'private-upstream-id', name: 'search_tools', args: { query: 'private-query' } }],
      } })));
    } }), { headers: { 'content-type': 'text/event-stream' } });
  });
  try {
    const response = await app.chat({ message: 'Invoice 123' }, app.origin, streamingAccept);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type')!, /application\/x-ndjson/);
    const observed: any[] = [];
    let sawStart!: () => void;
    const started = new Promise<void>(resolve => { sawStart = resolve; });
    const completion = readChatStream(response, (event: any) => {
      observed.push(event);
      if (event.type === 'flow' && event.status === 'running') sawStart();
    });
    await started;
    assert.deepEqual(requestBody, { messages: [{ role: 'user', content: 'Invoice 123' }], stream: true });
    assert.equal(observed.some(event => event.type === 'complete'), false);
    // Split CRLF and a UTF-8 character across chunks to exercise incremental framing.
    const rest = encoder.encode(
      sse('thread.run.step.delta', { step_details: { type: 'thinking', content: 'private-thought' } }) +
      sse('thread.run.step.delta', { step_details: { type: 'tool_response', tool_call_id: 'private-upstream-id', content: 'private-result' } }) +
      sse('thread.run.step.delta', { step_details: { type: 'tool_calls', tool_calls: [{ id: 'call-2', name: 'lookup_invoice' }] } }) +
      sse('thread.run.step.delta', { step_details: { type: 'tool_response', tool_call_id: 'call-2', content: '{}' } }) +
      sse('thread.message.delta', { content: 'Invoice ' }) + sse('thread.message.delta', { content: '€125.50' }) + 'data: [DONE]\r\n\r\n');
    for (let offset = 0; offset < rest.length; offset += 7) upstream.enqueue(rest.slice(offset, offset + 7));
    upstream.close();
    const result = await completion;
    assert.equal(result.answer, 'Invoice €125.50');
    assert.match(result.conversationId, /^[a-f\d-]{36}$/);
    const calls = observed.filter(event => event.type === 'flow');
    assert.deepEqual(calls.map(event => [event.to, event.status]), [['mcp', 'running'], ['mcp', 'completed'], ['tool', 'running'], ['tool', 'completed']]);
    assert.equal(calls[0].id, calls[1].id);
    assert.equal(calls[2].id, calls[3].id);
    assert.doesNotMatch(JSON.stringify(observed), /private-|stream-thread|fixture-service|fixture-wxo/);
  } finally { await app.close(); }
});

test('streaming keeps JSON-only upstreams compatible and reports absent tool tracing honestly', async () => {
  const app = await start(liveEnv, async input => String(input) === authUrl
    ? Response.json({ token, expires_in: 7200 }) : Response.json({ choices: [{ message: { content: 'Answer only' } }] }));
  try {
    const events: any[] = [];
    const result = await readChatStream(await app.chat({ message: 'Hello' }, app.origin, streamingAccept), (event: any) => events.push(event));
    assert.equal(result.answer, 'Answer only');
    assert.equal(events.some(event => event.type === 'flow'), false);
    assert.match(events.findLast(event => event.type === 'status').label, /no tool trace/);
  } finally { await app.close(); }
});

test('real WxO event shape uses the completed answer and leaves unreported tool returns unconfirmed', async () => {
  const completion = { object: 'thread.message.completed', thread_id: 'stream-thread',
    choices: [{ message: { role: 'assistant', content: 'Invoice 123 has 125.50 USD due.' } }] };
  const app = await start(liveEnv, async input => String(input) === authUrl
    ? Response.json({ token, expires_in: 7200 }) : new Response(
      sse('thread.message.delta', { content: 'Let me look that up.' }) +
      sse('thread.run.step.delta', { step_details: { type: 'tool_calls', content: '', tool_calls: [{ id: 'call-1', name: 'search_tools' }] } }) +
      sse('thread.run.step.delta', { step_details: { type: 'tool_calls', content: '', tool_calls: [{ id: 'call-2', name: 'run_tool' }] } }) +
      sse('thread.message.delta', { content: 'Invoice 123 has 125.50 USD due.' }) +
      `data: ${JSON.stringify(completion)}\n\n`, { headers: { 'content-type': 'text/event-stream' } }));
  try {
    const events: any[] = [];
    const reply = await readChatStream(await app.chat({ message: 'Invoice 123' }, app.origin, streamingAccept), (event: any) => events.push(event));
    assert.equal(reply.answer, 'Invoice 123 has 125.50 USD due.');
    assert.deepEqual(events.filter(event => event.type === 'flow').map(event => [event.label, event.status]), [
      ['search_tools', 'running'], ['run_tool', 'running'], ['search_tools', 'unconfirmed'], ['run_tool', 'unconfirmed'],
    ]);
  } finally { await app.close(); }
});

test('streaming rejects credential echoes, upstream failures, and malformed streams without leaking them', async () => {
  for (const invalid of [
    sse('thread.run.step.delta', { step_details: { type: 'tool_calls', tool_calls: [{ id: 'call-1', name: token }] } }),
    'data: {invalid}\n\n',
    sse('thread.run.failed', { content: 'upstream-error-private' }),
    sse('thread.message.delta', { content: key.slice(0, 8) }) + sse('thread.message.delta', { content: key.slice(8) }),
  ]) {
    const app = await start(liveEnv, async input => String(input) === authUrl
      ? Response.json({ token, expires_in: 7200 }) : new Response(invalid, { headers: { 'content-type': 'text/event-stream' } }));
    try {
      const response = await app.chat({ message: 'Hello' }, app.origin, streamingAccept);
      const body = await response.text();
      assert.match(body, /"type":"error"/);
      assert.doesNotMatch(body, /"type":"complete"|fixture-wxo|fixture-service|upstream-error-private|stream-thread/);
    } finally { await app.close(); }
  }
});

test('preview stream explicitly identifies its simulation and preserves follow-up conversations', async () => {
  const app = await start({});
  try {
    const events: any[] = [];
    const first = await readChatStream(await app.chat({ message: 'Invoice 123' }, app.origin, streamingAccept), (event: any) => events.push(event));
    assert.match(first.answer, /125\.50/);
    assert.match(events[0].label, /simulated/);
    assert.equal(events[0].source, 'preview');
    assert.deepEqual(events.filter(event => event.type === 'flow' && event.status === 'running').map(event => event.to), ['mcp', 'mcp', 'tool']);
    const followup = await app.chat({ message: 'Payment history for this invoice', conversationId: first.conversationId }).then(response => response.json());
    assert.match(followup.answer, /74\.50/);
  } finally { await app.close(); }
});

test('browser stream reader handles split Unicode and rejects missing completion or in-stream errors', async () => {
  const bytes = encoder.encode(JSON.stringify({ type: 'complete', answer: '€125.50', conversationId: agentId }));
  const response = new Response(new ReadableStream({ start(controller) {
    for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
    controller.close();
  } }), { headers: { 'content-type': streamingAccept } });
  assert.equal((await readChatStream(response, () => {})).answer, '€125.50');
  for (const body of ['{"type":"status"}\n', '{"type":"error","error":"Try again"}\n']) {
    await assert.rejects(readChatStream(new Response(body, { headers: { 'content-type': streamingAccept } }), () => {}));
  }
});

test('disconnecting a browser stream cancels the upstream reader', async () => {
  let cancelled!: () => void;
  const cancellation = new Promise<void>(resolve => { cancelled = resolve; });
  const app = await start(liveEnv, async input => String(input) === authUrl
    ? Response.json({ token, expires_in: 7200 }) : new Response(new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode(sse('thread.run.step.delta', { step_details: {
        type: 'tool_calls', tool_calls: [{ id: 'call-1', name: 'search_tools' }],
      } }))); },
      cancel() { cancelled(); },
    }), { headers: { 'content-type': 'text/event-stream' } }));
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await fetch(`${app.origin}/api/chat`, { method: 'POST', signal: abort.signal,
      headers: { Origin: app.origin, 'Content-Type': 'application/json', Accept: streamingAccept }, body: JSON.stringify({ message: 'Hello' }) });
    const reader = response.body!.getReader();
    await reader.read();
    abort.abort();
    await Promise.race([cancellation, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('upstream_not_cancelled')), 2000); })]);
    await reader.cancel().catch(() => {});
  } finally { clearTimeout(timer); await app.close(); }
});

test('simultaneous browser streams keep their calls and threads isolated', async () => {
  const threads: Array<string | null> = [];
  const app = await start(liveEnv, async (input, init) => {
    if (String(input) === authUrl) return Response.json({ token, expires_in: 7200 });
    const name = JSON.parse(String(init?.body)).messages[0].content === 'Discover' ? 'search_tools' : 'lookup_invoice';
    threads.push(new Headers(init?.headers).get('X-IBM-THREAD-ID'));
    return new Response(sse('thread.run.step.delta', { step_details: { type: 'tool_calls', tool_calls: [{ id: 'same-upstream-id', name }] } }) +
      sse('thread.run.step.delta', { step_details: { type: 'tool_response', tool_call_id: 'same-upstream-id' } }) +
      sse('thread.message.delta', { content: 'Done' }), { headers: { 'content-type': 'text/event-stream' } });
  });
  try {
    const [discovery, execution] = await Promise.all(['Discover', 'Execute'].map(async message => {
      const events: any[] = [];
      const reply = await readChatStream(await app.chat({ message }, app.origin, streamingAccept), (event: any) => events.push(event));
      return { events: events.filter(event => event.type === 'flow'), reply };
    }));
    assert.deepEqual(discovery!.events.map(event => event.to), ['mcp', 'mcp']);
    assert.deepEqual(execution!.events.map(event => event.to), ['tool', 'tool']);
    assert.notEqual(discovery!.reply.conversationId, execution!.reply.conversationId);
    assert.notEqual(threads[0], threads[1]);
  } finally { await app.close(); }
});

test('web chat explains model gateway failures in JSON and streaming responses without leaking upstream details', async () => {
  for (const status of [403, 525]) {
    const { server } = await createWebServer({ TOOL_MANAGER_WATSONX_MODEL: 'fixture-model' }, { agentClient: async () => {
      throw Object.assign(new Error(`${key} ${token}`), { source: 'model', upstreamStatus: status });
    } });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    try {
      assert.deepEqual(await fetch(`${origin}/api/status`).then(response => response.json()), { mode: 'watsonx', model: 'fixture-model', execution: 'utcp' });
      for (const accept of ['application/json', streamingAccept]) {
        const response = await fetch(`${origin}/api/chat`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', Accept: accept },
          body: JSON.stringify({ message: 'Hello' }) });
        const body = await response.text();
        assert.equal(response.status, accept === streamingAccept ? 200 : 502);
        assert.match(body, /model_unavailable/);
        assert.match(body, new RegExp(`HTTP ${status}`));
        if (status === 525) assert.match(body, /upstream SSL handshake failed/);
        assert.ok(!body.includes(key) && !body.includes(token));
      }
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  }
});
