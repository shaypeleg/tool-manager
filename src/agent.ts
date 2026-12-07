import { dynamicTool, generateText, jsonSchema, tool } from 'ai';
import type { LanguageModel, ModelMessage, Telemetry, ToolSet } from 'ai';
import { z } from 'zod';
import { fail, safeCode, ToolError } from './domain.ts';
import type { Caller, JsonObject, SelectedTool } from './domain.ts';
import type { Runtime } from './runtime.ts';

export interface AgentRun {
  text: string;
  executions: Array<{ id: string; version: string; result: JsonObject }>;
  metrics: { turns: number; inputTokens: number | null; outputTokens: number | null; firstResultMs: number | null };
}
export async function runAgent(options: { runtime: Runtime; caller: Caller; taskId: string; model: LanguageModel; prompt: string; maxTurns?: number;
  history?: ModelMessage[]; signal?: AbortSignal; telemetry?: Telemetry }): Promise<AgentRun> {
  const start = performance.now();
  return options.runtime.task(options.caller, options.taskId, async task => {
    const candidates = await task.search(options.prompt);
    if (!candidates.length) fail('not_found');
    let selected: SelectedTool | undefined;
    const executions: AgentRun['executions'] = [];
    const messages: ModelMessage[] = [...structuredClone(options.history ?? []), { role: 'user', content: options.prompt }];
    const metrics: AgentRun['metrics'] = { turns: 0, inputTokens: 0, outputTokens: 0, firstResultMs: null };
    const instructions = `Choose the approved capability that answers the request. Select its exact id and version, then call the ready tool. Reuse unambiguous resource IDs from the conversation; ask for any missing required input. Never invent input values. Report only observed results. Use digits for amounts and day counts.
Use plain language in user-facing replies. Never expose internal capability IDs, tool or function names, endpoint paths, or version numbers in replies; use those identifiers only in tool calls. Describe capabilities by what they do, such as "check your account balance" or "view invoice details". Tables are welcome; use friendly capability labels such as "Account balance" and "Invoice details". When asked what you can do, summarize the permitted candidates in plain language without executing an action. Ask for an invoice or customer ID only after the user requests a task that needs it. Do not claim capabilities beyond the permitted candidates.
Candidates follow.\n${JSON.stringify(candidates)}`;
    try {
      for (let turn = 0; turn < (options.maxTurns ?? 6); turn++) {
        const tools: ToolSet = selected ? {
          [selected.definition.name]: dynamicTool({
            description: selected.definition.description,
            inputSchema: jsonSchema(selected.definition.inputSchema),
            execute: async args => {
              options.signal?.throwIfAborted();
              const result = await selected!.call(args);
              executions.push({ id: selected!.id, version: selected!.version, result });
              metrics.firstResultMs ??= performance.now() - start;
              return result;
            },
          }),
        } : {
          select_tool: tool({
            description: 'Select an exact capability from the permitted candidates. Setup runs before it becomes callable.',
            inputSchema: z.strictObject({ id: z.string(), version: z.string() }),
            execute: async ({ id, version }) => {
              options.signal?.throwIfAborted();
              if (!candidates.some(candidate => candidate.id === id && candidate.version === version)) fail('denied');
              selected = await task.select(id, version);
              return { ready: true, id, version };
            },
          }),
        };
        const result = await generateText({ model: options.model, instructions, messages, tools, maxRetries: 0,
          ...(options.telemetry ? { telemetry: { integrations: options.telemetry, recordInputs: false, recordOutputs: false } } : {}),
          ...(options.signal ? { abortSignal: options.signal } : {}) });
        const toolFailure = result.content.find(part => part.type === 'tool-error');
        if (toolFailure) throw new ToolError(safeCode(toolFailure.error, 'invalid_arguments'));
        metrics.turns++;
        metrics.inputTokens = result.usage.inputTokens === undefined || metrics.inputTokens === null ? null : metrics.inputTokens + result.usage.inputTokens;
        metrics.outputTokens = result.usage.outputTokens === undefined || metrics.outputTokens === null ? null : metrics.outputTokens + result.usage.outputTokens;
        messages.push(...result.response.messages);
        if (!result.toolCalls.length) return { text: result.text, executions, metrics };
      }
      fail('admission_changed');
    } catch (error) {
      const upstream = error as { code?: unknown; status?: unknown } | undefined;
      if (upstream?.code === 'watsonx_model_failed' || upstream?.code === 'watsonx_authentication_failed') {
        throw new ToolError('provider_unavailable', { source: 'model', ...(typeof upstream.status === 'number' ? { status: upstream.status } : {}) });
      }
      throw new ToolError(safeCode(error, 'provider_unavailable'));
    }
  });
}
