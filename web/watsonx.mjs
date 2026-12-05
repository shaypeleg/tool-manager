import { randomUUID } from 'node:crypto';
import { createWatsonxTransport } from '../examples/watsonx-orchestrate-provider.mjs';

export function createAgentClient(env, dependencies) {
  const hostedMcpId = env.TOOL_MANAGER_MCP_MODE === 'local' ? undefined : env.TOOL_MANAGER_WATSONX_MCP_AGENT_ID?.trim();
  const agentId = hostedMcpId || env.TOOL_MANAGER_WATSONX_AGENT_ID?.trim();
  if (!agentId) return undefined;
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(agentId)) {
    throw new Error('The selected WxO agent ID must be a UUID.');
  }
  const transport = createWatsonxTransport({
    instanceURL: env.TOOL_MANAGER_WATSONX_URL,
    apiKey: env.TOOL_MANAGER_WATSONX_API_KEY,
    path: `/v1/orchestrate/${agentId}/chat/completions`,
  }, dependencies);
  return async ({ messages, threadId = randomUUID(), signal, onEvent }) => {
    if (typeof threadId !== 'string' || !/^[A-Za-z\d_-]{1,128}$/.test(threadId)) throw new Error('invalid_wxo_thread');
    let answer = '';
    let nextThread = threadId;
    const consume = (event, name) => {
      const kind = event.object ?? name;
      if (event.error || /(?:failed|cancelled|expired|error)$/.test(kind)) throw new Error('wxo_run_failed');
      if (event.thread_id !== undefined) {
        if (typeof event.thread_id !== 'string' || !/^[A-Za-z\d_-]{1,128}$/.test(event.thread_id)) throw new Error('invalid_wxo_thread');
        nextThread = event.thread_id;
      }
      for (const choice of event.choices ?? []) {
        const delta = choice.delta;
        // Thinking/step content is never part of the answer or browser trace.
        if ((kind === 'thread.message.delta' || kind === 'chat.completion.chunk') && typeof delta?.content === 'string') answer += delta.content;
        // WxO's completed message is authoritative; earlier deltas can include
        // progress narration from before a tool call.
        if (kind === 'thread.message.completed' && typeof choice.message?.content === 'string') answer = choice.message.content;
        if (answer.length > 12_000) throw new Error('invalid_wxo_answer');
        if (delta?.step_details) onEvent?.(delta.step_details);
      }
    };
    const init = {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', Accept: onEvent ? 'text/event-stream, application/json' : 'application/json', 'X-IBM-THREAD-ID': threadId },
      // WxO retains the native agent's messages and tool results in this thread.
      // Replaying the transcript would submit previously processed turns again.
      body: JSON.stringify({ messages: messages.slice(-1), stream: Boolean(onEvent) }),
    };
    const response = onEvent ? await transport.stream(transport.endpoint, init, consume) : await transport.fetch(transport.endpoint, init);
    if (response) {
      const result = await response.json();
      answer = result?.choices?.[0]?.message?.content;
      nextThread = result.thread_id ?? threadId;
    }
    if (typeof answer !== 'string' || !answer.trim() || answer.length > 12_000) {
      throw new Error('invalid_wxo_answer');
    }
    if (typeof nextThread !== 'string' || !/^[A-Za-z\d_-]{1,128}$/.test(nextThread)) {
      throw new Error('invalid_wxo_thread');
    }
    const reply = { answer, threadId: nextThread };
    // A credential could be split across individually safe message deltas.
    transport.assertSafe(reply);
    return reply;
  };
}
