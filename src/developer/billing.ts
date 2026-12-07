import type { Definition, JsonObject, JsonSchema } from '../domain.ts';

const text = { type: 'string' };
const money = { type: 'number', minimum: 0 };
function object(properties: Record<string, unknown>): JsonSchema {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}
const invoiceInput = object({ invoice_id: { type: 'string', minLength: 1 } });
const customerInput = object({ customer_id: { type: 'string', minLength: 1 } });
const invoiceSchema = object({ invoice_id: text, customer_id: text, amount_total: money, amount_paid: money,
  amount_due: money, currency: text, status: { type: 'string', enum: ['open', 'paid'] }, issued_date: text, due_date: text });

// Deterministic simulation data; invoice 123 retains its original amounts and dates.
export const sampleClients = ['Northstar Studio', 'Harbor Retail', 'Cedar Consulting', 'Summit Logistics', 'Willow Foods']
  .map((name, index) => ({ customer_id: String(456 + index), name }));
export const sampleInvoices = sampleClients.flatMap((client, index) => [
  { amount_total: 200 + index * 50, amount_paid: 74.5 + index * 10, issued_date: '2026-11-15', due_date: '2026-12-15' },
  { amount_total: 350 + index * 75, amount_paid: 0, issued_date: '2026-10-15', due_date: '2026-11-14' },
  { amount_total: 180 + index * 30, amount_paid: 180 + index * 30, issued_date: '2026-10-01', due_date: '2026-10-31' },
  { amount_total: 500 + index * 100, amount_paid: 200 + index * 25, issued_date: '2026-12-01', due_date: '2026-12-31' },
].map((amounts, offset) => ({ invoice_id: String(123 + index * 4 + offset), customer_id: client.customer_id,
  ...amounts, amount_due: amounts.amount_total - amounts.amount_paid, currency: 'USD', status: amounts.amount_total === amounts.amount_paid ? 'paid' : 'open' })));

export const additionalBillingTools: Array<{ definition: Definition; path?: string }> = [
  { path: '/invoices/{invoice_id}/details', definition: {
    name: 'invoice_details', description: 'Read invoice details including status, issue date, due date, total charges and amount paid by invoice ID.',
    inputSchema: invoiceInput, outputSchema: invoiceSchema,
  } },
  { path: '/customers/{customer_id}/invoices', definition: {
    name: 'list_invoices', description: 'List invoices for a specific client/customer ID, or explicitly set customer_id to "all" for all clients. A customer_id selection is required. Includes customer IDs, amounts, status and due dates.',
    inputSchema: object({ customer_id: { type: 'string', minLength: 1, description: 'A specific client/customer ID, or "all" to select all clients.' } }),
    outputSchema: object({ customer_id: text, invoices: { type: 'array', items: invoiceSchema } }),
  } },
  { path: '/customers', definition: {
    name: 'list_clients', description: 'List all sample billing clients/customers with their customer IDs and names. Use the customer ID to list a client’s invoices or check their account balance.',
    inputSchema: object({}), outputSchema: object({ clients: { type: 'array', items: object({ customer_id: text, name: text }) } }),
  } },
  { path: '/invoices/{invoice_id}/payments', definition: {
    name: 'payment_history', description: 'Read payment history, received amounts and payment dates for an invoice ID.',
    inputSchema: invoiceInput, outputSchema: object({ invoice_id: text, payments: { type: 'array', items: object({ payment_id: text, amount: money, currency: text, received_date: text }) } }),
  } },
  { path: '/customers/{customer_id}/balance', definition: {
    name: 'account_balance', description: 'Read the outstanding account balance and number of open invoices for a customer ID.',
    inputSchema: customerInput, outputSchema: object({ customer_id: text, amount_due: money, currency: text, open_invoices: { type: 'integer', minimum: 0 } }),
  } },
  { definition: {
    name: 'payment_terms', description: 'Read billing payment terms: how many days after issue an invoice is due and which payment methods are accepted.',
    inputSchema: object({}), outputSchema: object({ due_days: { type: 'integer', minimum: 0 }, accepted_methods: { type: 'array', items: text } }),
  } },
];

// Available fixtures that are deliberately absent from the initial discovery catalog.
export const optionalUtcpTools: Array<{ definition: Definition; path: string }> = [
  { path: '/date', definition: {
    name: 'check_date', description: 'Check the current date and time in UTC.',
    inputSchema: object({}), outputSchema: object({ date: text, datetime: text, timezone: text }),
  } },
  { path: '/invoices/{invoice_id}/pay', definition: {
    name: 'pay_invoice', description: 'Simulate paying the outstanding balance of a sample invoice. No real payment is made.',
    inputSchema: invoiceInput, outputSchema: object({ invoice_id: text, status: text, amount_paid: money, currency: text, simulated: { type: 'boolean' } }),
  } },
];

// All values are synthetic. The original lookup_invoice response stays compatible.
export function additionalBillingResult(name: string, args: JsonObject): JsonObject | undefined {
  if (name === 'check_date') {
    const datetime = new Date().toISOString();
    return { date: datetime.slice(0, 10), datetime, timezone: 'UTC' };
  }
  const invoice = sampleInvoices.find(value => value.invoice_id === args.invoice_id);
  if (name === 'payment_terms') return { due_days: 30, accepted_methods: ['bank_transfer', 'card'] };
  if (name === 'list_clients') return { clients: structuredClone(sampleClients) };
  if (name === 'list_invoices') {
    if (args.customer_id !== 'all' && !sampleClients.some(client => client.customer_id === args.customer_id)) return undefined;
    return { customer_id: args.customer_id!,
      invoices: structuredClone(sampleInvoices.filter(value => args.customer_id === 'all' || value.customer_id === args.customer_id)) };
  }
  if (name === 'account_balance' && sampleClients.some(client => client.customer_id === args.customer_id)) {
    const invoices = sampleInvoices.filter(value => value.customer_id === args.customer_id);
    return { customer_id: args.customer_id!, amount_due: invoices.reduce((sum, value) => sum + value.amount_due, 0),
      currency: 'USD', open_invoices: invoices.filter(value => value.amount_due > 0).length };
  }
  if (!invoice) return undefined;
  if (name === 'invoice_details') return structuredClone(invoice);
  if (name === 'payment_history') return { invoice_id: invoice.invoice_id, payments: invoice.amount_paid === 0 ? [] : [
    { payment_id: invoice.invoice_id === '123' ? 'pay-001' : `pay-${invoice.invoice_id}`, amount: invoice.amount_paid,
      currency: invoice.currency, received_date: invoice.invoice_id === '123' ? '2026-11-20' : invoice.issued_date }] };
  if (name === 'pay_invoice') return { invoice_id: invoice.invoice_id, status: 'paid', amount_paid: invoice.amount_due, currency: invoice.currency, simulated: true };
  return undefined;
}
