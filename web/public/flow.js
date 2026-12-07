const routes = {
  'agent-mcp': ['M85 119 C140 119 120 55 180 55 H220 Q275 55 275 119', 'M275 119 Q275 55 220 55 H180 C120 55 140 119 85 119'],
  'mcp-tool': ['M325 119 Q325 55 380 55 H420 C480 55 460 119 515 119', 'M515 119 C460 119 480 55 420 55 H380 Q325 55 325 119'],
  'agent-tool': ['M85 119 C125 119 100 244 160 244 H440 C500 244 475 119 515 119', 'M515 119 C475 119 500 244 440 244 H160 C100 244 125 119 85 119'],
};
const names = { agent: 'Agent', mcp: 'MCP', tool: 'Tool endpoint' };
const states = { running: 'Calling', completed: 'Returned', failed: 'Failed', unconfirmed: 'No return event' };
const measured = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
export function formatFlowDuration(milliseconds) {
  const rounded = Math.round(milliseconds);
  return rounded < 1000 ? `${rounded} ms` : `${(rounded / 1000).toFixed(1)} s`;
}
export function summarizeFlow(events) {
  const latest = new Map();
  for (const event of events) if (event.type === 'flow' && typeof event.id === 'string' && Object.hasOwn(states, event.status)) latest.set(event.id, event);
  const calls = [...latest.values()];
  const timed = calls.filter(event => ['completed', 'failed'].includes(event.status) && measured(event.durationMs));
  return { count: calls.length, timed: timed.length, pending: calls.some(event => event.status === 'running'),
    totalMs: timed.reduce((total, event) => total + event.durationMs, 0) };
}
export function formatFlowTotal(events) {
  const total = summarizeFlow(events);
  const count = `${total.count} ${total.count === 1 ? 'call' : 'calls'}`;
  if (total.count && !total.timed) return `${count} · ${total.pending ? 'measuring latency' : 'latency unavailable'}`;
  return `${count} · ${formatFlowDuration(total.totalMs)} ${total.timed === total.count ? 'total' : 'measured'} latency`;
}

