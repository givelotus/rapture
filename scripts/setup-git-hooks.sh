#!/usr/bin/env bash
set -euo pipefail

if [[ -n "${CI:-}" ]]; then
  exit 0
fi

if ! command -v git >/dev/null 2>&1; then
  exit 0
fi

if ! repo_root="$(git rev-parse --show-toplevel 2>/dev/null)"; then
  exit 0
fi

if [[ ! -d "$repo_root/.githooks" ]]; then
  exit 0
fi

current_hooks="$(git -C "$repo_root" config --get core.hooksPath 2>/dev/null || true)"
if [[ "$current_hooks" != ".githooks" ]]; then
  git -C "$repo_root" config core.hooksPath .githooks
  echo "[hooks] Configured git core.hooksPath=.githooks"
fi
