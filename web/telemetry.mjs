import { randomBytes } from 'node:crypto';
import { createWatsonxTransport } from '../examples/watsonx-orchestrate-provider.mjs';

const id = bytes => randomBytes(bytes).toString('hex');
const attributes = values => Object.entries(values).filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => ({ key,
  value: Number.isSafeInteger(value) ? { intValue: String(value) } : { stringValue: String(value).slice(0, 4000) } }));

// OTLP/HTTP JSON, using the same bounded, credential-safe WxO transport as inference.
export function createTelemetry(env, dependencies = {}) {
  if (env.TOOL_MANAGER_WATSONX_TRACING !== '1') return undefined;
  const agentId = env.TOOL_MANAGER_WATSONX_TRACE_AGENT_ID;
  const tenantId = env.TOOL_MANAGER_WATSONX_TENANT_ID;
  if (!agentId || !tenantId) throw new Error('Configure a registered tracing agent and WxO tenant ID.');
  const transport = createWatsonxTransport({ instanceURL: env.TOOL_MANAGER_WATSONX_URL,
    apiKey: env.TOOL_MANAGER_WATSONX_API_KEY, path: '/v1/orchestrate/inject/traces' }, dependencies);
  const now = dependencies.now ?? (() => BigInt(Date.now()) * 1_000_000n);
  const report = dependencies.report ?? (value => console.log(JSON.stringify(value)));
  const resource = attributes({ 'service.name': 'tool-manager-client', 'agent.id': agentId, 'tenant.id': tenantId,
    'environment.name': 'live', 'deployment.environment': 'live', 'cloud.platform': env.CE_APP ? 'ibm_cloud_code_engine' : undefined });
  return {
    start({ taskId, conversationId, prompt }) {
      const traceId = id(16);
      const spans = [];
      const pending = new Map();
      const capture = env.TOOL_MANAGER_TRACE_CAPTURE_CONTENT === '1';
      function span(name, kind, values, parentSpanId) {
        const value = { traceId, spanId: id(8), ...(parentSpanId ? { parentSpanId } : {}), name, kind,
          startTimeUnixNano: String(now()), attributes: attributes(values), status: { code: 1 } };
        spans.push(value);
        return value;
      }
      const root = span('invoke_agent tool_manager_client', 2, { 'agent.id': agentId, 'message.id': taskId,
        'thread.id': conversationId, 'conversation.id': conversationId, 'langfuse.session.id': conversationId,
        'langfuse.user.id': `usr_${conversationId}`, 'langfuse.observation.type': 'agent',
        'environment.name': 'live', input: capture ? prompt : '[Content not recorded]' });
      function end(value, failed = false, values = {}) {
        if (!value || value.endTimeUnixNano) return;
        value.endTimeUnixNano = String(now());
        value.status = { code: failed ? 2 : 1 };
        value.attributes.push(...attributes(values));
      }
      return {
        activity(event) {
          const key = `runtime:${event.id}`;
          if (event.status === 'running') pending.set(key, span(`tool_call ${event.label}`, 3,
            { 'tool.name': event.label, 'tool.protocol': event.to === 'mcp' ? 'mcp' : 'utcp' }, root.spanId));
          else { end(pending.get(key), event.status === 'failed'); pending.delete(key); }
        },
        model: {
          onLanguageModelCallStart(event) {
            pending.set(`model:${event.callId}`, span('gen_ai.chat', 3, { 'gen_ai.operation.name': 'chat',
              'gen_ai.system': event.provider, 'gen_ai.request.model': event.modelId, 'langfuse.observation.type': 'generation' }, root.spanId));
          },
          onLanguageModelCallEnd(event) {
            const key = `model:${event.callId}`;
            end(pending.get(key), false, { 'gen_ai.response.model': event.modelId,
              'gen_ai.usage.input_tokens': event.usage?.inputTokens, 'gen_ai.usage.output_tokens': event.usage?.outputTokens });
            pending.delete(key);
          },
        },
        async finish(reply, failed = false) {
          for (const value of pending.values()) end(value, true);
          pending.clear();
          end(root, failed, { output: capture && reply ? reply.text : '[Content not recorded]' });
          const body = { resourceSpans: [{ resource: { attributes: resource }, scopeSpans: [{ scope: { name: 'tool-server-manager' }, spans }] }] };
          try {
            transport.assertSafe(body);
            await transport.fetch(transport.endpoint, { method: 'POST', signal: AbortSignal.timeout(5000), headers: {
              'content-type': 'application/json', 'x-ibm-tenant-id': tenantId, 'x-ibm-agent-id': agentId, 'x-langfuse-ingestion-version': '4',
            }, body: JSON.stringify(body) });
            report({ event: 'trace_exported', traceId, taskId });
          } catch { report({ event: 'trace_export_failed', taskId }); }
        },
      };
    },
  };
}
