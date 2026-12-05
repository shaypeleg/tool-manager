import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { planCleanup, verifyActive, recordDeployment, finishDeployment, prepareToolkit } = await import(new URL('../deploy/wxo/lifecycle.mjs', import.meta.url).href);
const model = 'groq/openai/gpt-oss-120b';
const active = { agent: 'tool_manager_billing_mcp_demo', toolkit: 'tool_manager_billing_mcp_aaaaaaaaaaaaaaaa', model };
function fixture() {
  const agent = { id: 'active-agent', name: active.agent, kind: 'native', description: 'Answers synthetic billing questions using the Tool Manager MCP server hosted by WxO.',
    tools: ['s1', 'd1', 'p1'], collaborators: [], llm: model };
  const old = { id: 'old-agent', name: 'tool_manager_billing_demo', kind: 'native', description: 'Answers questions about the synthetic Tool Manager billing fixtures.',
    tools: ['python-tool'], collaborators: [], llm: model };
  const toolkit = (id: string, name: string, tools: string[]) => ({ id, name, tools, description: 'Tool Manager synthetic billing discovery and execution' });
  return { environmentUrl: 'https://wxo.example.test/instance', agents: [agent, old],
    releases: [{ ...agent, environment: 'live', tools: agent.tools.map(tool_id => ({ tool_id })) }, { ...old, environment: 'live', tools: [{ tool_id: 'python-tool' }] }],
    toolkits: [toolkit('active-kit', active.toolkit, agent.tools), toolkit('old-kit', 'tool_manager_billing_mcp_bbbbbbbbbbbbbbbb', ['s0', 'd0', 'r0']),
      toolkit('base-kit', 'tool_manager_billing_mcp', ['sb', 'db', 'rb'])] };
}
async function workspace(body: (path: string) => Promise<void>) {
  const path = await mkdtemp(join(tmpdir(), 'wxo-lifecycle-'));
  try { await body(path); } finally { await rm(path, { recursive: true, force: true }); }
}

test('cleanup selects only owned superseded resources after the new pair is published', () => {
  const plan = planCleanup(fixture(), active);
  assert.deepEqual(plan.agents.map((agent: any) => agent.id), ['old-agent']);
  assert.deepEqual(plan.toolkits.map((kit: any) => kit.id), ['old-kit', 'base-kit']);
  const data = fixture(); data.releases = data.releases.filter(agent => agent.id !== 'active-agent');
  assert.throws(() => planCleanup(data, active), /verified in Live/);
});

test('draft and published references protect shared toolkits and collaborating agents', () => {
  for (const published of [false, true]) {
    const data: any = fixture();
    const other = { id: 'other', name: 'unrelated-agent', tools: [{ tool_id: 's0' }], collaborators: ['old-agent'] };
    if (published) data.releases.push({ ...other, environment: 'live' }); else data.agents.push(other);
    const plan = planCleanup(data, active);
    assert.equal(plan.agents.length, 0);
    assert.equal(plan.toolkits.some((kit: any) => kit.id === 'old-kit'), false);
  }
  const data = fixture(); data.toolkits[1]!.description = 'Another project owns this';
  assert.equal(planCleanup(data, active).toolkits.some((kit: any) => kit.id === 'old-kit'), false);
});

test('incomplete, stale, mismatched model and wrong-instance inventory cannot trigger cleanup', () => {
  assert.throws(() => planCleanup({ agents: [] }, active), /Incomplete/);
  const data = fixture(); data.agents[0]!.tools = ['unexpected'];
  assert.throws(() => verifyActive(data, active), /expected toolkit/);
  assert.throws(() => verifyActive(fixture(), { ...active, model: 'wrong-model' }), /model/);
  assert.throws(() => verifyActive(fixture(), { ...active, agentId: 'different' }), /identity changed/);
  assert.throws(() => verifyActive(fixture(), { ...active, environmentUrl: 'https://another.invalid' }), /different WxO instance/);
});

