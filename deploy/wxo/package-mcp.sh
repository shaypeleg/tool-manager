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
cp dist/src/catalog.js dist/src/discovery.js dist/src/domain.js dist/src/network.js "$bundle/src/"
cp dist/src/developer/billing.js dist/src/developer/providers.js "$bundle/src/developer/"
cp dist/catalog/reviewed.json "$bundle/catalog/"

npm ci --prefix "$bundle" --omit=dev --ignore-scripts >&2
npm run --prefix "$bundle" build >&2
printf '%s\n' "$bundle"
