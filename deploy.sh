#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
usage='Usage: ./deploy.sh [--target local|remote] [local launcher options]'
target=
args=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --target)
      if [[ -n "$target" || ( ${2:-} != local && ${2:-} != remote ) ]]; then echo "$usage" >&2; exit 2; fi
      target=$2; shift ;;
    --help|-h) echo "$usage"; echo 'Local runs Podman; remote deploys the same backend to IBM Cloud Code Engine.'; exit 0 ;;
    *) args+=("$1") ;;
  esac
  shift
done
if [[ -z "$target" && -t 0 ]]; then
  printf 'Deploy Tool Manager:\n  1) Local (Podman)\n  2) Remote (IBM Cloud Code Engine)\nChoose [1]: '
  read -r choice
  case "$choice" in ''|1|local) target=local ;; 2|remote) target=remote ;; *) echo "$usage" >&2; exit 2 ;; esac
fi
target=${target:-local}
if [[ "$target" == local ]]; then
  if [[ ${#args[@]} == 0 ]]; then exec bash "$root/deploy/wxo/start.sh"; fi
  exec bash "$root/deploy/wxo/start.sh" "${args[@]}"
fi
if [[ ${#args[@]} != 0 ]]; then echo 'Remote configuration is read from .env.codeengine; local launcher options apply to --target local.' >&2; exit 2; fi
exec node "$root/deploy/codeengine/deploy.mjs"
