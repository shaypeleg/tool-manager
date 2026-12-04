#!/bin/sh
set -eu

cd "$(dirname "$0")/.."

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

podman compose up --build --force-recreate --detach
echo "Open http://127.0.0.1:${TOOL_MANAGER_WEB_PORT:-8080}/ for Tool Manager chat."
