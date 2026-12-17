import { parseCatalog, validator } from './catalog.ts';
import { connectDiscovery, rankCandidates } from './discovery.ts';
import { canonical, deepFreeze, fail, publicCandidate, safeCode, ToolError } from './domain.ts';
import type { ApprovedTool, Caller, Candidate, FailureCode, JsonObject, SelectedTool, Task, TaskContext } from './domain.ts';
import { openProvider } from './providers.ts';
import type { Provider } from './providers.ts';
import type { NetworkLimits } from './network.ts';

const freshnessMs = 300_000;
function containsSecret(value: unknown, secret: string): boolean {
  if (typeof value === 'string') return value.includes(secret);
  if (Array.isArray(value)) return value.some(item => containsSecret(item, secret));
  if (value !== null && typeof value === 'object') return Object.entries(value).some(([key, item]) => key.includes(secret) || containsSecret(item, secret));
  return false;
}
type ConnectionState = { kind: 'unverified' } | { kind: 'usable' } | { kind: 'blocked'; code: FailureCode };
interface Connection {
  tool: ApprovedTool;
  state: ConnectionState;
  approvedAt: number;
  comparedAt: number;
  generation: number;
  comparedGeneration: number;
  secret: string;
  provider: Provider | undefined;
  initializing: Promise<void>;
}
export type RuntimeActivityReason = 'catalog_initial' | 'catalog_expired' | 'catalog_invalidated'
  | 'tool_initial' | 'approval_expired' | 'approval_invalidated'
  | 'provider_initial' | 'provider_expired' | 'provider_invalidated'
  | 'execute_cached' | 'execute_prepared' | 'execute_revalidated';
