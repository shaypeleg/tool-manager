import { MockLanguageModelV4 } from 'ai/test';

export function scriptedModel(id: string, version: string, providerName: string, args: Record<string, unknown>, text: string) {
  const usage = {
    inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: undefined, text: undefined, reasoning: undefined },
  };
  return new MockLanguageModelV4({ doGenerate: [
    { content: [{ type: 'tool-call', toolCallId: 'select-1', toolName: 'select_tool', input: JSON.stringify({ id, version }) }],
      finishReason: { unified: 'tool-calls', raw: undefined }, usage, warnings: [] },
    { content: [{ type: 'tool-call', toolCallId: 'provider-1', toolName: providerName, input: JSON.stringify(args) }],
      finishReason: { unified: 'tool-calls', raw: undefined }, usage, warnings: [] },
    { content: [{ type: 'text', text }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [] },
  ] });
}
