const $ = id => document.getElementById(id);
let registry;
let view = 'registered';
let busy = false;
let removing;
let manualTools = [];

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function title(name) { return name.replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase()); }
function path(url) { try { return decodeURI(new URL(url).pathname); } catch { return url; } }
function button(label, className, action) {
  const node = element('button', className, label);
  node.type = 'button';
  node.disabled = busy;
  node.addEventListener('click', action);
  return node;
}
function argumentsList(schema) {
  const properties = Object.entries(schema.properties ?? {});
  if (!properties.length) return element('p', 'no-arguments', 'No arguments required.');
  const list = element('ul', 'argument-list');
  for (const [name, definition] of properties) {
    const row = element('li');
    row.append(element('code', '', name), element('span', '', definition.type),
      element('span', '', schema.required?.includes(name) ? 'Required' : 'Optional'));
    list.append(row);
  }
  return list;
}
function showError(error) {
  $('error-message').textContent = error.message;
  $('error-banner').hidden = false;
}
function manualDownload(tool) {
  const control = button('Download manual', 'secondary manual-download', async () => {
    control.disabled = true;
    control.textContent = 'Downloading…';
    try {
      const response = await fetch(`/api/tools/manual/download?${new URLSearchParams({ id: tool.id, version: tool.version })}`);
      if (!response.ok) {
        const details = await response.json();
        throw new Error(details.error || 'Could not download the manual. Try again.');
      }
      const url = URL.createObjectURL(await response.blob());
      const link = element('a');
      link.href = url;
      link.download = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] || `${tool.id}.utcp.json`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      $('error-banner').hidden = true;
      $('feedback').textContent = `Manual download started for ${tool.id}.`;
    } catch (error) { showError(error); }
    finally { control.disabled = busy; control.textContent = 'Download manual'; }
  });
  control.setAttribute('aria-label', `Download manual for ${tool.id}`);
  control.title = 'Download the saved tool definition as UTCP JSON. Credential values are excluded.';
  return control;
}
function focusTool(id) {
  const control = [...document.querySelectorAll('[data-focus-tool]')].find(node => node.dataset.focusTool === id);
  (control ?? $(view === 'registered' ? 'registered-tab' : 'library-tab')).focus();
}
async function load() {
  if (busy) return;
  busy = true;
  $('refresh').disabled = true;
  try {
    const response = await fetch('/api/tools');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load tools. Refresh to try again.');
    registry = data;
    for (const option of $('source').options) option.disabled = registry.scope === 'public-demo' && option.value !== 'fixture';
    $('error-banner').hidden = true;
    $('scope-note').textContent = registry.scope === 'public-demo'
      ? 'Public demo: sample endpoints only. Changes and chats reset when the server restarts.'
      : registry.scope === 'remote'
      ? 'Saved locally. To update the hosted WxO agent, refresh its MCP bundle. Fake endpoints keep running.'
      : 'Saved changes apply to local discovery immediately. Fake endpoints keep running.';
    $('registration-note').textContent = registry.scope === 'remote'
      ? 'Saved locally. Refresh the hosted WxO bundle to expose this tool.'
      : 'Registering enables local discovery immediately.';
    populateEndpoints();
    populateCallers();
    updateSource();
  } catch (error) { showError(error); }
  finally {
    busy = false;
    $('refresh').disabled = false;
    $('open-add').disabled = !registry;
    $('tools-panel').setAttribute('aria-busy', 'false');
    if (registry) render();
    else {
      const empty = element('div', 'empty-list');
      empty.append(element('h2', '', 'Tool registry unavailable'), element('p', '', 'Use Refresh list above to try again.'));
      $('tools-panel').replaceChildren(empty);
      $('list-description').textContent = 'Tools could not be loaded.';
      $('result-count').textContent = 'Unavailable';
    }
  }
}
async function mutate(change, message) {
  if (busy) return false;
  busy = true;
  $('feedback').textContent = 'Saving change…';
  $('error-banner').hidden = true;
  $('register').disabled = true;
  $('open-add').disabled = true;
  registrationBusy(true);
  render();
  let saved = false;
  try {
    const response = await fetch('/api/tools', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...change, revision: registry.revision }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not save the change. Try again.');
    registry = { ...data, scope: registry.scope };
    removing = undefined;
    $('feedback').textContent = message;
    saved = true;
  } catch (error) { $('feedback').textContent = ''; showError(error); }
  finally {
    busy = false;
    $('register').disabled = false;
    $('open-add').disabled = false;
    registrationBusy(false);
    render();
    focusTool(change.id);
  }
  return saved;
}
function setView(next) {
  view = next;
  removing = undefined;
  for (const tab of document.querySelectorAll('[data-view]')) {
    tab.setAttribute('aria-selected', String(tab.dataset.view === view));
    tab.tabIndex = tab.dataset.view === view ? 0 : -1;
  }
  $('tools-panel').setAttribute('aria-labelledby', view === 'registered' ? 'registered-tab' : 'library-tab');
  $('filter-label').hidden = view === 'library';
  if (registry) render();
}
function openAdd(endpointName = '') {
  $('add-form').reset();
  clearManual();
  $('source').value = endpointName || registry.scope === 'public-demo' ? 'fixture' : 'manual';
  $('registration').hidden = false;
  $('endpoint').value = endpointName;
  updateSource();
  updatePreview();
  (endpointName ? $('tool-id') : registry.scope === 'public-demo' ? $('endpoint') : $('manual-url')).focus();
  $('registration').scrollIntoView({ behavior: 'instant', block: 'nearest' });
}
function populateEndpoints() {
  const selected = $('endpoint').value;
  $('endpoint').replaceChildren(new Option('Choose an endpoint', ''),
    ...registry.endpoints.filter(endpoint => endpoint.source === 'fixture').map(endpoint => new Option(`${title(endpoint.name)} · ${path(endpoint.url)}`, endpoint.name)));
  $('endpoint').value = selected;
}
function updatePreview() {
  const fixture = $('source').value === 'fixture';
  const endpoint = fixture ? registry?.endpoints.find(endpoint => endpoint.source === 'fixture' && endpoint.name === $('endpoint').value)
    : $('source').value === 'manual' ? manualTools.find(tool => tool.name === $('manual-tool').value) : undefined;
  $('endpoint-preview').hidden = !endpoint;
  registrationBusy(busy);
  if (!endpoint) return;
  $('tool-id').value = fixture ? `billing.${endpoint.name}` : endpoint.name;
  $('preview-method').textContent = endpoint.method;
  $('preview-url').textContent = endpoint.url;
  $('preview-description').textContent = endpoint.description;
  $('preview-arguments').replaceChildren(argumentsList(endpoint.inputSchema));
  const auth = endpoint.authentication;
  $('preview-auth').textContent = !auth || auth.type === 'none' ? 'Authentication: none.'
    : `Authentication: ${auth.type === 'bearer' ? 'bearer token' : auth.header} from environment variable ${auth.env}.`;
}
function populateCallers() {
  $('caller-options').replaceChildren(...registry.callers.map((caller, index) => {
    const label = element('label');
    const input = element('input'); input.type = 'checkbox'; input.name = 'caller'; input.value = caller; input.defaultChecked = index === 0;
    label.append(input, document.createTextNode(caller));
    return label;
  }));
}
function authInput() {
  const type = $('auth-type').value;
  if (type === 'none') return { type };
  return { type, env: $('auth-env').value.trim(), ...(type === 'api_key' ? { header: $('auth-header').value.trim() } : {}) };
}
function registrationBusy(value) {
  const source = $('source').value;
  $('source').disabled = value;
  $('tool-id').disabled = value;
  $('http-fields').disabled = value || source !== 'http';
  $('authentication-fields').disabled = value || source === 'fixture';
  $('visibility-fields').disabled = value || source === 'fixture';
  $('manual-url').disabled = value || source !== 'manual';
  $('manual-tool').disabled = value || source !== 'manual';
  $('endpoint').disabled = value || source !== 'fixture';
  $('load-manual').disabled = value;
  $('register').disabled = value || source === 'manual' && !manualTools.some(tool => tool.name === $('manual-tool').value);
}
function updateAuthentication() {
  const type = $('auth-type').value;
  $('auth-env-label').hidden = type === 'none';
  $('auth-env').required = type !== 'none';
  $('auth-header-label').hidden = type !== 'api_key';
  $('auth-header').required = type === 'api_key';
  $('auth-env').disabled = type === 'none';
  $('auth-header').disabled = type !== 'api_key';
}
function updateSource() {
  const source = $('source').value;
  $('manual-fields').hidden = source !== 'manual';
  $('http-fields').hidden = source !== 'http';
  $('fixture-fields').hidden = source !== 'fixture';
  $('authentication-fields').hidden = source === 'fixture';
  $('visibility-fields').hidden = source === 'fixture';
  $('manual-url').required = source === 'manual';
  $('endpoint').required = source === 'fixture';
  for (const id of ['http-name', 'http-description', 'http-url', 'input-schema', 'output-schema']) $(id).required = true;
  registrationBusy(busy);
  updateAuthentication();
  updateMethod();
  updatePreview();
}
function updateMethod() {
  const post = $('http-method').value === 'POST';
  $('body-field-label').hidden = !post;
  $('body-field').disabled = !post;
  $('mapping-help').textContent = post
    ? 'POST sends JSON once. Failed calls are not automatically retried.'
    : 'GET sends arguments in URL placeholders and query parameters.';
}
function clearManual() {
  manualTools = [];
  $('manual-tool').replaceChildren(new Option('Choose a tool', ''));
  $('manual-tool-label').hidden = true;
  $('manual-unsupported').hidden = true;
  $('manual-status').textContent = '';
  $('endpoint-preview').hidden = true;
  registrationBusy(busy);
}
async function importManual() {
  if (busy || !$('manual-url').reportValidity()) return;
  if (authInput().type !== 'none' && !$('auth-env').reportValidity()) return;
  clearManual();
  busy = true;
  registrationBusy(true);
  $('manual-status').textContent = 'Loading manual…';
  $('error-banner').hidden = true;
  try {
    const response = await fetch('/api/tools/manual', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: $('manual-url').value.trim(), authentication: authInput() }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load the manual.');
    manualTools = data.tools;
    $('manual-tool').replaceChildren(new Option('Choose a tool', ''), ...manualTools.map(tool => new Option(`${tool.name} · ${tool.method}`, tool.name)));
    $('manual-tool-label').hidden = !manualTools.length;
    $('manual-status').textContent = `${manualTools.length} supported tool${manualTools.length === 1 ? '' : 's'} found. Select one to review and register.`;
    $('manual-unsupported').replaceChildren(...data.unsupported.map(tool => element('li', '', `${tool.name}: ${tool.reason}`)));
    $('manual-unsupported').hidden = !data.unsupported.length;
    if (manualTools.length) $('manual-tool').value = manualTools[0].name;
    updatePreview();
  } catch (error) { $('manual-status').textContent = 'Manual could not be loaded.'; showError(error); }
  finally {
    busy = false;
    registrationBusy(false);
    (manualTools.length ? $('manual-tool') : $('manual-url')).focus();
  }
}
function toolCell(tool, library = false) {
  const cell = element('td');
  cell.append(element('span', 'tool-name', title(tool.name)), element('p', 'tool-description', tool.description));
  cell.firstChild.append(element('span', 'source-label', tool.source === 'fixture' ? 'Fixture' : tool.source === 'manual' ? 'UTCP manual' : 'HTTP API'));
  if (!library) {
    cell.append(element('code', 'tool-id', tool.id), element('span', 'version', `v${tool.version}`));
  }
  const detail = element('details', 'tool-detail');
  const count = Object.keys(tool.inputSchema.properties ?? {}).length;
  detail.append(element('summary', '', count ? `${count} argument${count === 1 ? '' : 's'}` : 'No arguments'), argumentsList(tool.inputSchema));
  if (!library && tool.source !== 'fixture') {
    detail.append(element('p', '', `Visible to: ${tool.visibility.join(', ')}`), element('p', '', tool.authentication?.type === 'none'
      ? 'Authentication: none' : `Credential environment variable: ${tool.authentication?.env}`));
  }
  cell.append(detail);
  return cell;
}
function endpointCell(url, method = 'GET', source = 'fixture') {
  const cell = element('td', 'endpoint-cell');
  const endpoint = element('code', 'endpoint-path', path(url));
  endpoint.title = url;
  cell.append(element('span', 'method', method), endpoint);
  if (source !== 'fixture') cell.append(element('span', 'endpoint-status', new URL(url).host));
  return cell;
}
function registeredActions(tool) {
  const cell = element('td');
  if (removing === tool.id) {
    const confirm = element('div', 'confirm-remove');
    confirm.append(element('p', '', 'Remove from discovery? The endpoint definition stays in your library.'),
      button('Remove tool', 'danger', () => mutate({ action: 'remove', id: tool.id, version: tool.version }, `${tool.id} removed. Restore it from the endpoint library.`)),
      button('Cancel', 'secondary', () => { removing = undefined; render(); focusTool(tool.id); }));
    cell.append(confirm);
    return cell;
  }
  const actions = element('div', 'row-actions');
  const enabled = tool.state === 'enabled';
  const toggle = button('', 'state-toggle', () => mutate({ action: enabled ? 'disable' : 'enable', id: tool.id, version: tool.version },
    `${tool.id} ${enabled ? 'disabled — hidden from discovery' : 'enabled — visible in discovery'}.`));
  toggle.setAttribute('role', 'switch');
  toggle.setAttribute('aria-checked', String(enabled));
  toggle.setAttribute('aria-label', `Expose ${tool.id} in discovery`);
  toggle.dataset.focusTool = tool.id;
  const track = element('span', 'switch-track');
  track.setAttribute('aria-hidden', 'true');
  toggle.append(track, element('span', '', enabled ? 'Enabled' : 'Disabled'));
  const remove = button('', 'remove-tool', () => {
    removing = tool.id;
    render();
    $('tools-panel').querySelector('.danger')?.focus();
  });
  remove.setAttribute('aria-label', `Remove ${tool.id}`);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  for (const [name, value] of Object.entries({ d: 'M3 5h14M8 3h4m-7 2 1 12h8l1-12M8 8v6m4-6v6', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) shape.setAttribute(name, value);
  svg.append(shape);
  remove.append(svg);
  actions.append(toggle, manualDownload(tool), remove);
  cell.append(actions);
  return cell;
}
function libraryActions(endpoint) {
  const cell = element('td');
  const actions = element('div', 'row-actions');
  const tools = registry.tools.filter(tool => endpoint.toolId ? tool.id === endpoint.toolId : tool.source === 'fixture' && tool.name === endpoint.name);
  for (const tool of tools) {
    if (tool.state === 'removed') {
      const restore = button(`Restore ${tool.id}`, 'secondary', () => mutate({ action: 'restore', id: tool.id, version: tool.version }, `${tool.id} restored and enabled.`));
      restore.dataset.focusTool = tool.id;
      actions.append(restore);
    } else actions.append(element('span', 'endpoint-status', `${tool.id} · ${tool.state}`));
    actions.append(manualDownload(tool));
  }
  if (!tools.length) actions.append(button('Add tool', 'secondary', () => openAdd(endpoint.name)));
  cell.append(actions);
  return cell;
}
function render() {
  const registered = registry.tools.filter(tool => tool.state !== 'removed');
  const enabled = registered.filter(tool => tool.state === 'enabled').length;
  $('registered-count').textContent = registered.length;
  $('library-count').textContent = registry.endpoints.length;
  $('list-description').textContent = view === 'registered'
    ? `${enabled} enabled · ${registered.length - enabled} disabled. Only enabled tools appear in discovery.`
    : 'Fake and registered real endpoints, including tools removed from discovery.';
  $('data-note').textContent = registry.tools.some(tool => tool.source !== 'fixture') ? 'Real APIs and synthetic fixtures' : 'Fake endpoints use synthetic data';
  const query = $('search').value.toLowerCase().trim();
  const items = (view === 'registered' ? registered : registry.endpoints).filter(item =>
    `${item.id ?? ''} ${item.name} ${item.description} ${item.endpoint ?? item.url}`.toLowerCase().includes(query)
    && (view === 'library' || $('state-filter').value === 'all' || item.state === $('state-filter').value));
  $('result-count').textContent = `${items.length} ${view === 'registered' ? 'tool' : 'endpoint'}${items.length === 1 ? '' : 's'}`;
  if (!items.length) {
    const empty = element('div', 'empty-list');
    empty.append(element('h2', '', query || $('state-filter').value !== 'all' ? 'No matches' : 'No registered tools'),
      element('p', '', query || $('state-filter').value !== 'all' ? 'Try another search or filter.' : 'Add a tool or restore one from the endpoint library.'));
    if (!query && view === 'registered') empty.append(button('Browse endpoint library', 'secondary', () => setView('library')));
    $('tools-panel').replaceChildren(empty);
    return;
  }
  const table = element('table', 'tools-table');
  table.setAttribute('aria-label', view === 'registered' ? 'Registered UTCP tools' : 'UTCP endpoint library');
  const head = element('thead');
  const headings = element('tr');
  for (const text of ['Tool', 'Endpoint', view === 'registered' ? 'Discovery' : 'Registration']) {
    const th = element('th', '', text); th.scope = 'col'; headings.append(th);
  }
  head.append(headings);
  const body = element('tbody');
  for (const item of items) {
    const row = element('tr');
    row.append(toolCell(item, view === 'library'), endpointCell(item.endpoint ?? item.url, item.method, item.source), view === 'registered' ? registeredActions(item) : libraryActions(item));
    body.append(row);
  }
  table.append(head, body);
  $('tools-panel').replaceChildren(table);
}
$('open-add').addEventListener('click', () => openAdd());
$('cancel-add').addEventListener('click', () => { $('registration').hidden = true; $('open-add').focus(); });
$('endpoint').addEventListener('change', updatePreview);
$('source').addEventListener('change', updateSource);
$('auth-type').addEventListener('change', () => { updateAuthentication(); clearManual(); });
for (const id of ['manual-url', 'auth-env', 'auth-header']) $(id).addEventListener('input', clearManual);
$('http-method').addEventListener('change', updateMethod);
$('manual-tool').addEventListener('change', updatePreview);
$('load-manual').addEventListener('click', importManual);
$('refresh').addEventListener('click', load);
$('search').addEventListener('input', () => { if (registry) render(); });
$('state-filter').addEventListener('change', () => { if (registry) render(); });
for (const tab of document.querySelectorAll('[data-view]')) {
  tab.addEventListener('click', () => setView(tab.dataset.view));
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    setView(event.key === 'Home' ? 'registered' : event.key === 'End' ? 'library' : view === 'registered' ? 'library' : 'registered');
    $(view === 'registered' ? 'registered-tab' : 'library-tab').focus();
  });
}
$('add-form').addEventListener('submit', async event => {
  event.preventDefault();
  const id = $('tool-id').value.trim();
  const source = $('source').value;
  let change;
  try {
    const visibility = [...document.querySelectorAll('#caller-options input:checked')].map(input => input.value);
    if (source !== 'fixture' && !visibility.length) throw new Error('Choose at least one caller who can use this tool.');
    if (source === 'fixture') change = { action: 'add', endpoint: $('endpoint').value, id };
    else if (source === 'manual') {
      const selected = manualTools.find(tool => tool.name === $('manual-tool').value);
      if (!selected) throw new Error('Load the manual and select a supported tool.');
      change = { action: 'add-manual', id, name: selected.name, fingerprint: selected.fingerprint, visibility,
        url: $('manual-url').value.trim(), authentication: authInput() };
    } else {
      let inputSchema; let outputSchema;
      try { inputSchema = JSON.parse($('input-schema').value); } catch { $('input-schema').focus(); throw new Error('Arguments must be a valid JSON Schema object.'); }
      try { outputSchema = JSON.parse($('output-schema').value); } catch { $('output-schema').focus(); throw new Error('Response must be a valid JSON Schema object.'); }
      const method = $('http-method').value;
      change = { action: 'add-http', id, name: $('http-name').value.trim(), description: $('http-description').value.trim(),
        url: $('http-url').value.trim(), method, inputSchema, outputSchema, visibility, authentication: authInput(),
        ...(method === 'POST' && $('body-field').value.trim() ? { bodyField: $('body-field').value.trim() } : {}) };
    }
  } catch (error) { showError(error); return; }
  if (await mutate(change, `${id} registered and enabled.`)) {
    $('registration').hidden = true;
    $('search').value = '';
    $('state-filter').value = 'all';
    setView('registered');
    $('open-add').focus();
  }
});
load();
