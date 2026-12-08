import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import { httpTemplate, parseCatalog } from './catalog.ts';
import { createBillingDefinitions } from './developer/providers.ts';
import type { ApprovedTool, Catalog } from './domain.ts';
import { safeCode } from './domain.ts';
import { httpTool, loadManual, manualRegistration, manualRequest, realRegistration } from './utcp.ts';

const toolId = z.string().min(1).max(120).regex(/^[a-zA-Z][a-zA-Z0-9_.-]*$/);
const stateName = z.enum(['enabled', 'disabled', 'removed']);
const changeSchema = z.strictObject({ id: toolId, version: z.string().min(1).max(40), state: stateName, endpoint: z.string().max(100).optional(),
  registration: z.unknown().transform(value => parseCatalog({ revision: 1, tools: [value] }).tools[0]!).optional() });
const stateSchema = z.strictObject({ revision: z.number().int().nonnegative(), changes: z.array(changeSchema).max(500) });
const mutationSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), revision: z.number().int().nonnegative(), endpoint: z.string(), id: toolId }),
  z.strictObject({ action: z.enum(['enable', 'disable', 'remove', 'restore']), revision: z.number().int().nonnegative(), id: toolId, version: z.string().min(1).max(40) }),
  realRegistration,
  z.strictObject({ action: z.literal('save-manual'), revision: z.number().int().nonnegative(), id: toolId, registration: z.unknown() }),
]);
type RegistryState = z.infer<typeof stateSchema>;
const key = (tool: { id: string; version: string }) => JSON.stringify([tool.id, tool.version]);

export class ToolManagerError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function registryFile(env: Readonly<NodeJS.ProcessEnv> = process.env) {
  return resolve(env.TOOL_MANAGER_REGISTRY_FILE || '.local/tool-manager.json');
}

