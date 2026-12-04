import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const agentId = '3b798854-1584-4f16-a88c-902ba4986acc';
const agent = 'tool_manager_billing_demo';
const serviceKey = 'fixture-service-id-key';

async function runLauncher(overrides: NodeJS.ProcessEnv = {}, args: string[] = []) {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-wxo-start-'));
  const log = join(directory, 'calls');
  try {
    for (const path of ['scripts', 'deploy/wxo', 'bin']) await mkdir(join(directory, path), { recursive: true });
    for (const path of ['deploy/wxo/start.sh', 'deploy/wxo/activate.mjs', 'scripts/start-podman.sh', 'deploy/wxo/import.sh',
      'deploy/wxo/billing_agent.yaml', 'deploy/wxo/billing_tools.py']) {
      await copyFile(join(repo, path), join(directory, path));
    }
    await symlink(join(repo, 'web'), join(directory, 'web'), 'dir');
    await writeFile(join(directory, 'deploy/wxo/import-mcp.sh'), '#!/bin/sh\necho "import-mcp $*" >> "$TEST_LOG"\n');
    await writeFile(join(directory, '.env'), [
      'TOOL_MANAGER_WATSONX_URL=https://wxo.example.test/instances/demo',
      `TOOL_MANAGER_WATSONX_API_KEY=${serviceKey}`,
      `TOOL_MANAGER_WATSONX_AGENT_ID=${agentId}`,
      'TOOL_MANAGER_WATSONX_ADK_ENVIRONMENT=demo-env',
    ].join('\n'));
    await writeFile(join(directory, 'bin/uname'), '#!/bin/sh\necho Darwin\n', { mode: 0o700 });
    await writeFile(join(directory, 'bin/podman'), `#!/bin/sh
printf '%s\n' "podman $*" >> "$TEST_LOG"
case "$1 $2" in
  'machine inspect') echo stopped ;;
  'machine start'|'compose up'|'compose --profile') exit 0 ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
    await writeFile(join(directory, 'bin/orchestrate'), `#!/bin/sh
printf '%s\n' "orchestrate $*" >> "$TEST_LOG"
case "$1 $2" in
  'env activate')
    test "$#" = 3 && test -z "\${TOOL_MANAGER_WATSONX_API_KEY:-}" || exit 2
    IFS= read -r key && test "$key" = '${serviceKey}' || exit 2
    if [ "\${TEST_FAIL_ACTIVATE:-}" ]; then echo 'Error activating environment' >&2
    else echo "Environment '$3' is now active"
    fi ;;
  'agents list')
    printf '{"native":[{"name":"${agent}","id":"%s"}]}\n' "\${TEST_REMOTE_AGENT_ID:-${agentId}}" ;;
  'tools import') test -f "$6" || exit 2; exit "\${TEST_IMPORT_STATUS:-0}" ;;
  'agents import') test -f "$4" ;;
  'agents deploy')
    if [ "\${TEST_FAIL_DEPLOY:-}" ]; then echo 'Error deploying agent' >&2
    else echo 'Successfully deployed agent ${agent}'
    fi ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
    const result = spawnSync('bash', [join(directory, 'deploy/wxo/start.sh'), ...args], {
      cwd: tmpdir(), encoding: 'utf8',
      env: { PATH: `${join(directory, 'bin')}:${process.env.PATH}`, TEST_LOG: log, ...overrides },
    });
    const calls = (await readFile(log, 'utf8')).trim().replaceAll(`${directory}/`, '').split('\n');
    assert.ok(!`${result.stdout}${result.stderr}${calls.join('\n')}`.includes(serviceKey));
    return { result, calls };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

const activation = 'orchestrate env activate demo-env';
const list = 'orchestrate agents list --kind native --verbose';
const tools = 'orchestrate tools import -k python -f deploy/wxo/billing_tools.py';
const importAgent = 'orchestrate agents import -f deploy/wxo/billing_agent.yaml';
const deploy = `orchestrate agents deploy --name ${agent}`;

test('WxO launcher verifies the existing agent, deploys updates, and starts Podman in order', async () => {
  const { result, calls } = await runLauncher();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, [activation, list, tools, importAgent, deploy,
    'podman machine inspect --format {{.State}}', 'podman machine start',
    'podman compose --profile local-mcp stop mcp', 'podman compose up --build --force-recreate --detach web']);
  assert.match(result.stdout, /http:\/\/127\.0\.0\.1:8080\//);
});

test('WxO launcher passes the explicit local MCP mode to Podman', async () => {
  const { result, calls } = await runLauncher({}, ['--mcp', 'local']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, [activation, list, tools, importAgent, deploy,
    'podman machine inspect --format {{.State}}', 'podman machine start',
    'podman compose --profile local-mcp up --build --force-recreate --detach web mcp']);
});

test('WxO launcher refreshes the configured hosted MCP draft in default remote mode', async () => {
  const { result, calls } = await runLauncher({ TOOL_MANAGER_WATSONX_MCP_AGENT_ID: agentId });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, ['import-mcp demo-env', 'podman machine inspect --format {{.State}}', 'podman machine start',
    'podman compose --profile local-mcp stop mcp', 'podman compose up --build --force-recreate --detach web']);
});

test('WxO launcher stops before writes for an activation failure or mismatched agent', async () => {
  const failedActivation = await runLauncher({ TEST_FAIL_ACTIVATE: '1' }, ['other-profile']);
  assert.equal(failedActivation.result.status, 1);
  assert.deepEqual(failedActivation.calls, ['orchestrate env activate other-profile']);
  const wrongAgent = await runLauncher({ TEST_REMOTE_AGENT_ID: 'wrong-id' });
  assert.equal(wrongAgent.result.status, 1);
  assert.deepEqual(wrongAgent.calls, [activation, list]);
});

test('WxO launcher keeps local chat running if the tool import or Live deployment fails', async () => {
  const failedImport = await runLauncher({ TEST_IMPORT_STATUS: '4' });
  assert.equal(failedImport.result.status, 4);
  assert.deepEqual(failedImport.calls, [activation, list, tools]);
  const failedDeploy = await runLauncher({ TEST_FAIL_DEPLOY: '1' });
  assert.equal(failedDeploy.result.status, 1);
  assert.deepEqual(failedDeploy.calls, [activation, list, tools, importAgent, deploy]);
});
