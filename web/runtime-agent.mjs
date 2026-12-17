import { randomUUID } from 'node:crypto';
import { createWatsonxOrchestrateModel } from '../examples/watsonx-orchestrate-provider.mjs';
import { createTelemetry } from './telemetry.mjs';
import { wxoDiscoveryOptions } from './wxo-discovery.mjs';

async function source(name) {
  try { return await import(`../${name}.ts`); }
  catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    return import(`../dist/${name}.js`);
  }
}

// WxO supplies model inference. This client owns discovery, authorization, and
// direct UTCP execution; hosted-agent run_tool is never part of this path.
export async function createRuntimeAgentClient(env, dependencies = {}) {
  if (!env.TOOL_MANAGER_WATSONX_MODEL?.trim() && !dependencies.model) {
    if (env.TOOL_MANAGER_WATSONX_AGENT_ID || env.TOOL_MANAGER_WATSONX_MCP_AGENT_ID) throw new Error('Set TOOL_MANAGER_WATSONX_MODEL for direct UTCP execution.');
    return undefined;
  }
  const [{ runAgent }, { readDeveloperConfig }, { createDeveloperHost }] = await Promise.all([
    source('src/agent'), source('src/developer/config'), source('src/developer/host'),
  ]);
  const config = dependencies.config ?? await readDeveloperConfig(env.TOOL_MANAGER_DEVELOPER_CONFIG);
  const model = dependencies.model ?? createWatsonxOrchestrateModel({ instanceURL: env.TOOL_MANAGER_WATSONX_URL,
    apiKey: env.TOOL_MANAGER_WATSONX_API_KEY, modelId: env.TOOL_MANAGER_WATSONX_MODEL }, dependencies);
  const observers = new Map();
  const traces = new Map();
  const telemetry = dependencies.telemetry ?? createTelemetry(env, dependencies);
  if (env.TOOL_MANAGER_DISCOVERY_MODE && !['local', 'wxo'].includes(env.TOOL_MANAGER_DISCOVERY_MODE)) throw new Error('Invalid discovery mode.');
  const remoteDiscovery = env.TOOL_MANAGER_DISCOVERY_MODE === 'wxo'
    ? await wxoDiscoveryOptions(env, config, dependencies) : undefined;
  const { runtime, caller } = createDeveloperHost(config, env.TOOL_MANAGER_WEB_CALLER || 'alice', env, {
    utcpOnly: true,
    ...(remoteDiscovery ? { discovery: remoteDiscovery, fakeOnly: true } : {}),
    onActivity(event) {
      traces.get(event.taskId)?.activity(event);
      observers.get(event.taskId)?.({ type: 'runtime_call', id: event.id, label: event.label, to: event.to, status: event.status,
        reason: event.reason, durationMs: event.durationMs });
    },
  });
  const client = async ({ messages, conversationId, signal, onEvent }) => {
    const taskId = randomUUID();
    const trace = telemetry?.start({ taskId, conversationId, prompt: messages.at(-1).content });
    if (trace) traces.set(taskId, trace);
    if (onEvent) observers.set(taskId, onEvent);
    let reply;
    let failed = true;
    try {
      signal?.throwIfAborted();
      reply = await runAgent({ runtime, caller, taskId, model, prompt: messages.at(-1).content,
        history: messages.slice(0, -1), ...(trace ? { telemetry: trace.model } : {}), ...(signal ? { signal } : {}) });
      failed = false;
      return { answer: reply.text, usage: reply.metrics };
    } finally {
      observers.delete(taskId); traces.delete(taskId);
      await trace?.finish(reply, failed);
    }
  };
  client.close = () => runtime.close();
  return client;
}
