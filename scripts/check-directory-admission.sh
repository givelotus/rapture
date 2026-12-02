#!/usr/bin/env bash
set -euo pipefail

unset CDPATH
cd -- "$(dirname "${BASH_SOURCE[0]}")/.."

case "${1:-}" in
  client)
    yarn install --frozen-lockfile

    printf '%s\n' 'Types, format and browser dependency boundary'
    yarn workspace @frank/directory-admission typecheck
    yarn workspace @frank/directory-admission format
    yarn workspace @frank/directory-admission check:boundary

    printf '%s\n' 'Shared policy and exact-byte corpus consistency'
    yarn workspace @frank/directory-admission test
    yarn workspace @frank/directory-admission test:ownership
    node backend/cashweb/cashweb-registry/tests/directory_preview_corpus.cjs --check

    printf '%s\n' 'Native Level sync, restart, lock and failure boundaries'
    yarn workspace @frank/directory-admission test:node
    printf '%s\n' 'Real Chromium strict IndexedDB across tabs and restarts'
    yarn workspace @frank/directory-admission test:browser
    printf '%s\n' 'Actual signed retained histories at count and byte caps'
    yarn workspace @frank/directory-admission test:resources

    printf '%s\n' 'Existing codec evidence and browser regressions'
    yarn workspace @frank/codec test --runInBand test/directory-preview.jest.test.ts
    yarn workspace @frank/codec check:browser
    ;;
  rust-conformance)
    cd backend/cashweb
    exec ../../.agents/scripts/with-cargo-slot cargo test --locked -p cashweb-registry --test directory_preview
    ;;
  *)
    printf 'Usage: %s {client|rust-conformance}\n' "$0" >&2
    exit 64
    ;;
esac
