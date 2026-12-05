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

export const additionalBillingTools: Array<{ definition: Definition; path?: string }> = [
  { path: '/invoices/{invoice_id}/details', definition: {
    name: 'invoice_details', description: 'Read invoice details including status, issue date, due date, total charges and amount paid by invoice ID.',
    inputSchema: invoiceInput, outputSchema: invoiceSchema,
  } },
  { path: '/customers/{customer_id}/invoices', definition: {
    name: 'list_invoices', description: 'List invoices for a customer ID, including outstanding amounts, status and due dates.',
    inputSchema: customerInput, outputSchema: object({ customer_id: text, invoices: { type: 'array', items: invoiceSchema } }),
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
  if (name === 'pay_invoice' && args.invoice_id === '123') return {
    invoice_id: '123', status: 'paid', amount_paid: 125.5, currency: 'USD', simulated: true,
  };
  const invoice = { invoice_id: '123', customer_id: '456', amount_total: 200, amount_paid: 74.5,
    amount_due: 125.5, currency: 'USD', status: 'open', issued_date: '2026-11-15', due_date: '2026-12-15' };
  if (name === 'payment_terms') return { due_days: 30, accepted_methods: ['bank_transfer', 'card'] };
  if (name === 'invoice_details' && args.invoice_id === invoice.invoice_id) return invoice;
  if (name === 'payment_history' && args.invoice_id === invoice.invoice_id) return { invoice_id: invoice.invoice_id,
    payments: [{ payment_id: 'pay-001', amount: invoice.amount_paid, currency: invoice.currency, received_date: '2026-11-20' }] };
  if (name === 'list_invoices' && args.customer_id === invoice.customer_id) return { customer_id: invoice.customer_id, invoices: [invoice] };
  if (name === 'account_balance' && args.customer_id === invoice.customer_id) return { customer_id: invoice.customer_id,
    amount_due: invoice.amount_due, currency: invoice.currency, open_invoices: 1 };
  return undefined;
}
