import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { generateText, jsonSchema, tool } from 'ai';
import { createWatsonxOrchestrateModel } from '../../examples/watsonx-orchestrate-provider.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const stateFile = resolve(root, '.local/wxo-deployment.json');
const descriptions = new Set(['Tool Manager synthetic billing discovery and execution', 'Tool Manager approved tool discovery']);
const toolkitName = /^tool_manager_billing_mcp(?:_[a-f0-9]{16})?$/;
const agentNames = new Set(['tool_manager_billing_demo', 'tool_manager_billing_mcp_demo']);
const agentDescriptions = new Set([
  'Answers questions about the synthetic Tool Manager billing fixtures.',
  'Answers synthetic billing questions using the Tool Manager MCP server hosted by WxO.',
]);
const ids = values => {
  if (!Array.isArray(values)) throw new Error('Incomplete WxO tool references.');
  const result = values.map(value => typeof value === 'string' ? value : value?.tool_id ?? value?.id);
  if (result.some(value => typeof value !== 'string' || !value)) throw new Error('Incomplete WxO tool identifiers.');
  return result.sort();
};
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
function strings(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}
function snapshot(value) {
  if (!value || !Array.isArray(value.agents) || !Array.isArray(value.releases) || !Array.isArray(value.toolkits)
    || value.agents.some(agent => !agent.id || !agent.name || !Array.isArray(agent.tools) || !Array.isArray(agent.collaborators))
    || value.releases.some(agent => !agent.id || !agent.name || !Array.isArray(agent.tools) || !Array.isArray(agent.collaborators))
    || value.toolkits.some(toolkit => !toolkit.id || !toolkit.name || !Array.isArray(toolkit.tools))) throw new Error('Incomplete WxO inventory; cleanup stopped.');
  return value;
}
export function verifyActive(value, selected) {
  const data = snapshot(value);
  if (selected.agent !== 'tool_manager_billing_mcp_demo' || !toolkitName.test(selected.toolkit)) throw new Error('Unrecognized project deployment.');
  if (selected.environmentUrl && selected.environmentUrl !== data.environmentUrl) throw new Error('The staged deployment belongs to a different WxO instance.');
  const agents = data.agents.filter(agent => agent.name === selected.agent);
  const toolkits = data.toolkits.filter(toolkit => toolkit.name === selected.toolkit);
  if (agents.length !== 1 || toolkits.length !== 1 || !descriptions.has(toolkits[0].description)) throw new Error('Replacement agent/toolkit could not be uniquely verified.');
  const agent = agents[0];
  const toolkit = toolkits[0];
  if (selected.agentId && selected.agentId !== agent.id || selected.toolkitId && selected.toolkitId !== toolkit.id) throw new Error('The active deployment identity changed; cleanup stopped.');
  const tools = ids(toolkit.tools);
  if (tools.length !== 3 || !same(ids(agent.tools), tools) || agent.llm !== selected.model) throw new Error('The replacement draft does not reference the expected toolkit and model.');
  const live = data.releases.filter(release => release.id === agent.id && release.environment === 'live');
  if (live.length !== 1 || !same(ids(live[0].tools), tools) || live[0].llm !== selected.model) throw new Error('The replacement has not been verified in Live; old resources retained.');
  return { agent, toolkit };
}
export function planCleanup(value, selected) {
  const data = snapshot(value);
  const active = verifyActive(data, selected);
  const references = [...data.agents, ...data.releases];
  const agents = data.agents.filter(agent => agent.id !== active.agent.id && agent.kind === 'native' && agentNames.has(agent.name)
    && !data.releases.some(release => release.id === agent.id && release.environment !== 'live')
    && agentDescriptions.has(agent.description) && !references.some(other => other.id !== agent.id
      && strings([other.collaborators, other.points_to, other.plugins]).some(ref => ref === agent.id || ref === agent.name)));
  // Keep resources referenced by any draft or published agent. Agent removal is
  // verified first; a fresh inventory is then used before toolkit removal.
  const toolkits = data.toolkits.filter(toolkit => toolkit.id !== active.toolkit.id && toolkitName.test(toolkit.name)
    && descriptions.has(toolkit.description) && !references.some(agent => {
      const used = strings([agent.tools, agent.toolkits, agent.plugins]);
      return used.some(ref => ref === toolkit.id || ref === toolkit.name || ref.startsWith(`${toolkit.name}:`) || ids(toolkit.tools).includes(ref));
    }));
  return { active, agents, toolkits };
}
function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: root, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'], ...options });
}
export function inventory(env = process.env) {
  const executable = run('which', ['orchestrate']).trim();
  // The installed ADK's interpreter carries its authenticated client libraries.
  return readFile(executable, 'utf8').then(script => {
    const shebang = script.split('\n')[0].replace(/^#!/, '').trim().split(/\s+/);
    if (!shebang[0]?.startsWith('/')) throw new Error('Could not locate the ADK Python interpreter.');
    const data = snapshot(JSON.parse(run(shebang[0], [...shebang.slice(1), join(root, 'deploy/wxo/inventory.py')])));
    if (data.environmentUrl.replace(/\/+$/, '') !== env.TOOL_MANAGER_WATSONX_URL?.replace(/\/+$/, '')) throw new Error('The active ADK profile differs from the app instance.');
    return data;
  });
}
export async function prepareToolkit(bundle, name, dependencies = {}) {
  if (!/^tool_manager_billing_mcp_[a-f0-9]{16}$/.test(name)) throw new Error('Invalid project toolkit name.');
  const action = dependencies.action ?? ((command, args) => run(command, args));
  const pause = dependencies.pause ?? delay;
  const report = dependencies.report ?? (message => console.log(message));
  const adk = dependencies.adk ?? (async (command, ...args) => {
    const executable = run('which', ['orchestrate']).trim();
    const script = await readFile(executable, 'utf8');
    const interpreter = script.split('\n')[0].replace(/^#!/, '').trim().split(/\s+/);
    if (!interpreter[0]?.startsWith('/')) throw new Error('Could not locate the ADK Python interpreter.');
    return run(interpreter[0], [...interpreter.slice(1), join(root, 'deploy/wxo/toolkit.py'), command, name, ...args]);
  });
  const inspect = dependencies.inspect ?? (async () => JSON.parse(await adk('inspect')));
  const upload = dependencies.upload ?? (() => adk('upload', bundle));
  const expected = ['describe_tool', 'prepare_tool', 'search_tools'].map(tool => `${name}:${tool}`).sort();
  for (let attempt = 0; attempt < 10; attempt++) {
    const data = await inspect();
    const toolkit = data?.toolkit;
    if (!data || !Array.isArray(data.tools) || toolkit && (toolkit.name !== name || !toolkit.id
      || toolkit.description !== 'Tool Manager synthetic billing discovery and execution' || !Array.isArray(toolkit.tools))) {
      throw new Error('The existing WxO toolkit does not match the project toolkit.');
    }
    if (toolkit && same(ids(toolkit.tools), data.tools.map(tool => tool.id).sort())
      && same(data.tools.map(tool => tool.name).sort(), expected)) {
      report(`WxO toolkit ${name} is ready with all 3 registered tools.`);
      return;
    }
    if (attempt === 9) break;
    try {
      if (!toolkit) {
        await action('orchestrate', ['toolkits', 'add', '--kind', 'mcp', '--name', name,
          '--description', 'Tool Manager synthetic billing discovery and execution', '--package-root', bundle,
          '--language', 'node', '--command', '["node", "scripts/wxo-mcp.js"]', '--tools', 'search_tools,describe_tool,prepare_tool']);
      } else if (toolkit.tools.length === 0) {
        report(`Resuming incomplete WxO toolkit upload for ${name}.`);
        await upload();
      }
    } catch (error) {
      const detail = `${error.stderr ?? ''}${error.stdout ?? ''}`;
      if (error.status !== 75 && !detail.includes('We are configuring your tool in the background')) throw error;
      report('WxO is configuring the MCP runtime in the background; waiting before retrying.');
    }
    report(`Waiting 20 seconds for WxO toolkit readiness (${attempt + 1}/10).`);
    await pause(20_000);
  }
  throw new Error('WxO toolkit is not ready: all 3 discovery tools must be registered. Retry ./start-wxo.sh after provisioning completes. Existing resources retained.');
}
export async function checkModel(env = process.env) {
  const model = createWatsonxOrchestrateModel({ instanceURL: env.TOOL_MANAGER_WATSONX_URL, apiKey: env.TOOL_MANAGER_WATSONX_API_KEY,
    modelId: env.TOOL_MANAGER_WATSONX_MODEL });
  const messages = [{ role: 'user', content: 'Call connection_probe exactly once to check readiness. After receiving its result, reply with ready without further calls.' }];
  const tools = { connection_probe: tool({ description: 'Return a local readiness result without accessing a service.',
    inputSchema: jsonSchema({ type: 'object', properties: {}, additionalProperties: false }), execute: async () => ({ ready: true }) }) };
  const first = await generateText({ model, messages, tools, maxRetries: 0 });
  if (first.toolCalls.length !== 1 || first.toolCalls[0].toolName !== 'connection_probe') throw new Error('WxO model tool calling verification failed.');
  const reply = await generateText({ model, messages: [...messages, ...first.response.messages], tools, maxRetries: 0 });
  if (reply.toolCalls.length || !reply.text.trim()) throw new Error('WxO model tool result verification failed.');
}
async function atomicJSON(file, value) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  try { await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 }); await rename(temporary, file); }
  finally { await rm(temporary, { force: true }); }
}
export async function updateEnvironment(file, changes) {
  let content = await readFile(file, 'utf8');
  for (const [name, value] of Object.entries(changes)) {
    if (!/^[A-Z_]+$/.test(name) || !/^[A-Za-z0-9_.-]+$/.test(value)) throw new Error('Invalid deployment pointer.');
    const expression = new RegExp(`^${name}=.*$`, 'gm');
    const matches = content.match(expression) ?? [];
    if (matches.length > 1) throw new Error('Duplicate deployment pointers in .env; cutover stopped.');
    content = matches.length ? content.replace(expression, `${name}=${value}`) : `${content.replace(/\n?$/, '\n')}${name}=${value}\n`;
  }
  const temporary = `${file}.${process.pid}.tmp`;
  try { await writeFile(temporary, content, { mode: 0o600 }); await rename(temporary, file); }
  finally { await rm(temporary, { force: true }); }
}
export async function recordDeployment(selected, dependencies = {}) {
  const data = await (dependencies.inventory ?? inventory)();
  const { agent, toolkit } = verifyActive(data, selected);
  await updateEnvironment(dependencies.envFile ?? join(root, '.env'), {
    TOOL_MANAGER_WATSONX_MCP_AGENT_ID: agent.id, TOOL_MANAGER_WATSONX_AGENT_ID: agent.id,
    TOOL_MANAGER_WATSONX_MCP_TOOLKIT: toolkit.name,
  });
  await atomicJSON(dependencies.stateFile ?? stateFile, { ...selected, environmentUrl: data.environmentUrl,
    agentId: agent.id, toolkitId: toolkit.id, phase: 'deployed' });
  return { agent, toolkit };
}
export async function finishDeployment(dependencies = {}) {
  const file = dependencies.stateFile ?? stateFile;
  const selected = JSON.parse(await readFile(file, 'utf8'));
  const getInventory = dependencies.inventory ?? inventory;
  const action = dependencies.action ?? ((command, args) => run(command, args));
  const checkApp = dependencies.checkApp ?? (async () => {
    const origin = `http://127.0.0.1:${Number(process.env.TOOL_MANAGER_WEB_PORT || 8080)}`;
    let status;
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        const response = await fetch(`${origin}/api/status`, { signal: AbortSignal.timeout(1000) });
        if (response.ok) { status = await response.json(); break; }
      } catch { /* The container may still be starting its local services. */ }
      await delay(1000);
    }
    if (status?.mode !== 'watsonx' || status.model !== selected.model) throw new Error('The running app has not switched to the expected model configuration.');
    const response = await fetch(`${origin}/api/chat`, { method: 'POST', signal: AbortSignal.timeout(70_000),
      headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'Reply with ready without calling a billing tool.' }) });
    const reply = await response.json();
    if (!response.ok || typeof reply.answer !== 'string' || !reply.answer.trim()) throw new Error('App LLM verification failed; old WxO resources retained.');
  });
  let data = await getInventory();
  verifyActive(data, selected);
  await checkApp();
  // No destructive action can occur before both Live and the running app pass.
  await atomicJSON(file, { ...selected, phase: 'active' });
  const removed = [];
  for (const candidate of planCleanup(data, selected).agents) {
    data = await getInventory();
    if (!planCleanup(data, selected).agents.some(agent => agent.id === candidate.id)) continue;
    if (data.releases.some(release => release.id === candidate.id && release.environment === 'live')) {
      await action('orchestrate', ['agents', 'undeploy', '--name', candidate.name]);
      data = await getInventory();
      if (data.releases.some(release => release.id === candidate.id)) throw new Error('Old agent is still published; cleanup stopped.');
    }
    if (!planCleanup(data, selected).agents.some(agent => agent.id === candidate.id)) continue;
    await action('orchestrate', ['agents', 'remove', '--name', candidate.name, '--kind', candidate.kind]);
    data = await getInventory();
    if (data.agents.some(agent => agent.id === candidate.id)) throw new Error('Agent removal was not confirmed; cleanup stopped.');
    removed.push(candidate.name);
  }
  data = await getInventory();
  for (const candidate of planCleanup(data, selected).toolkits) {
    data = await getInventory();
    if (!planCleanup(data, selected).toolkits.some(toolkit => toolkit.id === candidate.id)) continue;
    await action('orchestrate', ['toolkits', 'remove', '--name', candidate.name]);
    data = await getInventory();
    if (data.toolkits.some(toolkit => toolkit.id === candidate.id)) throw new Error('Toolkit removal was not confirmed; cleanup stopped.');
    removed.push(candidate.name);
  }
  await atomicJSON(file, { ...selected, phase: 'active', removed });
  return removed;
}
async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'check-model') { await checkModel(); console.log('WxO model connection verified.'); }
  else if (command === 'prepare-toolkit' && args.length === 2) await prepareToolkit(args[0], args[1]);
  else if (command === 'record' && args.length === 2) {
    await recordDeployment({ agent: args[0], toolkit: args[1], model: process.env.TOOL_MANAGER_WATSONX_MODEL });
    console.log('Replacement verified in Live. Old resources retained until app cutover passes.');
  } else if (command === 'finish') {
    const removed = await finishDeployment();
    console.log(`WxO cutover verified. Decommissioned ${removed.length} unused project resources${removed.length ? ': ' + removed.join(', ') : '.'}`);
  } else throw new Error('Usage: lifecycle.mjs check-model | prepare-toolkit BUNDLE TOOLKIT | record AGENT TOOLKIT | finish');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); }
  catch (error) {
    const safe = /^(?:watsonx_[a-z_]+)$/.test(error.code ?? '') ? error.code : error instanceof Error && !error.stdout && !error.stderr ? error.message : 'WxO lifecycle action failed; old resources retained.';
    console.error(safe); process.exitCode = 1;
  }
}
