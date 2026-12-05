import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startNode } from './developer-test-utils.ts';

const repo = fileURLToPath(new URL('../', import.meta.url));
async function runLauncher(overrides: NodeJS.ProcessEnv = {}, args: string[] = [], signal?: NodeJS.Signals) {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-wxo-start-'));
  const log = join(directory, 'calls');
  try {
    for (const path of ['scripts', 'deploy/wxo', 'bin']) await mkdir(join(directory, path), { recursive: true });
    for (const path of ['deploy/wxo/start.sh', 'scripts/start-podman.sh', 'stop-wxo.sh']) await copyFile(join(repo, path), join(directory, path));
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
  'machine inspect') if [ -f "$TEST_MACHINE_RUNNING" ]; then echo running; else echo stopped; fi ;;
  'machine start') touch "$TEST_MACHINE_RUNNING" ;;
  'compose --profile')
    case "$*" in
      *' ps --quiet') printf '%s\\n' web-id mcp-id ;;
      *' logs --follow '*)
        if [ -n "\${TEST_LOG_STATUS:-}" ]; then exit "$TEST_LOG_STATUS"; fi
        exec node -e 'console.log("fixture-log-ready"); setInterval(() => {}, 1000)' ;;
      *) exit "\${TEST_PODMAN_STATUS:-0}" ;;
    esac ;;
  'compose up') exit "\${TEST_PODMAN_STATUS:-0}" ;;
  'stop --') exit 0 ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
    const env = { PATH: `${join(directory, 'bin')}:${process.env.PATH}`, TEST_LOG: log, TEST_MACHINE_RUNNING: join(directory, 'running'), ...overrides };
    const command = [join(directory, 'deploy/wxo/start.sh'), ...args];
    let result;
    if (signal) {
      const running = startNode(tmpdir(), ['--input-type=module', '-e', `
        import { spawn } from 'node:child_process';
        const child = spawn('bash', ${JSON.stringify(command)}, { stdio: 'inherit' });
        process.on('SIGINT', () => {});
        process.on('SIGTERM', () => {});
        child.on('exit', code => { process.exitCode = code; });
      `], env);
      try {
        for (let attempt = 0; attempt < 500 && !running.stdout.includes('fixture-log-ready') && !running.exited; attempt++) await delay(10);
        assert.match(running.stdout, /fixture-log-ready/, running.stderr);
        process.kill(-running.child.pid!, signal);
        const timeout = setTimeout(() => { try { process.kill(-running.child.pid!, 'SIGKILL'); } catch {} }, 5000);
        try { result = { status: (await running.done).code, stdout: running.stdout, stderr: running.stderr }; }
        finally { clearTimeout(timeout); }
      } finally { await running.stop(); }
    } else {
      result = spawnSync('bash', command, { cwd: tmpdir(), encoding: 'utf8', env, timeout: 10_000 });
    }
    const calls = (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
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

test('foreground WxO sessions stop local containers on terminal SIGINT and SIGTERM', async () => {
  for (const [signal, mode, status] of [['SIGINT', 'remote', 130], ['SIGTERM', 'local', 143]] as const) {
    const { result, calls } = await runLauncher({}, ['--foreground', '--mcp', mode], signal);
    assert.equal(result.status, status, result.stderr);
    const finish = calls.indexOf('lifecycle finish');
    assert.ok(finish > 0);
    assert.deepEqual(calls.slice(finish + 1), [
      `podman compose --profile local-mcp logs --follow web${mode === 'local' ? ' mcp' : ''}`,
      'podman machine inspect --format {{.State}}',
      'podman compose --profile local-mcp ps --quiet',
      'podman stop -- web-id mcp-id',
    ]);
  }
});

test('foreground failures stop local containers while preserving the failure status', async () => {
  for (const overrides of [{ TEST_FINISH_STATUS: '5' }, { TEST_LOG_STATUS: '7' }]) {
    const { result, calls } = await runLauncher(overrides, ['--foreground']);
    assert.equal(result.status, Number(overrides.TEST_FINISH_STATUS ?? overrides.TEST_LOG_STATUS), result.stderr);
    assert.equal(calls.at(-1), 'podman stop -- web-id mcp-id');
  }
});

test('foreground staging failures and invalid flags leave the running app untouched', async () => {
  const failed = await runLauncher({ TEST_IMPORT_STATUS: '4' }, ['--foreground']);
  assert.equal(failed.result.status, 4);
  assert.deepEqual(failed.calls, ['import-mcp demo-env']);
  const invalid = await runLauncher({}, ['--foreground', '--foreground']);
  assert.equal(invalid.result.status, 2);
  assert.deepEqual(invalid.calls, []);
});
