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

export default {
  specificationVersion: 'v4', provider: 'scripted-example', modelId: 'synthetic-billing', supportedUrls: {},
  async doGenerate(options) {
    const question = options.prompt.filter(message => message.role === 'user').at(-1)?.content
      .filter(part => part.type === 'text').map(part => part.text).join(' ') ?? '';
    const policy = /disput|challeng|deadline|how long/i.test(question);
    const results = options.prompt.filter(message => message.role === 'tool').flatMap(message => message.content)
      .filter(part => part.type === 'tool-result' && ['lookup_invoice', 'dispute_policy'].includes(part.toolName));
    const completed = results.at(-1)?.output;
    if (completed?.type === 'json') {
      const value = completed.value;
      const text = policy ? `Scripted example. Customers have ${value.dispute_days} days to dispute an invoice.`
        : `Scripted example. Invoice ${value.invoice_id} has ${value.currency} ${Number(value.amount_due).toFixed(2)} due.`;
      return response([{ type: 'text', text }], 'stop');
    }
    const tools = options.tools?.map(tool => tool.name) ?? [];
    if (tools.includes('select_tool')) return call('select_tool', policy
      ? { id: 'billing.dispute_policy', version: '1.0' } : { id: 'billing.lookup_invoice', version: '1.2' });
    if (policy && tools.includes('dispute_policy')) return call('dispute_policy', {});
    const invoice = question.match(/\b(?:invoice|bill)(?:\s+number)?\s+(\d+)\b/i)?.[1];
    if (invoice && tools.includes('lookup_invoice')) return call('lookup_invoice', { invoice_id: invoice });
    return response([{ type: 'text', text: 'Scripted example. Supply an invoice ID or ask about the dispute deadline.' }], 'stop');
  },
  async doStream() { throw new Error('scripted_streaming_not_supported'); },
};
