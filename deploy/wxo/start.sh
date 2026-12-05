#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
usage='Usage: ./start-wxo.sh [ADK_ENVIRONMENT] [--mcp local|remote]'
if [[ $# == 1 && ( "$1" == --help || "$1" == -h ) ]]; then
  echo "$usage"
  echo 'Refresh the WxO agent and start the browser app. The ADK profile defaults to .env and MCP mode defaults to remote.'
  exit 0
fi
profile=
mode=
while [[ $# -gt 0 ]]; do
  case "$1" in
    --mcp)
      if [[ -n "$mode" || ( ${2:-} != local && ${2:-} != remote ) ]]; then echo "$usage" >&2; exit 2; fi
      mode=$2
      shift ;;
    -*) echo "$usage" >&2; exit 2 ;;
    *)
      if [[ -n "$profile" || -z "$1" ]]; then echo "$usage" >&2; exit 2; fi
      profile=$1 ;;
  esac
  shift
done
if ! command -v podman >/dev/null 2>&1; then
  echo 'Install Podman and a Compose provider before running this command.' >&2
  exit 1
fi

cd "$root"
profile=${profile:-$(node --env-file-if-exists=.env -e 'console.log(process.env.TOOL_MANAGER_WATSONX_ADK_ENVIRONMENT?.trim() ?? "")')}
if [[ -z "$profile" ]]; then
  echo 'Set TOOL_MANAGER_WATSONX_ADK_ENVIRONMENT in .env or pass the ADK profile name.' >&2
  exit 2
fi
mode=${mode:-remote}
# A hosted refresh has one managed agent identity. Package revisions get new
# toolkits; obsolete resources are retired only after the running app is verified.
bash "$root/deploy/wxo/import-mcp.sh" "$profile"
sh "$root/scripts/start-podman.sh" --mcp "$mode"
node --env-file-if-exists=.env "$root/deploy/wxo/lifecycle.mjs" finish
