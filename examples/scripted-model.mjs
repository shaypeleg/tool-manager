let callId = 0;
const usage = {
  inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
};
function response(content, reason) {
  return { content, finishReason: { unified: reason, raw: undefined }, usage, warnings: [] };
}
function call(name, args) {
  return response([{ type: 'tool-call', toolCallId: `scripted-${++callId}`, toolName: name, input: JSON.stringify(args) }], 'tool-calls');
}
function requestedTool(question) {
  if (/disput|challeng|deadline|how long.*dispute/i.test(question)) return 'dispute_policy';
  if (/payment terms|payment methods|accepted methods|how.*pay\b|days after|when.*invoices.*due/i.test(question)) return 'payment_terms';
  if (/payment history|payments|paid|received/i.test(question)) return 'payment_history';
  if (/balance|outstanding.*customer/i.test(question)) return 'account_balance';
  if (/\b(?:clients|customers)\b/i.test(question) && !/\binvoices\b/i.test(question)) return 'list_clients';
  if (/list|all invoices|invoices.*customer/i.test(question)) return 'list_invoices';
  if (/details|status|due date|when.*due|issued/i.test(question)) return 'invoice_details';
  if (/disput|challeng|how long/i.test(question)) return 'dispute_policy';
  return 'lookup_invoice';
}
function answer(name, value) {
  const money = amount => `${value.currency} ${Number(amount).toFixed(2)}`;
  switch (name) {
    case 'dispute_policy': return `Customers have ${value.dispute_days} days to dispute an invoice.`;
    case 'payment_terms': return `Invoices are due ${value.due_days} days after issue. Accepted methods: ${value.accepted_methods.join(', ')}.`;
    case 'payment_history': return `Invoice ${value.invoice_id} payments: ${value.payments.map(payment => `${payment.currency} ${Number(payment.amount).toFixed(2)} received ${payment.received_date} (${payment.payment_id})`).join('; ')}.`;
    case 'list_clients': return `Clients: ${value.clients.map(client => `${client.customer_id}: ${client.name}`).join('; ')}.`;
    case 'list_invoices': return `${value.customer_id === 'all' ? 'All clients’' : `Customer ${value.customer_id}`} invoices: ${value.invoices.map(invoice => `${invoice.invoice_id}, ${invoice.status}, ${invoice.currency} ${Number(invoice.amount_due).toFixed(2)} due ${invoice.due_date} (customer ${invoice.customer_id})`).join('; ')}.`;
    case 'account_balance': return `Customer ${value.customer_id} has ${money(value.amount_due)} outstanding across ${value.open_invoices} open invoice(s).`;
    case 'invoice_details': return `Invoice ${value.invoice_id} is ${value.status}, issued ${value.issued_date}, due ${value.due_date}. Total ${money(value.amount_total)}, paid ${money(value.amount_paid)}, due ${money(value.amount_due)}.`;
    default: return `Invoice ${value.invoice_id} has ${money(value.amount_due)} due.`;
  }
}

export default {
  specificationVersion: 'v4', provider: 'scripted-example', modelId: 'synthetic-billing', supportedUrls: {},
  async doGenerate(options) {
    const question = options.prompt.filter(message => message.role === 'user').at(-1)?.content
      .filter(part => part.type === 'text').map(part => part.text).join(' ') ?? '';
    const name = requestedTool(question);
    const results = options.prompt.filter(message => message.role === 'tool').flatMap(message => message.content)
      .filter(part => part.type === 'tool-result' && part.toolName === name);
    const completed = results.at(-1)?.output;
    if (completed?.type === 'json') return response([{ type: 'text', text: `Scripted example. ${answer(name, completed.value)}` }], 'stop');
    const invoice = question.match(/\b(?:invoice|bill)(?:\s+(?:number|id))?\s+(\d+)\b/i)?.[1];
    const customer = question.match(/\b(?:customer|client)(?:\s+(?:number|id))?\s+(\d+)\b/i)?.[1];
    const args = ['dispute_policy', 'payment_terms', 'list_clients'].includes(name) ? {}
      : name === 'list_invoices' ? (customer ? { customer_id: customer } : /all (?:invoices|clients|customers)/i.test(question) ? { customer_id: 'all' } : undefined)
      : name === 'account_balance' ? (customer ? { customer_id: customer } : undefined)
        : invoice ? { invoice_id: invoice } : undefined;
    if (!args) return response([{ type: 'text', text: `Scripted example. Supply a ${['list_invoices', 'account_balance'].includes(name) ? 'customer' : 'invoice'} ID${name === 'list_invoices' ? ' or explicitly select all clients' : ''} for this request.` }], 'stop');
    const tools = options.tools?.map(tool => tool.name) ?? [];
    if (tools.includes('select_tool')) return call('select_tool', { id: `billing.${name}`, version: name === 'lookup_invoice' ? '1.2' : '1.0' });
    if (tools.includes(name)) return call(name, args);
    return response([{ type: 'text', text: 'Scripted example. Ask about invoice details, payment history, customer invoices, account balances, payment terms or disputes.' }], 'stop');
  },
  async doStream() { throw new Error('scripted_streaming_not_supported'); },
};
