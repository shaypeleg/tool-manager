#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
usage='Usage: ./start-wxo.sh [ADK_ENVIRONMENT]'
if [[ $# == 1 && ( "$1" == --help || "$1" == -h ) ]]; then
  echo "$usage"
  echo 'Import the billing tools and agent, publish to WxO Live, and restart the local Podman web app.'
  exit 0
fi
if [[ $# -gt 1 || ${1:-} == -* ]]; then
  echo "$usage" >&2
  exit 2
fi
if ! command -v podman >/dev/null 2>&1; then
  echo 'Install Podman and a Compose provider before running this command.' >&2
  exit 1
fi

cd "$root"
profile=${1:-$(node --env-file-if-exists=.env -e 'console.log(process.env.TOOL_MANAGER_WATSONX_ADK_ENVIRONMENT?.trim() ?? "")')}
if [[ -z "$profile" ]]; then
  echo 'Set TOOL_MANAGER_WATSONX_ADK_ENVIRONMENT in .env or pass the ADK profile name.' >&2
  exit 2
fi
bash "$root/deploy/wxo/import.sh" "$profile" --deploy
exec sh "$root/scripts/start-podman.sh"
