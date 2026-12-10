#!/usr/bin/env bash
set -euo pipefail

# Run with Node 26 and Yarn Classic.
unset CDPATH
cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [[ -e packages/nakamoto ]]; then
  printf '%s\n' "ERROR: stale packages/nakamoto directory exists; @frank/nakamoto must resolve exclusively to published @givelotus/nakamoto (remove packages/nakamoto)." >&2
  exit 1
fi

yarn install --ignore-engines --frozen-lockfile

printf '%s\n' 'Checking crypto-box'
(
  cd packages/crypto-box
  yarn test
  yarn typecheck
  yarn lint
  yarn format
  yarn check:shared
  yarn check:deps
  yarn check:bundle
)

for package in adaptor-signatures threshold-ecdsa codex32 domain-roots account-recovery swap-protocol; do
  printf 'Checking %s\n' "$package"
  (
    cd "packages/$package"
    yarn test --runInBand
    yarn typecheck
    if [[ "$package" == domain-roots ]]; then
      yarn check:vectors
    fi
    ../../node_modules/.bin/prettier --config ../../app/.prettierrc.json --check .
  )
done

printf '%s\n' 'Checking CashWeb and Wallet integration against the published SDK'
yarn --cwd packages/cashweb jest --watchman=false --runInBand
yarn --cwd packages/wallet jest --watchman=false --runInBand 'evm-identity|sdk-registry|lotus/(network|chronik)'