test('verified deployment atomically updates app pointers while preserving credentials and marks cleanup pending', async () => workspace(async path => {
  const envFile = join(path, '.env'); const stateFile = join(path, 'deployment.json');
  await writeFile(envFile, '# Keep this comment\nTOOL_MANAGER_WATSONX_API_KEY=fixture-private-key\nTOOL_MANAGER_WATSONX_AGENT_ID=old-agent\n');
  await recordDeployment(active, { inventory: async () => fixture(), envFile, stateFile });
  const env = await readFile(envFile, 'utf8');
  assert.match(env, /^TOOL_MANAGER_WATSONX_AGENT_ID=active-agent$/m);
  assert.match(env, /^TOOL_MANAGER_WATSONX_MCP_AGENT_ID=active-agent$/m);
  assert.match(env, /API_KEY=fixture-private-key/);
  assert.match(env, /# Keep this comment/);
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).phase, 'deployed');
}));

test('app verification failure preserves every old agent and toolkit', async () => workspace(async path => {
  const stateFile = join(path, 'deployment.json'); await writeFile(stateFile, JSON.stringify(active));
  const actions: unknown[] = [];
  await assert.rejects(finishDeployment({ stateFile, inventory: async () => fixture(), checkApp: async () => { throw new Error('model unavailable'); },
    action: async (...args: unknown[]) => { actions.push(args); } }), /model unavailable/);
  assert.equal(actions.length, 0);
}));

test('successful cutover verifies each undeploy/removal and then removes unreferenced toolkits', async () => workspace(async path => {
  const stateFile = join(path, 'deployment.json'); await writeFile(stateFile, JSON.stringify(active));
  const data: any = fixture(); const actions: string[] = [];
  const removed = await finishDeployment({ stateFile, inventory: async () => structuredClone(data),
    checkApp: async () => { actions.push('app verified'); }, action: async (_command: string, args: string[]) => {
      actions.push(args.slice(0, 2).join(' ')); const name = args[args.indexOf('--name') + 1];
      if (args[0] === 'agents' && args[1] === 'undeploy') data.releases = data.releases.filter((agent: any) => agent.name !== name);
      if (args[0] === 'agents' && args[1] === 'remove') data.agents = data.agents.filter((agent: any) => agent.name !== name);
      if (args[0] === 'toolkits') data.toolkits = data.toolkits.filter((kit: any) => kit.name !== name);
    } });
  assert.deepEqual(actions, ['app verified', 'agents undeploy', 'agents remove', 'toolkits remove', 'toolkits remove']);
  assert.equal(removed.length, 3);
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).phase, 'active');
}));

test('a false-success deletion response stops cleanup and leaves toolkits untouched', async () => workspace(async path => {
  const stateFile = join(path, 'deployment.json'); await writeFile(stateFile, JSON.stringify(active));
  const actions: string[] = [];
  await assert.rejects(finishDeployment({ stateFile, inventory: async () => fixture(), checkApp: async () => {},
    action: async (_command: string, args: string[]) => { actions.push(args[0]!); } }), /still published/);
  assert.deepEqual(actions, ['agents']);
}));

test('custom published environments and duplicate env pointers are protected', async () => workspace(async path => {
  const data = fixture();
  data.releases.push({ ...data.releases[1]!, environment: 'production' });
  assert.equal(planCleanup(data, active).agents.length, 0);
  const envFile = join(path, '.env'); const stateFile = join(path, 'deployment.json');
  const original = 'TOOL_MANAGER_WATSONX_AGENT_ID=one\nTOOL_MANAGER_WATSONX_AGENT_ID=two\n';
  await writeFile(envFile, original);
  await assert.rejects(recordDeployment(active, { inventory: async () => fixture(), envFile, stateFile }), /Duplicate deployment pointers/);
  assert.equal(await readFile(envFile, 'utf8'), original);
}));

