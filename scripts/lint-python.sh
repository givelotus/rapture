#!/usr/bin/env bash
set -euo pipefail

unset CDPATH
cd "$(dirname "${BASH_SOURCE[0]}")/.."

if command -v ruff >/dev/null 2>&1; then
  RUFF=(ruff)
elif command -v uvx >/dev/null 2>&1; then
  RUFF=(uvx ruff)
else
  echo "lint-python: 'ruff' (or 'uvx') is required for Python linting." >&2
  exit 1
fi

PY_TARGETS=(
  docs/protocol/message-types
  scripts
  backend/cashweb
  backend/labs
  marketing
  packages/frank-codec/scripts
  packages/price-feeds/scripts
  packages/wallet/solana-crypto-backend
  packages/wallet/solana-stealth-vectors
)

"${RUFF[@]}" check "${PY_TARGETS[@]}"
"${RUFF[@]}" format --check "${PY_TARGETS[@]}"
