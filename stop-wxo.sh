#!/usr/bin/env bash
set -euo pipefail

usage='Usage: ./stop-wxo.sh'
if [[ $# == 1 && ( "$1" == --help || "$1" == -h ) ]]; then
  echo "$usage"
  echo 'Stop the local Tool Manager containers, preserving saved data and the hosted WxO deployment.'
  exit 0
fi
if [[ $# != 0 ]]; then echo "$usage" >&2; exit 2; fi
if ! command -v podman >/dev/null 2>&1; then
  echo 'Install Podman and a Compose provider before running this command.' >&2
  exit 1
fi

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd "$root"
if [[ $(uname -s) == Darwin ]]; then
  if ! state=$(podman machine inspect --format '{{.State}}'); then
    echo 'Could not inspect the Podman machine.' >&2
    exit 1
  fi
  if [[ "$state" != running ]]; then
    echo 'The Podman machine is stopped; local Tool Manager containers are not running.'
    exit 0
  fi
  if [[ -z ${CONTAINER_HOST:-} ]]; then
    export CONTAINER_CONNECTION="${CONTAINER_CONNECTION:-podman-machine-default-root}"
  fi
fi

ids=$(podman compose --profile local-mcp ps --quiet)
containers=()
while IFS= read -r id; do
  if [[ -n "$id" ]]; then containers+=("$id"); fi
done <<< "$ids"
if [[ ${#containers[@]} == 0 ]]; then
  echo 'No local Tool Manager containers to stop.'
  exit 0
fi
podman stop -- "${containers[@]}"
echo 'Stopped local Tool Manager containers. Saved data and the hosted WxO deployment are preserved.'
