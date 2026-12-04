import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const launcher = fileURLToPath(new URL('../scripts/start-podman.sh', import.meta.url));

async function runLauncher(overrides: NodeJS.ProcessEnv, args: string[] = []) {
  const directory = await mkdtemp(join(tmpdir(), 'tool-manager-podman-test-'));
  const log = join(directory, 'calls');
  try {
    await writeFile(join(directory, 'uname'), '#!/bin/sh\necho "${TEST_SYSTEM:-Darwin}"\n', { mode: 0o700 });
    await writeFile(join(directory, 'podman'), `#!/bin/sh
printf '%s|%s\\n' "$*" "\${CONTAINER_CONNECTION:-}" >> "$TEST_LOG"
case "$1 $2" in
  'machine inspect') echo "\${TEST_MACHINE_STATE:-running}" ;;
  'machine start') exit "\${TEST_MACHINE_START_EXIT:-0}" ;;
  'compose up'|'compose --profile') exit 0 ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
    const result = spawnSync('sh', [launcher, ...args], {
      cwd: directory, encoding: 'utf8', env: { PATH: `${directory}:${process.env.PATH}`, TEST_LOG: log, ...overrides },
    });
    const calls = (await readFile(log, 'utf8')).trim().split('\n');
    return { result, calls };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('Podman launcher defaults to remote mode and starts a stopped Mac machine', async () => {
  const { result, calls } = await runLauncher({ TEST_MACHINE_STATE: 'stopped' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, [
    'machine inspect --format {{.State}}|',
    'machine start|',
    'compose --profile local-mcp stop mcp|podman-machine-default-root',
    'compose up --build --force-recreate --detach web|podman-machine-default-root',
  ]);
  assert.match(result.stdout, /http:\/\/127\.0\.0\.1:8080\//);
});

test('Podman local mode starts MCP beside web and honors connection and port overrides', async () => {
  const { result, calls } = await runLauncher({ CONTAINER_CONNECTION: 'chosen-connection', TOOL_MANAGER_WEB_PORT: '8089' }, ['--mcp', 'local']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, [
    'machine inspect --format {{.State}}|chosen-connection',
    'compose --profile local-mcp up --build --force-recreate --detach web mcp|chosen-connection',
  ]);
  assert.match(result.stdout, /http:\/\/127\.0\.0\.1:8089\//);
  assert.match(result.stdout, /https:\/\/127\.0\.0\.1:8443\/discovery/);
});

test('Podman launcher stops when machine startup fails', async () => {
  const { result, calls } = await runLauncher({ TEST_MACHINE_STATE: 'stopped', TEST_MACHINE_START_EXIT: '5' });
  assert.equal(result.status, 5);
  assert.deepEqual(calls, ['machine inspect --format {{.State}}|', 'machine start|']);
  assert.doesNotMatch(result.stdout, /Open http/);
});
