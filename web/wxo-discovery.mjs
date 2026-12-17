import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ProgressNotificationSchema, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

const tokenURL = 'https://account-iam.platform.saas.ibm.com/api/2.0/apikeys/token';
const workflows = Object.freeze({ search: 'run_flow__tool_manager_discovery_search',
  describe: 'run_flow__tool_manager_discovery_describe', prepare: 'run_flow__tool_manager_discovery_prepare' });
const candidateSchema = z.object({ id: z.string(), version: z.string(), description: z.string(), inputSchema: z.record(z.string(), z.unknown()) });
const envelopeSchema = z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), principal: z.string(), value: z.unknown() }),
  z.object({ ok: z.literal(false), code: z.string() })]);

async function source(name) {
  try { return await import(`../${name}.ts`); }
  catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; return import(`../dist/${name}.js`); }
}

// This bridge can discover only bundled synthetic UTCP tools. Remote metadata
// never chooses an execution URL or a credential reference for the client.
export async function wxoDiscoveryOptions(env, config, dependencies = {}) {
  const [{ strictFetch }, { parseCatalog }, { canonical, publicCandidate, ToolError }] = await Promise.all([
    source('src/network'), source('src/catalog'), source('src/domain'),
  ]);
  const fail = (code = 'approval_unavailable') => { throw new ToolError(code); };
  const apiKey = env.TOOL_MANAGER_WATSONX_API_KEY;
  let endpoint;
  try {
    const instance = new URL(env.TOOL_MANAGER_WATSONX_URL);
    if (instance.protocol !== 'https:' || instance.username || instance.password || instance.search || instance.hash
      || typeof apiKey !== 'string' || !apiKey || apiKey.trim() !== apiKey || /[\u0000-\u001f\u007f]/u.test(apiKey)
      || instance.href.includes(apiKey)) throw new Error();
    endpoint = `${instance.href.replace(/\/+$/, '')}/v1/orchestrate/flows/mcp`;
  } catch { fail('unsafe_destination'); }
  const request = dependencies.fetch ?? globalThis.fetch;
  const now = dependencies.now ?? Date.now;
  const limits = { timeoutMs: 90_000, maxResponseBytes: config.limits.maxResponseBytes };
  const secrets = new Set([apiKey]);
  let lease;
  let renewing;
  function assertSafe(value) {
    const text = JSON.stringify(value);
    if ([...secrets].some(secret => text.includes(secret))) fail('invalid_result');
  }
  async function token() {
    if (lease && now() < lease.refreshAt) return lease.value;
    renewing ??= (async () => {
      const issuedAt = now();
      const response = await strictFetch(tokenURL, apiKey, { timeoutMs: 15_000, maxResponseBytes: 65_536 }, false,
        { type: 'api_key', env: 'TOOL_MANAGER_WATSONX_API_KEY', header: 'X-API-Key' }, request)(tokenURL, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ apikey: apiKey }),
      });
      if (!response.ok) fail('unauthorized');
      const value = await response.json();
      if (typeof value.token !== 'string' || !value.token || /\s|[\u0000-\u001f\u007f]/u.test(value.token)
        || value.token.includes(apiKey) || !Number.isFinite(value.expires_in) || value.expires_in <= 0 || value.expires_in > 86_400) fail('unauthorized');
      const refreshAt = issuedAt + value.expires_in * 1000 - Math.min(30_000, value.expires_in * 100);
      if (now() >= refreshAt) fail('unauthorized');
      secrets.add(value.token);
      lease = { value: value.token, refreshAt };
      return value.token;
    })().finally(() => { renewing = undefined; });
    return renewing;
  }
  const localTool = (id, version) => config.catalog.tools.find(tool => tool.id === id && tool.version === version
    && tool.status === 'approved' && tool.target.protocol === 'utcp' && !tool.credential.authentication
    && tool.visibility.includes('alice') && new URL(tool.credential.audience).origin === config.fixturesUrl);
  function candidate(value) {
    const tool = localTool(value.id, value.version);
    return tool && canonical(tool.definition.inputSchema) === canonical(value.inputSchema) ? publicCandidate(tool) : undefined;
  }
  function fixtureURL(value) {
    if (new URL(value).origin === config.fixturesUrl) return value;
    if (new URL(value).origin !== 'https://fixture.invalid') fail('unsafe_destination');
    return config.fixturesUrl + value.slice('https://fixture.invalid'.length);
  }
  function bindFixture(remote) {
    const local = localTool(remote.id, remote.version);
    if (!local || remote.target.protocol !== 'utcp' || remote.credential.authentication) fail('denied');
    const normalized = structuredClone(remote);
    normalized.credential.audience = fixtureURL(remote.credential.audience);
    normalized.target.callTemplate.url = fixtureURL(remote.target.callTemplate.url);
    if (remote.target.manual) normalized.target.manual = fixtureURL(remote.target.manual);
    // Descriptions can change editorially; schemas, visibility, versions,
    // protocol, call mappings and credential metadata must still match exactly.
    normalized.definition.description = local.definition.description;
    if (canonical(normalized) !== canonical(local)) fail('definition_mismatch');
    return structuredClone(local);
  }
  return {
    url: endpoint,
    credential: async caller => caller.id === 'alice' ? apiKey : undefined,
    async connect(url, secret, principal, _limits, changed = () => {}) {
      if (url !== endpoint || secret !== apiKey || principal !== 'alice') fail('unauthorized');
      const client = new Client({ name: 'tool-manager-wxo-discovery', version: '0.1.0' });
      let closed = false;
      let listening = false;
      const dirty = () => { if (!closed) changed(); };
      client.onerror = error => {
        // Some workflow streams contain non-JSON-RPC status/heartbeat events.
        // The SDK reports those parse errors even though the session is intact.
        // Valid list-change notifications, reconnects and transport failures
        // still invalidate approvals; unrelated stream events do not.
        if (!['ZodError', 'SyntaxError'].includes(error?.name)) dirty();
      };
      client.onclose = dirty;
      client.setNotificationHandler(ToolListChangedNotificationSchema, dirty);
      // Workflow progress can arrive after its RPC result. It is unrelated to
      // tool approval freshness and is deliberately excluded from the UI trace.
      client.setNotificationHandler(ProgressNotificationSchema, () => {});
      const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
        fetch: async (input, init) => {
          const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
          if (method === 'GET') { if (listening) dirty(); listening = true; }
          const value = await token();
          const response = await strictFetch(endpoint, value, limits, true, undefined, request)(input, init);
          if (response.status === 401) { lease = undefined; dirty(); }
          return response;
        },
        requestInit: { redirect: 'manual' },
        reconnectionOptions: { initialReconnectionDelay: 500, maxReconnectionDelay: 5000, reconnectionDelayGrowFactor: 2, maxRetries: 2 },
      });
      const close = async () => {
        closed = true;
        let timer;
        try { await Promise.race([transport.terminateSession(), new Promise(resolve => { timer = setTimeout(resolve, 1000); })]); }
        catch { /* Closing a disconnected session is best effort. */ }
        finally { clearTimeout(timer); await client.close(); }
      };
      try {
        await client.connect(transport, { timeout: limits.timeoutMs });
        const listed = await client.listTools({}, { timeout: limits.timeoutMs });
        if (!Object.values(workflows).every(name => listed.tools.some(tool => tool.name === name))) fail();
      } catch { await close(); fail(); }
      async function call(operation, args) {
        try {
          const result = await client.callTool({ name: workflows[operation], arguments: args }, undefined,
            { timeout: limits.timeoutMs, onprogress: () => {} });
          assertSafe(result);
          const content = result.structuredContent;
          if (result.isError || content?.status?.state !== 'completed') fail();
          const reply = envelopeSchema.parse(content.output?.payload);
          if (!reply.ok) fail(['denied', 'retired', 'not_found', 'unauthorized'].includes(reply.code) ? reply.code : 'approval_unavailable');
          if (reply.principal !== principal) fail('unauthorized');
          return reply.value;
        } catch (error) { if (error instanceof ToolError) throw error; fail(); }
      }
      return {
        async search(query) {
          return z.array(candidateSchema).parse(await call('search', { query })).map(candidate).filter(Boolean);
        },
        async describe(id, version) {
          const value = candidate(candidateSchema.parse(await call('describe', { id, version })));
          if (!value || value.id !== id || value.version !== version) fail('denied');
          return value;
        },
        async prepare(id, version) {
          if (!localTool(id, version)) fail('denied');
          const value = z.object({ principal: z.string(), revision: z.number().int().positive(), tool: z.unknown() }).parse(await call('prepare', { id, version }));
          if (value.principal !== principal) fail('unauthorized');
          const remote = parseCatalog({ revision: value.revision, tools: [value.tool] }).tools[0];
          if (!remote || remote.id !== id || remote.version !== version) fail('denied');
          return { principal, revision: value.revision, tool: bindFixture(remote) };
        },
        close,
      };
    },
  };
}
