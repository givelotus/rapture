#!/usr/bin/env bash
set -euo pipefail

# Build one release image from a fresh, full checkout used exclusively by the
# release job. The caller authenticates Docker to the destination registry and
# any private base-image registry first.
# On success stdout contains one registry/image@sha256 reference.
if [[ $# -lt 4 || $# -gt 6 ]]; then
  printf 'Usage: %s COMPONENT REVISION REGISTRY RELEASE_TAG [WALLET_NETWORK] [APP_BRAND]\n' "$0" >&2
  exit 64
fi

component="$1"
revision="$2"
registry="$3"
release_tag="$4"
wallet_network="${5-auto}"
app_brand="${6-rapture}"

if [[ ! "$revision" =~ ^[a-f0-9]{40}$ ||
      ! "$registry" =~ ^[a-z0-9][a-z0-9.-]*(:[0-9]+)?(/[a-z0-9]+([._-]+[a-z0-9]+)*)+$ ||
      ! "$release_tag" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]; then
  printf 'Expected a full revision, registry path and valid release tag.\n' >&2
  exit 64
fi

unset CDPATH
cd -- "$(dirname "${BASH_SOURCE[0]}")/.."
if [[ "$(git rev-parse HEAD)" != "$revision" ]]; then
  printf 'The requested revision does not match the checked-out HEAD.\n' >&2
  exit 64
fi

sparse_checkout="$(git config --type=bool --default=false --get core.sparseCheckout)"
# git ls-files -v uses S for skip-worktree and lower-case tags for
# assume-unchanged. Scan the whole stream so pipefail sees Git errors.
hidden_entries="$(git ls-files -v | awk '/^[a-zS] / { hidden = 1 } END { print hidden + 0 }')"
if [[ "$sparse_checkout" == true || "$hidden_entries" == 1 ]]; then
  printf 'The release build requires a full checkout without hidden Git index entries.\n' >&2
  exit 64
fi

# Docker and Git use different ignore rules. Reject ignored files too so a
# fresh checkout, with runner files stored elsewhere, defines the build context.
checkout_status="$(git -c core.fsmonitor=false status --porcelain=v1 --untracked-files=normal --ignored=matching --ignore-submodules=none)"
if [[ -n "$checkout_status" ]]; then
  printf 'The release build requires a pristine checkout.\n' >&2
  exit 64
fi

command -v jq >/dev/null

case "$component" in
  pwa)
    case "$wallet_network" in
      auto) base_chain="" ;;
      lotus-mainnet|lotus-testnet|monad-testnet)
        if ! jq -e --arg network "$wallet_network" \
            'any(.chains[]; .id == $network)' docs/protocol/chains/v1.json >/dev/null; then
          printf 'Wallet network is unavailable in this source revision.\n' >&2
          exit 64
        fi
        base_chain="$wallet_network"
        ;;
      *)
        printf 'Unknown PWA wallet network.\n' >&2
        exit 64
        ;;
    esac
    case "$app_brand" in
      rapture) relay_url="https://relay.rapture.im" ;;
      signet) relay_url="https://relay.signet.mx" ;;
      *)
        printf 'Unknown PWA brand.\n' >&2
        exit 64
        ;;
    esac
    build=(--file app/Dockerfile --target pwa
      --build-arg "APP_BRAND=$app_brand"
      --build-arg "QCLI_GIT_COMMIT_HASH=$revision"
      --build-arg "QCLI_MONAD_RELAY_BASE_URL=$relay_url"
      --build-arg QCLI_MONAD_RPC_CHAIN=monad-testnet
      --build-arg "QCLI_FRANK_BASE_CHAIN=$base_chain"
      --build-arg QCLI_MONAD_STAMP_BURN_ADDRESS=0x000000000000000000000000000000000000dEaD)
    ;;
  marketing) build=(--file marketing/Dockerfile) ;;
  relay)
    # Staging publishes consume the same pinned base as production publishes.
    fdb_client_image='us-central1-docker.pkg.dev/chancellor-platform/rapture/foundationdb-build-base@sha256:ac1d17084ca3f245d963168b9fc9abe8b38c747dad6fbcb2ee7390b06353a35a'
    # Two compile jobs fit a small runner. A larger one sets CARGO_BUILD_JOBS.
    build=(--file backend/labs/Dockerfile.cluster --target relay
      --build-arg "CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-2}"
      --build-arg "FDB_CLIENT_IMAGE=$fdb_client_image")
    ;;
  gateway) build=(--file packages/mail-gateway/Dockerfile --build-arg GATEWAY_UID=1000) ;;
  bots) build=(--file packages/bot/Dockerfile) ;;
  *)
    printf 'Unknown Rapture release component.\n' >&2
    exit 64
    ;;
esac

metadata_dir="$(mktemp -d)"
trap 'rm -rf "$metadata_dir"' EXIT
metadata="$metadata_dir/image.json"
image="$registry/$component"
docker buildx build --platform linux/amd64 --push --metadata-file "$metadata" \
  --label "org.opencontainers.image.revision=$revision" \
  --tag "$image:$release_tag" "${build[@]}" . >&2
if ! digest="$(jq -ser 'select(length == 1) | .[0]."containerimage.digest" | strings |
    select(length == 71 and test("^sha256:[a-f0-9]{64}$"))' "$metadata")"; then
  printf 'Buildx did not report a valid image digest.\n' >&2
  exit 1
fi
printf '%s@%s\n' "$image" "$digest"
