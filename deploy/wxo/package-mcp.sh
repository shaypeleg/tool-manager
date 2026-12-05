#!/bin/sh
set -eu

cd "$(dirname "$0")/../.."
npm run build >&2
bundle=$(mktemp -d "$PWD/dist/wxo-mcp.XXXXXX")
mkdir -p "$bundle/scripts" "$bundle/src/developer" "$bundle/catalog"
node --input-type=module - "$bundle" <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const destination = process.argv[2];
const project = JSON.parse(readFileSync('package.json', 'utf8'));
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
const dependencies = Object.fromEntries(['@modelcontextprotocol/sdk', 'ajv', 'zod'].map(name => [name, project.dependencies[name]]));
const name = 'tool-manager-billing-mcp';
const version = project.version;
const manifest = {
  name, version, private: true, type: 'module', dependencies,
  scripts: { build: 'node --check scripts/wxo-mcp.js', start: 'node scripts/wxo-mcp.js' },
};
Object.assign(lock, { name, version });
lock.packages[''] = { name, version, dependencies };
writeFileSync(join(destination, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(join(destination, 'package-lock.json'), JSON.stringify(lock, null, 2) + '\n');
NODE
cp dist/scripts/wxo-mcp.js "$bundle/scripts/"
cp dist/src/catalog.js dist/src/discovery.js dist/src/domain.js dist/src/network.js dist/src/tool-manager.js dist/src/providers.js dist/src/utcp.js "$bundle/src/"
cp dist/src/developer/billing.js dist/src/developer/providers.js "$bundle/src/developer/"
cp dist/catalog/reviewed.json "$bundle/catalog/"
node --input-type=module - "$bundle" <<'NODE'
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

let state;
if (process.env.TOOL_MANAGER_REGISTRY_FILE) {
  state = JSON.parse(await readFile(process.env.TOOL_MANAGER_REGISTRY_FILE, 'utf8'));
} else {
  // Capture browser changes from the shared Podman volume without copying secrets.
  let response;
  try {
    const port = Number(process.env.TOOL_MANAGER_WEB_PORT || 8080);
    response = await fetch(`http://127.0.0.1:${port}/api/tools/export`, { signal: AbortSignal.timeout(1500) });
  } catch { /* The browser is optional when packaging a host-local registry. */ }
  if (response && response.status !== 404) {
    if (!response.ok) throw new Error('The browser registry could not be exported.');
    state = await response.json();
  } else {
    try { state = JSON.parse(await readFile('.local/tool-manager.json', 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
if (state) {
  if (!Number.isInteger(state.revision) || !Array.isArray(state.changes)) throw new Error('invalid_registry');
  // catalog participates in the toolkit digest, so exposure changes get a new bundle.
  const destination = join(process.argv[2], 'catalog');
  await writeFile(join(destination, 'tool-manager.json'), JSON.stringify(state, null, 2) + '\n');
}
NODE

npm ci --prefix "$bundle" --omit=dev --ignore-scripts >&2
npm run --prefix "$bundle" build >&2
printf '%s\n' "$bundle"
