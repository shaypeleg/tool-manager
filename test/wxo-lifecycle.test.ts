import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { planCleanup, verifyActive, recordDeployment, finishDeployment } = await import(new URL('../deploy/wxo/lifecycle.mjs', import.meta.url).href);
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
