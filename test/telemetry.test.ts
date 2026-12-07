import assert from 'node:assert/strict';
import { test } from 'node:test';

const { createTelemetry } = await import(new URL('../web/telemetry.mjs', import.meta.url).href);
const env = { TOOL_MANAGER_WATSONX_TRACING: '1', TOOL_MANAGER_WATSONX_API_KEY: 'private-wxo-key',
  TOOL_MANAGER_WATSONX_URL: 'https://wxo.example.test/instance', TOOL_MANAGER_WATSONX_TRACE_AGENT_ID: 'registered-agent',
  TOOL_MANAGER_WATSONX_TENANT_ID: 'tenant_instance' };

test('OTLP traces correlate model and tool timings without prompts, results, or secrets by default', async () => {
  let body: any;
  const reports: any[] = [];
  const request: typeof fetch = async (input, init) => {
    if (String(input).includes('account-iam')) return Response.json({ token: 'private-issued-token', expires_in: 7200 });
    assert.equal(String(input), `${env.TOOL_MANAGER_WATSONX_URL}/v1/orchestrate/inject/traces`);
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer private-issued-token');
    assert.equal(new Headers(init?.headers).get('x-ibm-agent-id'), 'registered-agent');
    body = JSON.parse(String(init?.body));
    return Response.json({});
  };
  const telemetry = createTelemetry(env, { fetch: request, report: (event: any) => reports.push(event) });
  const trace = telemetry.start({ taskId: 'task', conversationId: 'conversation', prompt: 'private prompt' });
  trace.activity({ id: '1', label: 'search_tools', to: 'mcp', status: 'running' });
  trace.activity({ id: '1', label: 'search_tools', to: 'mcp', status: 'completed' });
  trace.model.onLanguageModelCallStart({ callId: 'call', provider: 'wxo', modelId: 'same-model' });
  trace.model.onLanguageModelCallEnd({ callId: 'call', modelId: 'same-model', usage: { inputTokens: 12, outputTokens: 5 } });
  await trace.finish({ text: 'private result' });
  const spans = body.resourceSpans[0].scopeSpans[0].spans;
  assert.ok(body.resourceSpans[0].resource.attributes.some((entry: any) => entry.key === 'deployment.environment' && entry.value.stringValue === 'live'));
  assert.ok(spans[0].attributes.some((entry: any) => entry.key === 'langfuse.user.id' && entry.value.stringValue.startsWith('usr_')));
  assert.deepEqual(spans.map((span: any) => span.name), ['invoke_agent tool_manager_client', 'tool_call search_tools', 'gen_ai.chat']);
  for (const span of spans) {
    assert.match(span.traceId, /^[a-f0-9]{32}$/);
    assert.equal(span.traceId, spans[0].traceId);
    assert.ok(BigInt(span.endTimeUnixNano) >= BigInt(span.startTimeUnixNano));
  }
  assert.equal(spans[1].parentSpanId, spans[0].spanId);
  assert.ok(spans[2].attributes.some((entry: any) => entry.key === 'langfuse.observation.type' && entry.value.stringValue === 'generation'));
  assert.ok(spans[2].attributes.some((entry: any) => entry.key === 'gen_ai.usage.input_tokens' && entry.value.intValue === '12'));
  const serialized = JSON.stringify(body);
  assert.doesNotMatch(serialized, /private prompt|private result|private-wxo-key|private-issued-token/);
  assert.equal(reports[0].event, 'trace_exported');
});

test('tracing is opt-in and failed exports cannot replace an agent result or expose an error body', async () => {
  assert.equal(createTelemetry({}), undefined);
  const reports: any[] = [];
  const telemetry = createTelemetry(env, { fetch: async () => { throw new Error('sensitive upstream body'); }, report: (event: any) => reports.push(event) });
  const trace = telemetry.start({ taskId: 'failed', conversationId: 'conversation' });
  trace.model.onLanguageModelCallStart({ callId: 'pending', provider: 'wxo', modelId: 'same-model' });
  await trace.finish(undefined, true);
  assert.deepEqual(reports, [{ event: 'trace_export_failed', taskId: 'failed' }]);
});
