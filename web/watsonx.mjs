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
  return async ({ messages, threadId = randomUUID(), signal }) => {
    if (typeof threadId !== 'string' || !/^[A-Za-z\d_-]{1,128}$/.test(threadId)) throw new Error('invalid_wxo_thread');
    const response = await transport.fetch(transport.endpoint, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-IBM-THREAD-ID': threadId },
      // WxO retains the native agent's messages and tool results in this thread.
      // Replaying the transcript would submit previously processed turns again.
      body: JSON.stringify({ messages: messages.slice(-1), stream: false }),
    });
    const result = await response.json();
    const answer = result?.choices?.[0]?.message?.content;
    if (typeof answer !== 'string' || !answer.trim() || answer.length > 12_000) {
      throw new Error('invalid_wxo_answer');
    }
    const nextThread = result.thread_id ?? threadId;
    if (typeof nextThread !== 'string' || !/^[A-Za-z\d_-]{1,128}$/.test(nextThread)) {
      throw new Error('invalid_wxo_thread');
    }
    return { answer, threadId: nextThread };
  };
}
