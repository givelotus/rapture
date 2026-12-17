#!/usr/bin/env bash
set -euo pipefail

# Run from a Git checkout with Python 3.12, Node 26, Yarn Classic, and Cargo.
unset CDPATH
cd "$(dirname "${BASH_SOURCE[0]}")/.."

printf '%s\n' 'Checking generated message type identifiers across tracked sources'
python3 docs/protocol/message-types/generate.py --check

printf '%s\n' 'Installing dependencies with the frozen lockfile'
if ! yarn install --frozen-lockfile; then
  # Retain the existing Actions compatibility fallback. A parity run must use the frozen install.
  printf '%s\n' 'Frozen install failed. Retrying without a frozen lockfile.' >&2
  yarn install
fi

printf '%s\n' 'Building prerequisite package declarations'
yarn --cwd packages/crypto-box tsc -p tsconfig.json --pretty false

# The vector check also runs the Rust proposal checkers with the worker's Cargo.
printf '%s\n' 'Checking generated CBOR test vectors'
yarn vectors:check

printf '%s\n' 'Checking JS/TS/Vue lint and formatting'
yarn lint

printf '%s\n' 'Checking TypeScript projects'
yarn typecheck

printf '%s\n' 'Verifying with standard TypeScript'
yarn typecheck:tsc