function toolkitSnapshot() {
  return { toolkit: { id: 'project-toolkit', name: active.toolkit, description: 'Tool Manager synthetic billing discovery and execution', tools: ['s1', 'd1', 'p1'] },
    tools: [{ id: 's1', name: `${active.toolkit}:search_tools` }, { id: 'd1', name: `${active.toolkit}:describe_tool` }, { id: 'p1', name: `${active.toolkit}:prepare_tool` }] };
}
function toolkitDependencies() {
  let data = toolkitSnapshot();
  const actions: string[] = [];
  return {
    get data() { return data; }, set data(value) { data = value; }, actions,
    inspect: async () => structuredClone(data),
    pause: async (ms: number) => { assert.equal(ms, 20_000); actions.push('wait'); },
    report: () => {},
    action: async (_command: string, args: string[]) => { actions.push(args.slice(0, 2).join(' ')); data = toolkitSnapshot(); },
    upload: async () => { actions.push('upload'); data = toolkitSnapshot(); },
  };
}

test('toolkit reuse requires all three exact registered tool names and matching toolkit references', async () => {
  const dependencies = toolkitDependencies();
  await prepareToolkit('/fixture/bundle', active.toolkit, dependencies);
  assert.equal(dependencies.actions.length, 0);
  dependencies.data.tools[0]!.name = 'another-toolkit:search_tools';
  await assert.rejects(prepareToolkit('/fixture/bundle', active.toolkit, dependencies), /not ready/);
  assert.equal(dependencies.actions.filter(action => action === 'wait').length, 9);
  assert.equal(dependencies.actions.includes('upload'), false, 'registered toolkits must not be overwritten');
});

test('a toolkit left empty by a failed package upload is resumed before agent import can continue', async () => {
  const dependencies = toolkitDependencies();
  dependencies.data.toolkit.tools = []; dependencies.data.tools = [];
  await prepareToolkit('/fixture/bundle', active.toolkit, dependencies);
  assert.deepEqual(dependencies.actions, ['upload', 'wait']);
});

test('WxO background provisioning failures are retried against the same toolkit without deleting it', async () => {
  const dependencies = toolkitDependencies();
  let created = false; let uploaded = false;
  await prepareToolkit('/fixture/bundle', active.toolkit, { ...dependencies,
    inspect: async () => !created ? { toolkit: null, tools: [] } : !uploaded
      ? { toolkit: { ...toolkitSnapshot().toolkit, tools: [] }, tools: [] } : toolkitSnapshot(),
    action: async (_command: string, args: string[]) => {
      assert.deepEqual(args.slice(0, 2), ['toolkits', 'add']);
      assert.equal(args[args.indexOf('--name') + 1], active.toolkit);
      created = true;
      throw Object.assign(new Error('upload failed'), { stderr: '424 We are configuring your tool in the background' });
    },
    upload: async () => { uploaded = true; },
  });
  assert.equal(created && uploaded, true);
  assert.deepEqual(dependencies.actions, ['wait', 'wait']);
});

test('resumed uploads retry the adapter provisioning status and fail clearly after the bounded wait', async () => {
  const dependencies = toolkitDependencies();
  dependencies.data.toolkit.tools = []; dependencies.data.tools = [];
  let uploads = 0;
  await assert.rejects(prepareToolkit('/fixture/bundle', active.toolkit, { ...dependencies, upload: async () => {
    uploads++; throw Object.assign(new Error('pending'), { status: 75 });
  } }), /not ready.*Retry/);
  assert.equal(uploads, 9);
  assert.equal(dependencies.actions.filter(action => action === 'wait').length, 9);
});

test('toolkit readiness fails closed on foreign metadata, mismatched IDs and ordinary import failures', async () => {
  const foreign = toolkitDependencies(); foreign.data.toolkit.description = 'Another project';
  await assert.rejects(prepareToolkit('/fixture/bundle', active.toolkit, foreign), /does not match/);
  assert.deepEqual(foreign.actions, []);
  const mismatched = toolkitDependencies(); mismatched.data.tools[0]!.id = 'wrong-tool-id';
  await assert.rejects(prepareToolkit('/fixture/bundle', active.toolkit, mismatched), /not ready/);
  const failure = new Error('permission denied');
  const dependencies = toolkitDependencies();
  await assert.rejects(prepareToolkit('/fixture/bundle', active.toolkit, { ...dependencies,
    inspect: async () => ({ toolkit: null, tools: [] }), action: async () => { throw failure; },
  }), error => error === failure);
  assert.deepEqual(dependencies.actions, []);
});
