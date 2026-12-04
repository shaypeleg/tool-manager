import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

const { createWebServer } = await import(new URL('../web/server.mjs', import.meta.url).href);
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
  const { server } = await createWebServer(env, upstream ? { fetch: upstream } : undefined);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    async chat(body: unknown, requestOrigin = origin) {
      return fetch(`${origin}/api/chat`, {
        method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json' },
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

test('web preview serves the chat and placeholder and prevents cross-origin requests', async () => {
  const app = await start({});
  try {
    const page = await fetch(app.origin).then(response => response.text());
    assert.match(page, /Billing assistant/);
    assert.match(page, /Flow visualization/);
    for (const path of ['/chat-markdown.mjs', '/vendor/markdown-it.mjs']) {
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
      ['Show payment history for invoice 123', /74\.50 USD.*2026-11-20/],
      ['What is the balance for customer 456?', /125\.50 USD.*1/],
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
    assert.match(balance.answer, /Customer \*\*456\*\* has \*\*125\.50 USD/);
    const related = await app.chat({ message: 'Payment history for this invoice', conversationId: first.conversationId }).then(response => response.json());
    assert.match(related.answer, /Invoice \*\*123\*\* received \*\*74\.50 USD/);
    await app.chat({ message: 'Payment History for invoice 123', conversationId: first.conversationId });
    const due = await app.chat({ message: 'whats the amount due for this invoice', conversationId: first.conversationId }).then(response => response.json());
    assert.match(due.answer, /125\.50 USD/);
    const fresh = await app.chat({ message: 'check account balance for this customer' }).then(response => response.json());
    assert.match(fresh.answer, /Supply a customer ID/);
    const clarified = await app.chat({ message: '456', conversationId: fresh.conversationId }).then(response => response.json());
    assert.match(clarified.answer, /Customer \*\*456\*\* has \*\*125\.50 USD/);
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
