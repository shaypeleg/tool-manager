#!/bin/sh
set -eu

cd "$(dirname "$0")/.."

usage='Usage: npm run start:podman -- [--mcp local|remote] (default remote)'
if [ "${1:-}" = --help ] && [ "$#" -eq 1 ]; then
  echo "$usage"
  exit 0
fi
mode=remote
if [ "$#" -eq 2 ] && [ "$1" = --mcp ]; then
  mode=$2
elif [ "$#" -ne 0 ]; then
  echo "$usage" >&2
  exit 2
fi
case "$mode" in
  local|remote) ;;
  *) echo "$usage" >&2; exit 2 ;;
esac
export TOOL_MANAGER_MCP_MODE="$mode"

if ! command -v podman >/dev/null 2>&1; then
  echo 'Install Podman and a Compose provider before running this command.' >&2
  exit 1
fi

if [ "$(uname -s)" = Darwin ]; then
  if ! state=$(podman machine inspect --format '{{.State}}'); then
    echo 'Create the default Podman machine with podman machine init, then try again.' >&2
    exit 1
  fi

  if [ "$state" != running ]; then
    podman machine start
  fi

  # Use the connection already serving the project on macOS. Honor explicit overrides.
  if [ -z "${CONTAINER_HOST:-}" ]; then
    export CONTAINER_CONNECTION="${CONTAINER_CONNECTION:-podman-machine-default-root}"
  fi
fi

if [ "$mode" = local ]; then
  podman compose --profile local-mcp up --build --force-recreate --detach web mcp
  echo 'Local MCP discovery: https://127.0.0.1:8443/discovery (HTTPS billing fixtures on port 8444).'
else
  if ! output=$(podman compose --profile local-mcp stop mcp 2>&1); then
    printf '%s\n' "$output" >&2
    exit 1
  fi
  podman compose up --build --force-recreate --detach web
  echo 'WxO model inference with client-side MCP discovery and direct UTCP execution.'
fi
echo "Open http://127.0.0.1:${TOOL_MANAGER_WEB_PORT:-8080}/ for Tool Manager chat."
