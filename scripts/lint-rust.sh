#!/usr/bin/env bash
set -euo pipefail

unset CDPATH
cd "$(dirname "${BASH_SOURCE[0]}")/.."

run_cargo() {
  if [[ -n "${CI:-}" || -n "${FRANK_CARGO_SLOT_HELD:-}" ]]; then
    cargo "$@"
  else
    .agents/scripts/with-cargo-slot cargo "$@"
  fi
}

echo "[lint:rust] Checking rustfmt (backend/cashweb, backend/bitcoinsuite, app/src-tauri)"
run_cargo fmt --manifest-path backend/cashweb/Cargo.toml --all -- --check
run_cargo fmt --manifest-path backend/bitcoinsuite/Cargo.toml --all -- --check
run_cargo fmt --manifest-path app/src-tauri/Cargo.toml --all -- --check

echo "[lint:rust] Checking clippy (-D warnings) for backend/cashweb"
run_cargo clippy --manifest-path backend/cashweb/Cargo.toml --workspace --all-targets -- -D warnings

echo "[lint:rust] Checking clippy (-D warnings) for app/src-tauri"
run_cargo clippy --manifest-path app/src-tauri/Cargo.toml --all-targets -- -D warnings
