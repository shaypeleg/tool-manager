// Only connection metadata crosses into the browser: never tool arguments,
// result bodies, credentials, upstream IDs, or the agent's thinking content.
const discovery = new Set(['list_tools', 'search_tools', 'describe_tool', 'prepare_tool', 'connect_tool', 'run_tool']);

export function createFlowTrace(emit) {
  const calls = new Map();
  let sequence = 0;
  const publish = call => emit({ type: 'flow', ...call, at: Date.now() });
  return {
    step(details) {
      if (details.type === 'runtime_call') {
        if (!['mcp', 'tool'].includes(details.to) || !['running', 'completed', 'failed'].includes(details.status)
          || typeof details.label !== 'string' || !/^[A-Za-z][A-Za-z\d_.:/-]{0,159}$/.test(details.label)) return;
        let call = calls.get(details.id);
        if (!call) {
          if (calls.size >= 128) return;
          call = { id: String(++sequence), from: 'agent', to: details.to, label: details.label, status: details.status };
          calls.set(details.id, call);
        } else call.status = details.status;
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
            label: method, status: 'running' };
          calls.set(key, call);
          publish(call);
        }
      } else if (details.type === 'tool_response') {
        const call = calls.get(details.tool_call_id);
        if (!call || call.status !== 'running') return;
        let result;
        try { result = typeof details.content === 'string' ? JSON.parse(details.content) : details.content; } catch { /* Some tools return plain text. */ }
        call.status = details.isError || details.error || result?.isError || result?.ok === false ? 'failed' : 'completed';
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