// Browser registration is an explicit approval; the file stores metadata and credential references only.
export function createToolManager(base: Catalog, file = registryFile()) {
  const audience = base.tools.find(tool => tool.target.protocol === 'utcp')?.credential.audience;
  if (!audience) throw new ToolManagerError(503, 'No UTCP fixture provider is configured.');
  const origin = audience;
  const endpoints = createBillingDefinitions(new URL(origin).origin).invoiceManual.tools;
  const originals = base.tools.filter(tool => tool.target.protocol === 'utcp' && tool.status === 'approved');
  const visibility = [...new Set(originals.flatMap(tool => tool.visibility))];

  function validateRegistration(tool: ApprovedTool) {
    if (tool.target.protocol !== 'utcp' || !tool.credential.authentication || tool.status !== 'approved'
      || tool.visibility.some(principal => !visibility.includes(principal))) throw new ToolManagerError(400, 'Choose at least one configured caller for this UTCP tool.');
  }

  function load(): RegistryState {
    try {
      if (statSync(file).size > 262_144) throw new Error('size');
      const state = stateSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
      const keys = new Set<string>();
      for (const change of state.changes) {
        if (keys.has(key(change))) throw new Error('duplicate');
        keys.add(key(change));
        const original = originals.find(tool => key(tool) === key(change));
        if (change.registration) {
          validateRegistration(change.registration);
          if (change.endpoint || change.registration.id !== change.id || change.registration.version !== change.version
            || base.tools.some(tool => tool.id === change.id)) throw new Error('invalid_registration');
          continue;
        }
        if (change.endpoint ? !endpoints.some(endpoint => endpoint.name === change.endpoint)
          || base.tools.some(tool => tool.id === change.id) && (!original || original.definition.name !== change.endpoint)
          : !original) throw new Error('invalid_entry');
      }
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { revision: 0, changes: [] };
      throw new ToolManagerError(503, 'The tool registry could not be read. Check its saved file before trying again.');
    }
  }

  function rows(state: RegistryState) {
    const tools = [...originals, ...state.changes.filter(change => change.endpoint && !originals.some(tool => key(tool) === key(change))).map(change => {
      const endpoint = endpoints.find(endpoint => endpoint.name === change.endpoint)!;
      return {
        id: change.id, version: change.version, status: 'approved', visibility,
        credential: { kind: 'service', audience: origin },
        definition: { name: endpoint.name, description: endpoint.description, inputSchema: endpoint.inputs, outputSchema: endpoint.outputs },
        target: { protocol: 'utcp' as const, manual: `${new URL(origin).origin}/manual`, callTemplate: httpTemplate.parse(endpoint.tool_call_template) },
      } as ApprovedTool;
    }), ...state.changes.flatMap(change => change.registration ? [change.registration] : [])];
    return tools.map(tool => ({ tool, state: state.changes.find(change => key(change) === key(tool))?.state ?? 'enabled' }));
  }

  function snapshot(state = load()) {
    const entries = rows(state).map(({ tool, state }) => ({ id: tool.id, version: tool.version, state, name: tool.definition.name,
      description: tool.definition.description, inputSchema: tool.definition.inputSchema, outputSchema: tool.definition.outputSchema,
      visibility: tool.visibility, authentication: tool.credential.authentication ?? null,
      source: tool.credential.authentication ? tool.target.protocol === 'utcp' && tool.target.manual ? 'manual' : 'http' : 'fixture',
      method: tool.target.protocol === 'utcp' ? tool.target.callTemplate.http_method : 'GET',
      endpoint: tool.target.protocol === 'utcp' ? tool.target.callTemplate.url : '' }));
    return {
      revision: state.revision,
      callers: visibility,
      tools: entries,
      endpoints: [...endpoints.map(endpoint => ({ name: endpoint.name, description: endpoint.description,
        inputSchema: endpoint.inputs, method: 'GET', url: String(endpoint.tool_call_template.url), source: 'fixture', toolId: '' })),
      ...entries.filter(tool => tool.source !== 'fixture').map(tool => ({ name: tool.name, description: tool.description,
        inputSchema: tool.inputSchema, method: tool.method, url: tool.endpoint, source: tool.source, toolId: tool.id }))],
    };
  }

  return {
    snapshot,
    exportState: load,
    exportManual(input: unknown) {
      const parsed = z.strictObject({ id: toolId, version: z.string().min(1).max(40) }).safeParse(input);
      if (!parsed.success) throw new ToolManagerError(400, 'Choose a tool ID and version to download its manual.');
      const tool = rows(load()).find(row => key(row.tool) === key(parsed.data))?.tool;
      if (!tool || tool.target.protocol !== 'utcp') throw new ToolManagerError(404, 'This UTCP tool was not found. Refresh the list.');
      const template = structuredClone(tool.target.callTemplate);
      const auth = tool.credential.authentication;
      if (auth?.type === 'none') delete template.auth;
      else if (auth) template.auth = { auth_type: 'api_key', location: 'header',
        var_name: auth.type === 'bearer' ? 'Authorization' : auth.header,
        api_key: `${auth.type === 'bearer' ? 'Bearer ' : ''}\${${auth.env}}` };
      return { manual_version: '1.0.0', utcp_version: '1.0.1', tools: [{
        name: tool.definition.name, description: tool.definition.description,
        inputs: structuredClone(tool.definition.inputSchema), outputs: structuredClone(tool.definition.outputSchema),
        tool_call_template: template,
      }] };
    },
    async previewManual(input: unknown, env: Readonly<NodeJS.ProcessEnv> = process.env) {
      const parsed = manualRequest.safeParse(input);
      if (!parsed.success) throw new ToolManagerError(400, 'Enter an HTTPS manual URL and valid authentication settings.');
      try {
        const manual = await loadManual(parsed.data.url, parsed.data.authentication, env);
        return { tools: manual.tools.map(({ tool, fingerprint }) => ({ name: tool.definition.name, description: tool.definition.description,
          inputSchema: tool.definition.inputSchema, outputSchema: tool.definition.outputSchema, authentication: tool.credential.authentication,
          method: tool.target.protocol === 'utcp' ? tool.target.callTemplate.http_method : '',
          url: tool.target.protocol === 'utcp' ? tool.target.callTemplate.url : '', fingerprint })), unsupported: manual.unsupported };
      } catch (error) {
        throw new ToolManagerError(400, safeCode(error, 'metadata_unavailable') === 'setup_required'
          ? 'The authentication environment variable is missing on the web server.'
          : 'Could not import the UTCP manual. Check the HTTPS URL, certificate, authentication and JSON manual format. Redirects are not followed.');
      }
    },
    async registerManual(input: unknown, env: Readonly<NodeJS.ProcessEnv> = process.env) {
      const parsed = manualRegistration.safeParse(input);
      if (!parsed.success) throw new ToolManagerError(400, 'Load a manual, select a tool and choose its callers before registering.');
      const data = parsed.data;
      let manual: Awaited<ReturnType<typeof loadManual>>;
      try { manual = await loadManual(data.url, data.authentication, env); }
      catch { throw new ToolManagerError(400, 'Could not recheck the manual. Check its URL and credentials, then load it again.'); }
      const selected = manual.tools.find(value => value.tool.definition.name === data.name);
      if (!selected || selected.fingerprint !== data.fingerprint) throw new ToolManagerError(409, 'The manual changed. Load it again and review the tool before registering.');
      const tool = { ...selected.tool, id: data.id, visibility: data.visibility };
      return this.mutate({ action: 'save-manual', id: data.id, revision: data.revision, registration: tool });
    },
    isExposed(id: string, version: string, catalog?: Catalog) {
      const row = rows(load()).find(row => row.tool.id === id && row.tool.version === version);
      return !row || row.state === 'enabled'
        && (!catalog || catalog.tools.some(tool => tool.id === id && tool.version === version && tool.status === 'approved'));
    },
    catalog(): Catalog {
      const state = load();
      const managed = rows(state).filter(row => row.state !== 'removed').map(({ tool, state }) => ({
        ...tool, status: state === 'enabled' ? 'approved' as const : 'retired' as const,
      }));
      return parseCatalog({ revision: base.revision + state.revision,
        tools: [...base.tools.filter(tool => !originals.includes(tool)), ...managed] });
    },
    mutate(input: unknown) {
      const parsed = mutationSchema.safeParse(input);
      if (!parsed.success) throw new ToolManagerError(400, 'Check the tool ID, HTTPS URL, method, JSON schemas, callers and authentication fields.');
      const data = parsed.data;
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      let lock: number;
      try { lock = openSync(`${file}.lock`, 'wx', 0o600); }
      catch { throw new ToolManagerError(409, 'Another tool change is being saved. Refresh and try again.'); }
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        const state = load();
        if (data.revision !== state.revision) throw new ToolManagerError(409, 'The tool list changed in another window. Refresh and try again.');
        if (data.action === 'add-http' || data.action === 'save-manual') {
          let tool: ApprovedTool;
          try { tool = data.action === 'add-http' ? httpTool(data) : parseCatalog({ revision: 1, tools: [data.registration] }).tools[0]!; }
          catch { throw new ToolManagerError(400, 'Invalid tool definition. Use object JSON schemas, declare each URL/body argument, and keep authentication in environment references.'); }
          validateRegistration(tool);
          if (tool.id !== data.id || base.tools.some(original => original.id === data.id) || state.changes.some(change => change.id === data.id)) {
            throw new ToolManagerError(409, 'This tool ID already exists. Restore it or choose another ID.');
          }
          if (state.changes.length >= 500) throw new ToolManagerError(400, 'The local registry has reached its 500-entry limit.');
          state.changes.push({ id: data.id, version: tool.version, state: 'enabled', registration: tool });
        } else if (data.action === 'add') {
          if (!endpoints.some(endpoint => endpoint.name === data.endpoint)) throw new ToolManagerError(400, 'Choose an existing fake endpoint.');
          if (base.tools.some(tool => tool.id === data.id) || state.changes.some(tool => tool.id === data.id)) {
            throw new ToolManagerError(409, 'This tool ID already exists. Restore it from the endpoint library or choose another ID.');
          }
          if (state.changes.length >= 500) throw new ToolManagerError(400, 'The local registry has reached its 500-entry limit.');
          state.changes.push({ id: data.id, version: '1.0', endpoint: data.endpoint, state: 'enabled' });
        } else {
          if (!rows(state).some(row => key(row.tool) === key(data))) throw new ToolManagerError(404, 'This UTCP tool was not found. Refresh the list.');
          const nextState = data.action === 'disable' ? 'disabled' : data.action === 'remove' ? 'removed' : 'enabled';
          const existing = state.changes.find(change => key(change) === key(data));
          if (existing) existing.state = nextState;
          else {
            if (state.changes.length >= 500) throw new ToolManagerError(400, 'The local registry has reached its 500-entry limit.');
            state.changes.push({ id: data.id, version: data.version, state: nextState });
          }
        }
        state.revision++;
        const serialized = JSON.stringify(state, null, 2) + '\n';
        if (Buffer.byteLength(serialized) > 262_144) throw new ToolManagerError(400, 'The registry is too large. Use smaller tool schemas.');
        writeFileSync(temporary, serialized, { mode: 0o600 });
        renameSync(temporary, file);
        return snapshot(state);
      } finally {
        closeSync(lock);
        unlinkSync(`${file}.lock`);
        if (existsSync(temporary)) unlinkSync(temporary);
      }
    },
  };
}

export function createWebToolManager(env: Readonly<NodeJS.ProcessEnv> = process.env) {
  let catalogFile: string | URL = new URL('../catalog/reviewed.json', import.meta.url);
  const configFile = resolve(env.TOOL_MANAGER_DEVELOPER_CONFIG || '.local/development.json');
  if (existsSync(configFile)) {
    const config = JSON.parse(readFileSync(configFile, 'utf8'));
    catalogFile = resolve(dirname(configFile), config.catalogFile);
  }
  const base = parseCatalog(JSON.parse(readFileSync(catalogFile, 'utf8')));
  if (!existsSync(configFile) && env.TOOL_MANAGER_FIXTURES_URL) {
    const origin = new URL(env.TOOL_MANAGER_FIXTURES_URL).origin;
    for (const tool of base.tools) {
      tool.credential.audience = `${origin}/`;
      if (tool.target.protocol === 'mcp') tool.target.endpoint = `${origin}${new URL(tool.target.endpoint).pathname}`;
      else {
        tool.target.manual = `${origin}/manual`;
        tool.target.callTemplate.url = `${origin}${new URL(tool.target.callTemplate.url).pathname}`;
      }
    }
  }
  return createToolManager(base, registryFile(env));
}