export interface RuntimeActivity {
  taskId: string; id: string; label: string; to: 'mcp' | 'tool'; status: 'running' | 'completed' | 'failed';
  reason?: RuntimeActivityReason; durationMs?: number;
}
export interface RuntimeOptions {
  discovery: { url: string; credential(caller: Readonly<Caller>): Promise<string | undefined>; connect?: typeof connectDiscovery };
  credentials(context: Readonly<TaskContext>, tool: Readonly<ApprovedTool>): Promise<string | undefined>;
  canSelect(context: Readonly<TaskContext>, candidate: Readonly<Candidate>): Promise<boolean>;
  authorize(context: Readonly<TaskContext>, tool: Readonly<ApprovedTool>, args: Readonly<JsonObject>): Promise<boolean>;
  now?: () => number;
  limits?: NetworkLimits;
  onActivity?(event: Readonly<RuntimeActivity>): void;
}
export function createRuntime(options: RuntimeOptions) {
  let activitySequence = 0;
  async function observe<T>(context: TaskContext, to: 'mcp' | 'tool', label: string, reason: RuntimeActivityReason, body: () => Promise<T>): Promise<T> {
    const activity = { taskId: context.taskId, id: String(++activitySequence), label, to, reason };
    const startedAt = performance.now();
    const emit = (status: RuntimeActivity['status']) => {
      try { options.onActivity?.({ ...activity, status, ...(status === 'running' ? {} : { durationMs: Math.max(0, performance.now() - startedAt) }) }); }
      catch { /* Observers cannot change execution. */ }
    };
    emit('running');
    try { const value = await body(); emit('completed'); return value; }
    catch (error) { emit('failed'); throw error; }
  }
  const now = options.now ?? (() => performance.now());
  const retirements = new Set<string>();
  const mismatches = new Set<string>();
  const knownSecrets = new Set<string>();
  type Discovery = Awaited<ReturnType<typeof connectDiscovery>>;
  interface CachedCatalog { candidates: readonly Candidate[]; approvedAt: number; generation: number }
  interface Session {
    caller: Readonly<Caller>; discovery: Discovery | undefined; opening: Promise<Discovery> | undefined;
    connections: Map<string, Connection>; generation: number;
    catalog: CachedCatalog | undefined; searching: Promise<CachedCatalog | undefined> | undefined;
  }
  const pendingOpens = new Set<Promise<{ close(): Promise<void> }>>();
  const sessions = new Map<string, Session>();
  let closed = false;
  function assertOpen() { if (closed) fail('task_ended'); }
  function checkRestriction(connection: Connection) {
    if (retirements.has(canonical([connection.tool.id, connection.tool.version]))) fail('retired');
    if (mismatches.has(fingerprint(connection.tool))) fail('definition_mismatch');
    if (connection.state.kind === 'blocked') fail(connection.state.code);
  }
  function fingerprint(tool: ApprovedTool) {
    return canonical([tool.id, tool.version, tool.definition, tool.target, tool.credential]);
  }
  function restrict(id: string, version: string, code: FailureCode, owner?: Connection) {
    if (owner) owner.state = { kind: 'blocked', code };
    if (code === 'retired') retirements.add(canonical([id, version]));
    if (code === 'definition_mismatch' && owner) mismatches.add(fingerprint(owner.tool));
    for (const session of sessions.values()) for (const connection of session.connections.values()) {
      if (code === 'retired' && connection.tool.id === id && connection.tool.version === version
        || code === 'definition_mismatch' && owner && fingerprint(connection.tool) === fingerprint(owner.tool)) {
        connection.state = { kind: 'blocked', code };
      }
    }
  }
  function rejectSecrets(value: unknown, snapshot: readonly string[] = []) {
    if ([...knownSecrets, ...snapshot].some(secret => containsSecret(value, secret))) fail('invalid_result');
  }
  function trackOpen<T extends { close(): Promise<void> }>(promise: Promise<T>): Promise<T> {
    const tracked = promise.then(async connection => {
      if (closed) { await connection.close().catch(() => {}); fail('task_ended'); }
      return connection;
    });
    pendingOpens.add(tracked);
    void tracked.then(() => pendingOpens.delete(tracked), () => pendingOpens.delete(tracked));
    return tracked;
  }
  async function discoveryFor(caller: Readonly<Caller>) {
    assertOpen();
    const key = canonical(caller);
    let session = sessions.get(key);
    if (!session) {
      session = { caller, discovery: undefined, opening: undefined, connections: new Map(), generation: 0, catalog: undefined, searching: undefined };
      sessions.set(key, session);
    }
    if (!session.discovery) {
      const owner = session;
      owner.opening ??= (async () => {
        let credential: string | undefined;
        try { credential = await options.discovery.credential(caller); } catch { fail('unauthorized'); }
        assertOpen();
        if (!credential) fail('unauthorized');
        knownSecrets.add(credential);
        const discovery = await trackOpen((options.discovery.connect ?? connectDiscovery)(options.discovery.url, credential, caller.id, options.limits, () => {
          owner.generation++;
          owner.catalog = undefined;
          for (const connection of owner.connections.values()) connection.approvedAt = -Infinity;
        }));
        owner.discovery = discovery;
        return discovery;
      })();
      try { await owner.opening; }
      catch (error) { throw new ToolError(safeCode(error, 'approval_unavailable')); }
      finally { owner.opening = undefined; }
    }
    return session;
  }
  async function approve(session: Awaited<ReturnType<typeof discoveryFor>>, connection: Connection, context: TaskContext) {
    checkRestriction(connection);
    try {
      const generation = session.generation;
      const prepared = await observe(context, 'mcp', 'prepare_tool', approvalReason(connection), () => session.discovery!.prepare(connection.tool.id, connection.tool.version));
      if (prepared.principal !== session.caller.id) fail('unauthorized');
      if (canonical(prepared.tool) !== canonical(connection.tool)) fail('definition_mismatch');
      checkRestriction(connection);
      connection.approvedAt = generation === session.generation ? now() : -Infinity;
    } catch (error) {
      const code = safeCode(error, 'approval_unavailable');
      if (['retired', 'not_found', 'denied', 'definition_mismatch', 'unauthorized'].includes(code)) restrict(connection.tool.id, connection.tool.version, code, connection);
      connection.approvedAt = -Infinity;
      throw new ToolError(code);
    }
  }
  async function verify(connection: Connection, context: TaskContext) {
    checkRestriction(connection);
    connection.state = { kind: 'unverified' };
    const generation = connection.generation;
    try {
      if (connection.tool.target.protocol === 'utcp' && !connection.tool.target.manual) await connection.provider!.compare();
      else await observe(context, 'tool', connection.tool.target.protocol === 'utcp' ? 'read_manual' : 'list_tools', providerReason(connection), () => connection.provider!.compare());
      checkRestriction(connection);
      if (connection.generation !== generation) fail('admission_changed');
      connection.comparedAt = now();
      connection.comparedGeneration = generation;
      connection.state = { kind: 'usable' };
    } catch (error) {
      connection.comparedAt = -Infinity;
      const code = safeCode(error, 'metadata_unavailable');
      if (code === 'definition_mismatch') restrict(connection.tool.id, connection.tool.version, code, connection);
      throw new ToolError(code);
    }
  }
  const runtime = {
    async task<T>(callerInput: Caller, taskId: string, body: (task: Task) => Promise<T>): Promise<T> {
      assertOpen();
      if (!callerInput.id || !callerInput.policyContext || !callerInput.credentialContext || !taskId) fail('unauthorized');
      const caller = deepFreeze(structuredClone(callerInput));
      const context = deepFreeze({ caller, taskId });
      let active = true;
      const selected = new Map<string, Connection>();
      function assertActive() { assertOpen(); if (!active) fail('task_ended'); }
      async function permitted(candidate: Candidate) {
        try { return await options.canSelect(context, deepFreeze(structuredClone(candidate))) === true; }
        catch { return false; }
      }
      const task: Task = {
        async search(query) {
          assertActive();
          if (typeof query !== 'string' || query.length > 2000) fail('invalid_arguments');
          try {
            const session = await discoveryFor(caller);
            for (let attempt = 0; attempt < 3; attempt++) {
              let catalog = session.catalog;
              if (!catalog || !fresh(catalog.approvedAt)) {
                session.searching ??= (async () => {
                  const generation = session.generation;
                  // search_tools returns the complete visible catalog; ranking stays local.
                  const reason = catalog ? 'catalog_expired' : session.generation ? 'catalog_invalidated' : 'catalog_initial';
                  const candidates = await observe(context, 'mcp', 'search_tools', reason, () => session.discovery!.search(''));
                  rejectSecrets(candidates);
                  assertOpen();
                  if (generation !== session.generation) return undefined;
                  for (const connection of session.connections.values()) {
                    const candidate = candidates.find(item => item.id === connection.tool.id && item.version === connection.tool.version);
                    if (!candidate) connection.approvedAt = -Infinity;
                    else if (canonical(candidate) !== canonical(publicCandidate(connection.tool))) {
                      restrict(connection.tool.id, connection.tool.version, 'definition_mismatch', connection);
                    }
                  }
                  const loaded = { candidates: deepFreeze(candidates), approvedAt: now(), generation };
                  session.catalog = loaded;
                  return loaded;
                })();
                const loading = session.searching;
                try { catalog = await loading; }
                finally { if (session.searching === loading) session.searching = undefined; }
              }
              assertActive();
              if (!catalog) continue;
              const allowed: Candidate[] = [];
              for (const candidate of rankCandidates(catalog.candidates, query)) {
                const key = canonical([candidate.id, candidate.version]);
                const connection = session.connections.get(key);
                if (!retirements.has(key) && connection?.state.kind !== 'blocked' && await permitted(candidate)) {
                  rejectSecrets(candidate); allowed.push(candidate);
                }
              }
              assertActive();
              if (catalog !== session.catalog || catalog.generation !== session.generation || !fresh(catalog.approvedAt)) continue;
              return deepFreeze(allowed);
            }
            return fail('admission_changed');
          } catch (error) { throw new ToolError(safeCode(error, 'approval_unavailable')); }
        },
        async select(id, version) {
          assertActive();
          const session = await discoveryFor(caller);
          const key = canonical([id, version]);
          if (retirements.has(key)) fail('retired');
          let connection = session.connections.get(key);
          let executionReason: RuntimeActivityReason = !connection ? 'execute_prepared'
            : freshApproval(connection) && freshProvider(connection) ? 'execute_cached' : 'execute_revalidated';
          if (connection?.state.kind === 'blocked') fail(connection.state.code);
          try {
            const generation = session.generation;
            if (connection) {
              checkRestriction(connection);
              if (!await permitted(publicCandidate(connection.tool))) fail('denied');
            }
            if (!connection || !freshApproval(connection)) {
              const prepared = await observe(context, 'mcp', 'prepare_tool', approvalReason(connection), () => session.discovery!.prepare(id, version));
              const approvedAt = now();
              if (prepared.principal !== caller.id) fail('unauthorized');
              const tool = deepFreeze(parseCatalog({ revision: prepared.revision, tools: [prepared.tool] }).tools[0]!);
              if (!await permitted(publicCandidate(tool))) fail('denied');
              if (mismatches.has(fingerprint(tool))) fail('definition_mismatch');
              assertActive();
              connection = session.connections.get(key);
              if (connection) checkRestriction(connection);
              if (!connection) {
                connection = { tool, state: { kind: 'unverified' }, approvedAt, comparedAt: -Infinity,
                  generation: 0, comparedGeneration: -1, secret: '', provider: undefined, initializing: Promise.resolve() };
                session.connections.set(key, connection);
              } else {
                if (canonical(tool) !== canonical(connection.tool)) fail('definition_mismatch');
                connection.approvedAt = approvedAt;
              }
            }
            await ensureCredential(connection);
            if (!freshProvider(connection)) await verify(connection, context);
            if (generation !== session.generation) connection.approvedAt = -Infinity;
            rejectSecrets(connection.tool.definition);
            assertActive();
            checkRestriction(connection);
            selected.set(key, connection);
            const bound = connection;
            return Object.freeze({ id, version, definition: deepFreeze(structuredClone(connection.tool.definition)),
              call: async (input: unknown) => {
                assertActive();
                if (selected.get(key) !== bound) fail('denied');
                let args: JsonObject;
                try {
                  const cloned: unknown = structuredClone(input);
                  if (!validator(bound.tool.definition.inputSchema)(cloned)) fail('invalid_arguments');
                  args = deepFreeze(cloned as JsonObject);
                } catch { return fail('invalid_arguments'); }
                for (let attempt = 0; attempt < 3; attempt++) {
                  assertActive();
                  checkRestriction(bound);
                  if (!await permitted(publicCandidate(bound.tool))) fail('denied');
                  if (!freshApproval(bound)) { executionReason = 'execute_revalidated'; await approve(session, bound, context); }
                  const secret = await ensureCredential(bound);
                  if (!freshProvider(bound)) { executionReason = 'execute_revalidated'; await verify(bound, context); }
                  if (bound.secret !== secret) continue;
                  const provider = bound.provider!;
                  const generation = bound.generation;
                  let authorized = false;
                  try { authorized = await options.authorize(context, bound.tool, args) === true; } catch { fail('denied'); }
                  if (!authorized) fail('denied');
                  if (!await permitted(publicCandidate(bound.tool))) fail('denied');
                  assertActive();
                  checkRestriction(bound);
                  if (!freshApproval(bound) || !freshProvider(bound) || bound.secret !== secret || bound.provider !== provider || bound.generation !== generation) continue;
                  const secretsAtDispatch = [...knownSecrets];
                  try {
                    const reason = executionReason;
                    executionReason = 'execute_cached';
                    return await observe(context, 'tool', bound.tool.definition.name, reason, async () => {
                      const result = await provider.call(args);
                      if (!validator(bound.tool.definition.outputSchema)(result)) fail('invalid_result');
                      rejectSecrets(result, secretsAtDispatch);
                      return result as JsonObject;
                    });
                  } catch (error) { throw new ToolError(safeCode(error, 'provider_unavailable')); }
                }
                return fail('admission_changed');
              },
            } satisfies SelectedTool);
          } catch (error) {
            const code = safeCode(error, 'approval_unavailable');
            if (['retired', 'not_found', 'definition_mismatch'].includes(code)) restrict(id, version, code, connection);
            throw new ToolError(code);
          }
        },
      };
      async function ensureCredential(connection: Connection) {
        let secret: string | undefined;
        const anonymous = connection.tool.target.protocol === 'utcp' && connection.tool.credential.authentication?.type === 'none';
        try { secret = anonymous ? '' : await options.credentials(context, connection.tool); } catch { fail('setup_required'); }
        assertActive();
        if (secret === undefined || !anonymous && !secret) fail('setup_required');
        if (secret) knownSecrets.add(secret);
        const previous = connection.initializing;
        let release!: () => void;
        connection.initializing = new Promise<void>(resolve => { release = resolve; });
        await previous;
        try {
          assertActive();
          checkRestriction(connection);
          if (connection.secret !== secret || !connection.provider) {
            const old = connection.provider;
            connection.provider = undefined;
            connection.generation++;
            connection.comparedAt = -Infinity;
            await old?.close().catch(() => {});
            assertActive();
            const provider = await trackOpen(openProvider(connection.tool, secret, () => {
              connection.generation++;
              connection.comparedAt = -Infinity;
            }, options.limits));
            if (closed || connection.state.kind === 'blocked') {
              await provider.close().catch(() => {});
              assertOpen();
              checkRestriction(connection);
            }
            connection.provider = provider;
            connection.secret = secret;
          }
        } finally { release(); }
        return secret;
      }
      try { return await body(task); } finally { active = false; selected.clear(); }
    },
    async reconnectDiscovery(callerInput: Caller) {
      const caller = deepFreeze(structuredClone(callerInput));
      const key = canonical(caller);
      const old = sessions.get(key);
      if (old) {
        old.generation++;
        old.catalog = undefined;
        for (const connection of old.connections.values()) connection.approvedAt = -Infinity;
        await old.discovery?.close().catch(() => {});
        old.discovery = undefined;
      }
      const session = await discoveryFor(caller);
      for (const connection of session.connections.values()) await approve(session, connection, { caller, taskId: 'reconnect' });
    },
    async reconnectProviders(callerInput: Caller) {
      const session = sessions.get(canonical(callerInput));
      if (!session) return;
      for (const connection of session.connections.values()) {
        connection.generation++;
        connection.comparedAt = -Infinity;
        await connection.provider?.close().catch(() => {});
        connection.provider = undefined;
      }
    },
    async close() {
      closed = true;
      await Promise.allSettled([...pendingOpens, ...[...sessions.values()].flatMap(session => [session.opening, ...[...session.connections.values()].map(connection => connection.initializing)])]);
      await Promise.all([...sessions.values()].flatMap(session => [
        session.discovery?.close().catch(() => {}),
        ...[...session.connections.values()].map(connection => connection.provider?.close().catch(() => {})),
      ]));
      sessions.clear();
      knownSecrets.clear();
      retirements.clear();
      mismatches.clear();
    },
  };
  function approvalReason(connection?: Connection): RuntimeActivityReason {
    return !connection ? 'tool_initial' : Number.isFinite(connection.approvedAt) ? 'approval_expired' : 'approval_invalidated';
  }
  function providerReason(connection: Connection): RuntimeActivityReason {
    return connection.comparedGeneration < 0 ? 'provider_initial'
      : !Number.isFinite(connection.comparedAt) || connection.comparedGeneration !== connection.generation ? 'provider_invalidated' : 'provider_expired';
  }
  function fresh(approvedAt: number) { const age = now() - approvedAt; return age >= 0 && age < freshnessMs; }
  function freshApproval(connection: Connection) { return fresh(connection.approvedAt); }
  function freshProvider(connection: Connection) {
    const age = now() - connection.comparedAt;
    return connection.state.kind === 'usable' && age >= 0 && age < freshnessMs && connection.comparedGeneration === connection.generation;
  }
  return runtime;
}
export type Runtime = ReturnType<typeof createRuntime>;
