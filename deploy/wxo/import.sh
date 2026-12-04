#!/usr/bin/env bash
set -euo pipefail
folder=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
if [[ $# -lt 1 || $# -gt 2 || -z "$1" || "$1" == -* || ( $# == 2 && "$2" != --deploy ) ]]; then
  echo 'Usage: bash deploy/wxo/import.sh ADK_ENVIRONMENT [--deploy]' >&2
  exit 2
fi
if ! command -v orchestrate >/dev/null 2>&1; then
  echo 'Install the watsonx Orchestrate ADK and register an environment first.' >&2
  exit 1
fi

# ADK 2.3 can log an activation or deployment failure with a zero exit code.
run_confirmed() {
  local confirmation=$1 output status=0
  shift
  output=$("$@" 2>&1) || status=$?
  printf '%s\n' "$output"
  if [[ $status != 0 || "$output" != *"$confirmation"* ]]; then
    echo "WxO did not confirm success for $1 $2 $3." >&2
    return 1
  fi
}

if [[ ${2:-} == --deploy ]]; then
  cd "$folder/../.."
  agent=$(awk '/^name: [a-zA-Z0-9_-]+$/ { print $2 }' "$folder/billing_agent.yaml")
  if [[ ! "$agent" =~ ^[a-zA-Z0-9_-]+$ ]]; then
    echo 'Set a single unquoted agent name in deploy/wxo/billing_agent.yaml.' >&2
    exit 1
  fi
  agent_id=$(node --env-file-if-exists=.env --input-type=module -e '
    import { createAgentClient } from "./web/watsonx.mjs";
    try {
      if (!createAgentClient({ ...process.env, TOOL_MANAGER_MCP_MODE: "local" })) throw new Error();
      console.log(process.env.TOOL_MANAGER_WATSONX_AGENT_ID.trim().toLowerCase());
    } catch {
      console.error("Set the WxO instance URL, Service ID key, and agent UUID in .env before deploying.");
      process.exitCode = 1;
    }
  ')
fi

if [[ ${2:-} == --deploy ]]; then
  node --env-file-if-exists=.env "$folder/activate.mjs" "$1"
  if ! orchestrate agents list --kind native --verbose | node --input-type=module -e '
    import { readFileSync } from "node:fs";
    try {
      const { native } = JSON.parse(readFileSync(0, "utf8"));
      const matches = native.filter(agent => agent.name === process.argv[1]);
      if (matches.length !== 1 || matches[0].id?.toLowerCase() !== process.argv[2]) process.exitCode = 1;
    } catch {
      process.exitCode = 1;
    }
  ' "$agent" "$agent_id"; then
    echo 'Could not verify that this ADK environment contains the configured WxO demo agent UUID.' >&2
    exit 1
  fi
else
  run_confirmed "Environment '$1' is now active" orchestrate env activate "$1"
fi

orchestrate tools import -k python -f "$folder/billing_tools.py"
orchestrate agents import -f "$folder/billing_agent.yaml"
if [[ ${2:-} == --deploy ]]; then
  run_confirmed "Successfully deployed agent $agent" orchestrate agents deploy --name "$agent"
fi
