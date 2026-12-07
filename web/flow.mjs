// Only connection metadata crosses into the browser: never tool arguments,
// result bodies, credentials, upstream IDs, or the agent's thinking content.
const discovery = new Set(['list_tools', 'search_tools', 'describe_tool', 'prepare_tool', 'connect_tool', 'run_tool']);
const reasons = {
  catalog_initial: 'Agent needs the endpoint list; no catalog is cached yet.',
  catalog_expired: 'Agent needs a refreshed endpoint list because the cached catalog expired.',
  catalog_invalidated: 'MCP reported a change or reconnected; agent needs a refreshed endpoint list.',
  tool_initial: 'Agent selected a tool whose approved connection details are not cached yet.',
  approval_expired: 'Cached tool approval expired; revalidate it before execution.',
  approval_invalidated: 'Discovery changed or reconnected; refresh the selected tool\u2019s approved connection details.',
  provider_initial: 'Verify the endpoint\u2019s advertised tool definition before first use.',
  provider_expired: 'Cached endpoint metadata expired; verify the tool definition again.',
  provider_invalidated: 'Endpoint metadata, credentials or connection changed; verify the tool definition again.',
  execute_cached: 'Agent has this tool in cache; calling the endpoint directly after local security checks.',
  execute_prepared: 'Agent prepared this tool; calling the endpoint after local security checks.',
  execute_revalidated: 'Agent refreshed this tool\u2019s approval or metadata; calling the endpoint after local security checks.',
};
function reportedReason(label) {
  if (label === 'search_tools') return 'Agent requested the available endpoint list.';
  if (label === 'describe_tool') return 'Agent requested the selected tool\u2019s description and argument schema.';
  if (label === 'prepare_tool' || label === 'connect_tool') return 'Agent requested approved connection details for the selected tool.';
  if (label === 'list_tools') return 'Agent requested the available tool definitions.';
  if (label === 'read_manual') return 'Agent requested the endpoint\u2019s tool definition.';
  if (label === 'run_tool') return 'Hosted agent requested MCP tool execution.';
  return 'Agent requested execution of this tool.';
}
const measured = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function createFlowTrace(emit, now = () => performance.now()) {
  const calls = new Map();
  let sequence = 0;
  const publish = call => {
    const { startedAt, ...metadata } = call;
    emit({ type: 'flow', ...metadata, at: Date.now() });
  };
  return {
    step(details) {
      if (details.type === 'runtime_call') {
        if (!['mcp', 'tool'].includes(details.to) || !['running', 'completed', 'failed'].includes(details.status)
          || typeof details.label !== 'string' || !/^[A-Za-z][A-Za-z\d_.:/-]{0,159}$/.test(details.label)) return;
        let call = calls.get(details.id);
        if (!call) {
          if (calls.size >= 128) return;
          call = { id: String(++sequence), from: 'agent', to: details.to, label: details.label, status: details.status,
            reason: typeof details.reason === 'string' && Object.hasOwn(reasons, details.reason) ? reasons[details.reason] : reportedReason(details.label),
            startedAt: details.status === 'running' ? now() : undefined };
          calls.set(details.id, call);
        } else call.status = details.status;
        if (call.status !== 'running') {
          if (measured(details.durationMs)) call.durationMs = Math.round(details.durationMs);
          else if (measured(call.startedAt)) call.durationMs = Math.max(0, Math.round(now() - call.startedAt));
        }
        publish(call);
        return;
      }
      if (details.type === 'tool_calls') {
        for (const tool of details.tool_calls ?? []) {
          const name = tool.name ?? tool.function?.name;
          if (typeof name !== 'string' || !/^[A-Za-z][A-Za-z\d_.:/-]{0,159}$/.test(name)) continue;
          const key = tool.id;
          if (typeof key !== 'string' || calls.has(key) || calls.size >= 128) continue;
          const method = name.split(/__|[.:/]/).at(-1);
          const call = { id: String(++sequence), from: 'agent', to: discovery.has(method) ? 'mcp' : 'tool',
            label: method, status: 'running', startedAt: now(),
            reason: details.source === 'preview' ? 'Local preview simulates this activity; no external request was sent.' : reportedReason(method) };
          calls.set(key, call);
          publish(call);
        }
      } else if (details.type === 'tool_response') {
        const call = calls.get(details.tool_call_id);
        if (!call || call.status !== 'running') return;
        let result;
        try { result = typeof details.content === 'string' ? JSON.parse(details.content) : details.content; } catch { /* Some tools return plain text. */ }
        call.status = details.isError || details.error || result?.isError || result?.ok === false ? 'failed' : 'completed';
        call.durationMs = Math.max(0, Math.round(now() - call.startedAt));
        publish(call);
      }
    },
    finish(failed = false) {
      for (const call of calls.values()) {
        if (call.status !== 'running') continue;
        call.status = failed ? 'failed' : 'unconfirmed';
        publish(call);
      }
      return calls.size;
    },
  };
}
