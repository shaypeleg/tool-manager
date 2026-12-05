#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$root"
profile=${1:-$(node --env-file-if-exists=.env -e 'console.log(process.env.TOOL_MANAGER_WATSONX_ADK_ENVIRONMENT?.trim() ?? "")')}
if [[ $# -gt 1 || -z "$profile" || "$profile" == -* ]]; then
  echo 'Usage: bash deploy/wxo/import-mcp.sh [ADK_ENVIRONMENT]' >&2
  exit 2
fi
description='Tool Manager synthetic billing discovery and execution'
agent=tool_manager_billing_mcp_demo

node --env-file-if-exists=.env deploy/wxo/activate.mjs "$profile"
node --env-file-if-exists=.env deploy/wxo/lifecycle.mjs check-model
if ! orchestrate agents list --kind native --verbose | node --env-file-if-exists=.env --input-type=module -e '
  import { readFileSync } from "node:fs";
  const { native } = JSON.parse(readFileSync(0, "utf8"));
  const configured = process.env.TOOL_MANAGER_WATSONX_MCP_AGENT_ID?.trim().toLowerCase();
  const matches = native.filter(agent => agent.name === process.argv[1]);
  if (configured && (matches.length !== 1 || matches[0].id.toLowerCase() !== configured)) process.exitCode = 1;
' "$agent"; then
  echo 'The ADK profile does not match the configured WxO MCP agent UUID in .env.' >&2
  exit 1
fi

bundle=$(sh deploy/wxo/package-mcp.sh)
digest=$(node --input-type=module -e '
  import { createHash } from "node:crypto";
  import { readdirSync, readFileSync } from "node:fs";
  import { join } from "node:path";
  const bundle = process.argv[1];
  const files = ["package.json", "package-lock.json"];
  for (const path of ["catalog", "scripts", "src"]) {
    for (const entry of readdirSync(join(bundle, path), { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) files.push(join(entry.parentPath.slice(bundle.length + 1), entry.name));
    }
  }
  const hash = createHash("sha256");
  for (const file of files.sort()) hash.update(file).update("\0").update(readFileSync(join(bundle, file))).update("\0");
  console.log(hash.digest("hex").slice(0, 16));
' "$bundle")
toolkit=tool_manager_billing_mcp_$digest

existing=$(orchestrate toolkits list --verbose | node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const [name, description] = process.argv.slice(1);
  const matches = JSON.parse(readFileSync(0, "utf8")).filter(toolkit => toolkit.name === name);
  if (matches.length > 1 || (matches.length === 1 && (matches[0].description !== description || !matches[0].id))) {
    console.error("The existing WxO toolkit does not match the project toolkit.");
    process.exitCode = 1;
  } else if (matches.length === 1) console.log("yes");
' "$toolkit" "$description")

if [[ "$existing" == yes ]]; then
  printf 'Reusing WxO toolkit %s.\n' "$toolkit"
else
  orchestrate toolkits add --kind mcp --name "$toolkit" --description "$description" \
    --package-root "$bundle" --language node --command '["node", "scripts/wxo-mcp.js"]' \
    --tools 'search_tools,describe_tool,prepare_tool'
fi
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
sed "s/tool_manager_billing_mcp:/$toolkit:/g" deploy/wxo/billing_mcp_agent.yaml > "$scratch/agent.yaml"
node --env-file-if-exists=.env --input-type=module - "$scratch/agent.yaml" <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';
const file = process.argv[2];
const model = process.env.TOOL_MANAGER_WATSONX_MODEL;
if (!model || !/^[A-Za-z0-9_./:-]+$/.test(model)) throw new Error('Set a valid TOOL_MANAGER_WATSONX_MODEL.');
writeFileSync(file, readFileSync(file, 'utf8').replace(/^llm: .*$/m, `llm: ${model}`));
NODE
orchestrate agents import -f "$scratch/agent.yaml"
output=$(orchestrate agents deploy --name "$agent" 2>&1) || { printf '%s\n' "$output" >&2; exit 1; }
printf '%s\n' "$output"
if [[ "$output" != *"Successfully deployed agent $agent"* ]]; then
  echo 'WxO did not confirm deployment. Old resources are retained.' >&2
  exit 1
fi
node --env-file-if-exists=.env deploy/wxo/lifecycle.mjs record "$agent" "$toolkit"
