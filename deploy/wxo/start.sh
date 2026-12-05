#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
usage='Usage: ./start-wxo.sh [ADK_ENVIRONMENT] [--mcp local|remote] [--foreground]'
if [[ $# == 1 && ( "$1" == --help || "$1" == -h ) ]]; then
  echo "$usage"
  echo 'Refresh the WxO agent and start the browser app. The ADK profile defaults to .env and MCP mode defaults to remote.'
  echo 'Use --foreground to follow local logs and stop local containers with Ctrl+C; otherwise use ./stop-wxo.sh.'
  exit 0
fi
profile=
mode=
foreground=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --foreground)
      if [[ "$foreground" == true ]]; then echo "$usage" >&2; exit 2; fi
      foreground=true ;;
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
if [[ "$foreground" == true ]]; then
  # Match the connection selected by the launcher child for logs and shutdown.
  if [[ $(uname -s) == Darwin && -z ${CONTAINER_HOST:-} ]]; then
    export CONTAINER_CONNECTION="${CONTAINER_CONNECTION:-podman-machine-default-root}"
  fi
  logs_pid=
  stop_local() {
    local status=$?
    trap - EXIT
    trap '' INT TERM
    if [[ -n "$logs_pid" ]]; then
      kill "$logs_pid" 2>/dev/null || true
      wait "$logs_pid" 2>/dev/null || true
    fi
    if ! bash "$root/stop-wxo.sh"; then
      if [[ "$status" == 0 ]]; then status=1; fi
    fi
    exit "$status"
  }
  trap stop_local EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
fi
node --env-file-if-exists=.env "$root/deploy/wxo/lifecycle.mjs" finish
if [[ "$foreground" == true ]]; then
  echo 'Following local logs. Press Ctrl+C to stop local Tool Manager containers.'
  services=(web)
  if [[ "$mode" == local ]]; then services+=(mcp); fi
  podman compose --profile local-mcp logs --follow "${services[@]}" &
  logs_pid=$!
  wait "$logs_pid"
fi