export async function readChatStream(response, onEvent) {
  if (!response.headers.get('content-type')?.startsWith('application/x-ndjson') || !response.body) throw new Error('The chat stream could not be read. Try again.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let result;
  let bytes = 0;
  const consume = line => {
    if (!line.trim()) return;
    const event = JSON.parse(line);
    if (event.type === 'error') throw new Error(event.error);
    if (event.type === 'complete') result = event;
    onEvent(event);
  };
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      bytes += item.value.byteLength;
      if (bytes > 1_048_576) throw new Error('The chat stream was too large. Try again.');
      pending += decoder.decode(item.value, { stream: true });
      let end;
      while ((end = pending.indexOf('\n')) !== -1) {
        consume(pending.slice(0, end));
        pending = pending.slice(end + 1);
      }
    }
    consume(pending + decoder.decode());
    if (!result) throw new Error('The connection ended before the agent replied. Try again.');
    return result;
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export function createFlowView() {
  const get = id => document.getElementById(id);
  const diagram = get('flow-diagram');
  const list = get('flow-events');
  const status = get('flow-state');
  const summary = get('flow-summary');
  const context = get('flow-context');
  const calls = new Map();
  const timers = new Map();
  const nodes = [...diagram.querySelectorAll('[data-node]')];
  const paths = [...diagram.querySelectorAll('[data-route]')];
  const labels = [...diagram.querySelectorAll('[data-route-label]')];
  const state = (value, label) => { status.dataset.state = value; status.textContent = label; };
  const updateCount = () => {
    const events = [...calls.values()].map(call => call.event);
    get('flow-count').textContent = formatFlowTotal(events);
    const total = summarizeFlow(events);
    get('flow-count').title = `Sum of measured discovery and tool call durations (${total.timed} of ${total.count} calls timed). Excludes LLM processing and time between calls. Concurrent call durations are added together.`;
  };
  const clear = () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear(); calls.clear(); list.replaceChildren();
    for (const path of paths) {
      delete path.dataset.status;
      path.classList.remove('is-moving');
      for (const wire of path.children) wire.setAttribute('d', routes[path.dataset.route][0]);
    }
    for (const label of labels) label.hidden = true;
    for (const node of nodes) {
      node.classList.remove('is-active', 'is-dimmed');
      node.querySelector('.flow-node-status').textContent = { agent: 'Ready', mcp: 'Discovery', tool: 'Execution' }[node.dataset.node];
    }
    state('idle', 'Ready');
    summary.textContent = 'Send a message to watch discovery and tool calls.';
    context.textContent = 'Active connections show the call and its direction. Components outside the current flow are dimmed.';
    diagram.setAttribute('aria-label', 'Agent, MCP discovery, and tool endpoint. Waiting for a message.');
    get('flow-waiting').hidden = false;
    get('flow-waiting').textContent = 'No calls yet. Activity from your next message will appear here.';
    updateCount();
  };
  const highlightNodes = event => {
    const involved = new Set([event.from, event.to]);
    for (const call of calls.values()) if (call.event.status === 'running') { involved.add(call.event.from); involved.add(call.event.to); }
    for (const node of nodes) {
      const active = involved.has(node.dataset.node);
      node.classList.toggle('is-active', active);
      node.classList.toggle('is-dimmed', !active);
      node.querySelector('.flow-node-status').textContent = active ? (event.status === 'running' ? 'Active' : 'Last call') : 'Not in this flow';
    }
  };
  const receive = event => {
    if (event.type === 'status') {
      state(event.state, event.state === 'running' ? (event.source === 'preview' ? 'Simulation' : 'Live') : 'Complete');
      summary.textContent = event.label;
      if (event.source === 'preview') context.textContent = 'Simulated discovery and execution. The local preview generates sample answers without calling external services.';
      else context.textContent = 'Live agent activity. Only reported tool calls and returns appear here.';
      if (event.state === 'completed' && !calls.size) {
        get('flow-waiting').textContent = 'No tool events were reported for this reply.';
        for (const node of nodes) node.classList.toggle('is-dimmed', node.dataset.node !== 'agent');
      }
      return;
    }
    if (event.type !== 'flow' || !names[event.from] || !names[event.to] || !states[event.status]) return;
    const route = `${event.from}-${event.to}`;
    if (!routes[route]) return;
    let call = calls.get(event.id);
    if (!call) {
      const row = document.createElement('li'); row.className = 'flow-event';
      const name = document.createElement('span'); name.className = 'flow-event-name'; name.textContent = event.label;
      const connection = document.createElement('span'); connection.className = 'flow-event-route'; connection.textContent = `${names[event.from]} → ${names[event.to]}`;
      const reason = document.createElement('span'); reason.className = 'flow-event-reason';
      const progress = document.createElement('span'); progress.className = 'flow-event-state';
      row.append(name, connection, progress, reason); list.prepend(row);
      call = { row, progress, reason, startedAt: event.status === 'running' ? event.at : undefined }; calls.set(event.id, call);
      if (list.childElementCount > 40) list.lastElementChild.remove();
    }
    let durationMs = event.durationMs;
    if (!measured(durationMs) && event.status === 'completed' && measured(call.startedAt) && measured(event.at)) durationMs = Math.max(0, event.at - call.startedAt);
    call.event = { ...event, durationMs };
    if (typeof event.reason === 'string' && event.reason.trim()) call.reason.textContent = event.reason;
    else if (!call.reason.textContent) call.reason.textContent = 'Reason not reported by the runtime.';
    call.row.dataset.status = event.status;
    call.progress.textContent = states[event.status] + (['completed', 'failed'].includes(event.status) && measured(durationMs) ? ` · ${formatFlowDuration(durationMs)}` : '');
    updateCount();
    get('flow-waiting').hidden = true;
    const path = paths.find(path => path.dataset.route === route);
    const label = labels.find(label => label.dataset.routeLabel === route);
    const active = [...calls.values()].findLast(call => `${call.event.from}-${call.event.to}` === route && call.event.status === 'running');
    for (const other of paths) {
      if (other === path || [...calls.values()].some(call => `${call.event.from}-${call.event.to}` === other.dataset.route && call.event.status === 'running')) continue;
      delete other.dataset.status;
      other.classList.remove('is-moving');
      labels.find(label => label.dataset.routeLabel === other.dataset.route).hidden = true;
      clearTimeout(timers.get(other.dataset.route));
    }
    const shown = active?.event ?? event;
    const returning = shown.status === 'completed';
    for (const wire of path.children) wire.setAttribute('d', routes[route][returning ? 1 : 0]);
    path.dataset.status = shown.status;
    label.dataset.status = shown.status;
    const action = document.createElement('span'); action.textContent = states[shown.status];
    label.replaceChildren(document.createTextNode(shown.label), action); label.hidden = false;
    clearTimeout(timers.get(route));
    path.classList.toggle('is-moving', shown.status === 'running' || returning);
    if (returning) timers.set(route, setTimeout(() => path.classList.remove('is-moving'), 1200));
    highlightNodes(event);
    const description = `${names[returning ? event.to : event.from]} → ${names[returning ? event.from : event.to]}: ${event.label} · ${states[event.status]}`;
    summary.textContent = description;
    diagram.setAttribute('aria-label', description);
  };
  const fail = () => {
    state('failed', 'Interrupted');
    for (const call of calls.values()) if (call.event.status === 'running') receive({ ...call.event, status: 'failed', at: Date.now() });
    for (const path of paths) path.classList.remove('is-moving');
    summary.textContent = 'The request could not finish. Try sending the message again.';
  };
  let visible = true;
  const syncMotion = () => diagram.classList.toggle('flow-paused', document.hidden || !visible);
  new IntersectionObserver(entries => { visible = entries[0].isIntersecting; syncMotion(); }).observe(diagram);
  document.addEventListener('visibilitychange', syncMotion);
  clear();
  return { clear, receive, fail, begin() {
    clear(); state('running', 'Connecting'); summary.textContent = 'Sending your message to the agent…';
    nodes[0].classList.add('is-active');
  } };
}
