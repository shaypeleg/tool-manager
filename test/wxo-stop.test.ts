import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const launcher = fileURLToPath(new URL('../stop-wxo.sh', import.meta.url));

async function stop(overrides: NodeJS.ProcessEnv = {}, args: string[] = []) {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-wxo-stop-'));
  const log = join(directory, 'calls');
  try {
    await writeFile(join(directory, 'uname'), '#!/bin/sh\necho "${TEST_SYSTEM:-Darwin}"\n', { mode: 0o700 });
    await writeFile(join(directory, 'podman'), `#!/bin/sh
printf '%s|%s\\n' "$*" "\${CONTAINER_CONNECTION:-}" >> "$TEST_LOG"
case "$1 $2" in
  'machine inspect') echo "\${TEST_MACHINE_STATE:-running}"; exit "\${TEST_INSPECT_STATUS:-0}" ;;
  'compose --profile') printf '%s\\n' "\${TEST_CONTAINERS-web-id
mcp-id}"; exit "\${TEST_PS_STATUS:-0}" ;;
  'stop --') exit "\${TEST_STOP_STATUS:-0}" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
    const result = spawnSync('bash', [launcher, ...args], { cwd: tmpdir(), encoding: 'utf8',
      env: { PATH: `${directory}:${process.env.PATH}`, TEST_LOG: log, ...overrides } });
    return { result, calls: (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean) };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('WxO stop stops both local containers on the launcher connection without deleting data', async () => {
  const { result, calls } = await stop();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, ['machine inspect --format {{.State}}|', 'compose --profile local-mcp ps --quiet|podman-machine-default-root',
    'stop -- web-id mcp-id|podman-machine-default-root']);
  assert.match(result.stdout, /Saved data and the hosted WxO deployment are preserved/);
});

test('WxO stop honors connection overrides and works without a VM on Linux', async () => {
  for (const [env, expected] of [
    [{ CONTAINER_CONNECTION: 'custom' }, ['machine inspect --format {{.State}}|custom', 'compose --profile local-mcp ps --quiet|custom', 'stop -- web-id mcp-id|custom']],
    [{ CONTAINER_HOST: 'ssh://custom' }, ['machine inspect --format {{.State}}|', 'compose --profile local-mcp ps --quiet|', 'stop -- web-id mcp-id|']],
    [{ TEST_SYSTEM: 'Linux' }, ['compose --profile local-mcp ps --quiet|', 'stop -- web-id mcp-id|']],
  ] as const) {
    const { result, calls } = await stop(env);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(calls, expected);
  }
});

test('WxO stop does not start a stopped VM and propagates inspection and stop failures', async () => {
  const stopped = await stop({ TEST_MACHINE_STATE: 'stopped' });
  assert.equal(stopped.result.status, 0);
  assert.deepEqual(stopped.calls, ['machine inspect --format {{.State}}|']);
  assert.equal((await stop({ TEST_INSPECT_STATUS: '3' })).result.status, 1);
  const failedList = await stop({ TEST_PS_STATUS: '6' });
  assert.equal(failedList.result.status, 6);
  assert.equal(failedList.calls.length, 2);
  assert.equal((await stop({ TEST_STOP_STATUS: '4' })).result.status, 4);
});

test('WxO stop tolerates an absent optional MCP container and an empty project', async () => {
  const webOnly = await stop({ TEST_CONTAINERS: 'web-id' });
  assert.equal(webOnly.result.status, 0, webOnly.result.stderr);
  assert.equal(webOnly.calls.at(-1), 'stop -- web-id|podman-machine-default-root');
  for (let attempt = 0; attempt < 2; attempt++) {
    const empty = await stop({ TEST_CONTAINERS: '' });
    assert.equal(empty.result.status, 0, empty.result.stderr);
    assert.equal(empty.calls.length, 2);
    assert.match(empty.result.stdout, /No local Tool Manager containers to stop/);
  }
});

test('WxO stop validates arguments before touching containers', async () => {
  const help = await stop({}, ['--help']);
  assert.equal(help.result.status, 0);
  assert.deepEqual(help.calls, []);
  const invalid = await stop({}, ['--unknown']);
  assert.equal(invalid.result.status, 2);
  assert.deepEqual(invalid.calls, []);
});
