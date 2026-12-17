#!/usr/bin/env bash
set -euo pipefail

unset CDPATH
cd "$(dirname "${BASH_SOURCE[0]}")/.."

if ! command -v shellcheck >/dev/null 2>&1; then
  echo "lint-shell: 'shellcheck' is required for shell script linting." >&2
  exit 1
fi

SHELL_TARGETS=(
  scripts/*.sh
  docs/protocol/check-protobuf-inventory.sh
)

if [[ -f .githooks/pre-push ]]; then
  SHELL_TARGETS+=(.githooks/pre-push)
fi

shellcheck "${SHELL_TARGETS[@]}"
