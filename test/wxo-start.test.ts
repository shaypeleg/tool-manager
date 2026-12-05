import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
async function runLauncher(overrides: NodeJS.ProcessEnv = {}, args: string[] = []) {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-wxo-start-'));
  const log = join(directory, 'calls');
  try {
    for (const path of ['scripts', 'deploy/wxo', 'bin']) await mkdir(join(directory, path), { recursive: true });
    for (const path of ['deploy/wxo/start.sh', 'scripts/start-podman.sh']) await copyFile(join(repo, path), join(directory, path));
    await writeFile(join(directory, '.env'), 'TOOL_MANAGER_WATSONX_ADK_ENVIRONMENT=demo-env\n');
    await writeFile(join(directory, 'deploy/wxo/import-mcp.sh'), '#!/bin/sh\necho "import-mcp $*" >> "$TEST_LOG"\nexit "${TEST_IMPORT_STATUS:-0}"\n');
    await writeFile(join(directory, 'deploy/wxo/lifecycle.mjs'), `import { appendFileSync } from 'node:fs';
appendFileSync(process.env.TEST_LOG, 'lifecycle ' + process.argv.slice(2).join(' ') + '\\n');
process.exitCode = Number(process.env.TEST_FINISH_STATUS ?? 0);
`);
    await writeFile(join(directory, 'bin/uname'), '#!/bin/sh\necho Darwin\n', { mode: 0o700 });
    await writeFile(join(directory, 'bin/podman'), `#!/bin/sh
printf '%s\n' "podman $*" >> "$TEST_LOG"
case "$1 $2" in
  'machine inspect') echo stopped ;;
  'machine start') exit 0 ;;
  'compose up'|'compose --profile') exit "\${TEST_PODMAN_STATUS:-0}" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
    const result = spawnSync('bash', [join(directory, 'deploy/wxo/start.sh'), ...args], {
      cwd: tmpdir(), encoding: 'utf8', env: { PATH: `${join(directory, 'bin')}:${process.env.PATH}`, TEST_LOG: log, ...overrides },
    });
    const calls = (await readFile(log, 'utf8')).trim().split('\n');
    return { result, calls };
  } finally { await rm(directory, { recursive: true, force: true }); }
}
const machine = ['podman machine inspect --format {{.State}}', 'podman machine start'];
const remote = ['podman compose --profile local-mcp stop mcp', 'podman compose up --build --force-recreate --detach web'];

test('WxO launcher stages and publishes the replacement, recreates the app, then verifies cutover and cleans up', async () => {
  const { result, calls } = await runLauncher();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, ['import-mcp demo-env', ...machine, ...remote, 'lifecycle finish']);
  assert.match(result.stdout, /http:\/\/127\.0\.0\.1:8080\//);
});

test('WxO launcher honors the explicit ADK profile and local MCP mode', async () => {
  const { result, calls } = await runLauncher({}, ['other-profile', '--mcp', 'local']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, ['import-mcp other-profile', ...machine,
    'podman compose --profile local-mcp up --build --force-recreate --detach web mcp', 'lifecycle finish']);
});

test('failed staging leaves the running app untouched and never starts cleanup', async () => {
  const { result, calls } = await runLauncher({ TEST_IMPORT_STATUS: '4' });
  assert.equal(result.status, 4);
  assert.deepEqual(calls, ['import-mcp demo-env']);
});

test('failed app recreation prevents cleanup and a failed cutover check reaches the caller', async () => {
  const failedStart = await runLauncher({ TEST_PODMAN_STATUS: '3' });
  assert.equal(failedStart.result.status, 1);
  assert.ok(!failedStart.calls.includes('lifecycle finish'));
  const failedCheck = await runLauncher({ TEST_FINISH_STATUS: '5' });
  assert.equal(failedCheck.result.status, 5);
  assert.equal(failedCheck.calls.at(-1), 'lifecycle finish');
});
