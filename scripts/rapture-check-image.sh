#!/usr/bin/env bash
set -euo pipefail

# Run one image smoke check from a pristine agent-side Git checkout with a local Docker daemon.
if [[ $# != 2 || ! "$2" =~ ^[a-f0-9]{40}$ ]]; then
  printf 'Usage: %s {pwa|marketing|gateway|bots} REVISION\n' "$0" >&2
  exit 64
fi
component="$1"
revision="$2"
case "$component" in
  pwa)
    build=(--target pwa -f app/Dockerfile
      --build-arg APP_BRAND=rapture
      --build-arg "QCLI_GIT_COMMIT_HASH=$revision"
      --build-arg QCLI_MONAD_RPC_CHAIN=monad-testnet
      --build-arg QCLI_MONAD_RELAY_BASE_URL=https://relay.rapture.im)
    ;;
  marketing) build=(-f marketing/Dockerfile) ;;
  gateway) build=(-f packages/mail-gateway/Dockerfile --build-arg GATEWAY_UID=1000) ;;
  bots) build=(-f packages/bot/Dockerfile) ;;
  *)
    printf 'Unknown Rapture image check component.\n' >&2
    exit 64
    ;;
esac

unset CDPATH
cd -- "$(dirname "${BASH_SOURCE[0]}")/.."
if [[ ! -e .git ]] || ! checkout_revision="$(git rev-parse --verify HEAD)" ||
    [[ "$checkout_revision" != "$revision" ]]; then
  printf 'The requested revision does not match the local Git checkout.\n' >&2
  exit 64
fi

scratch="$(mktemp -d)"
instance="ci-${scratch##*/}"
image="rapture-$component:$instance"
container="rapture-$component-$instance"
label="im.rapture.ci.smoke-instance"
cleanup() {
  local result="$?" info container_id owner
  if info="$(docker inspect --type container --format "{{.Id}} {{index .Config.Labels \"$label\"}}" "$container" 2>/dev/null)" &&
      read -r container_id owner <<< "$info" &&
      [[ "$container_id" =~ ^[a-f0-9]{64}$ && "$owner" == "$instance" ]]; then
    if [[ "$result" != 0 ]]; then
      docker logs "$container_id" >&2 || true
    fi
    docker rm --force --volumes "$container_id" >/dev/null || true
  fi
  docker image rm "$image" >/dev/null 2>&1 || true
  rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

docker build "${build[@]}" -t "$image" .
run_options=(--name "$container" --label "$label=$instance" --cap-drop=ALL --security-opt=no-new-privileges)
if [[ "$component" == gateway ]]; then
  docker run --rm "${run_options[@]}" "$image" \
    sh -ec 'test "$(id -u)" = 1000; test -w /data; yarn tsx --version'
  exit
fi

if [[ "$component" == bots ]]; then
  docker run --rm "${run_options[@]}" --network none --entrypoint sh "$image" \
    -ec 'test "$(id -u):$(id -g)" = 1000:1000; rm -- "$(mktemp "$BOT_STATE_DIR/smoke.XXXXXX")"'
  status=0
  output="$(docker run --rm "${run_options[@]}" --network none "$image" 2>&1)" || status=$?
  if [[ "$status" != 1 || "$output" != '[rapture-full-bots] Hosted startup requires RAPTURE_FULL_BOTS=1' ]]; then
    printf 'Expected offline full bot startup to refuse missing opt-in (exit 1); got exit %s.\n%s\n' "$status" "$output" >&2
    exit 1
  fi
  printf '%s\n' "$output"
  exit
fi

docker run --detach "${run_options[@]}" --publish 127.0.0.1::8080 "$image"
binding="$(docker port "$container" 8080/tcp)"
if [[ ! "$binding" =~ ^127\.0\.0\.1:[0-9]+$ ]]; then
  printf 'Expected a loopback binding for the HTTP smoke check.\n' >&2
  exit 1
fi
origin="http://$binding"

if [[ "$component" == marketing ]]; then
  curl --fail --silent --show-error --retry 8 --retry-all-errors "$origin/" -o /dev/null
  python3 marketing/check-public-site.py "$origin"
  exit
fi

curl --fail --silent --show-error --retry 8 --retry-all-errors "$origin/manifest.json" |
  jq -e '.name == "Rapture" and .id == "/" and .display == "standalone"'
curl --fail --silent --show-error --compressed \
  -H 'Via: 1.1 google' -H 'Accept-Encoding: gzip' \
  --dump-header "$scratch/sw.headers" \
  -o "$scratch/sw.gz-decoded.js" "$origin/sw.js"
grep -i '^Content-Encoding: gzip[[:space:]]*$' "$scratch/sw.headers"
grep -i '^Vary: Accept-Encoding[[:space:]]*$' "$scratch/sw.headers"
curl --fail --silent --show-error \
  -H 'Via: 1.1 google' -H 'Accept-Encoding: identity' \
  -o "$scratch/sw.identity.js" "$origin/sw.js"
cmp "$scratch/sw.gz-decoded.js" "$scratch/sw.identity.js"
# Static /docs/ are hosted on the marketing site (rapture.im/docs/), not bundled in the PWA image.
test "$(curl --silent --show-error -o /dev/null -w '%{http_code}' "$origin/docs/")" = 404
# Retired /sign-in returns 404; /connect serves browser-connect/1 popup without COOP: same-origin.
test "$(curl --silent --show-error -o /dev/null -w '%{http_code}' "$origin/sign-in")" = 404
curl --fail --silent --show-error \
  --dump-header "$scratch/root.headers" \
  -o /dev/null "$origin/"
grep -qi '^Content-Security-Policy:' "$scratch/root.headers"
grep -qi "default-src 'none'" "$scratch/root.headers"
grep -qi "frame-ancestors 'none'" "$scratch/root.headers"
grep -qi '^X-Content-Type-Options:[[:space:]]*nosniff' "$scratch/root.headers"
grep -qi '^Referrer-Policy:[[:space:]]*no-referrer' "$scratch/root.headers"
grep -qi '^X-Frame-Options:[[:space:]]*DENY' "$scratch/root.headers"
grep -qi '^Permissions-Policy:' "$scratch/root.headers"
grep -qi '^Strict-Transport-Security:[[:space:]]*max-age=31536000; includeSubDomains' "$scratch/root.headers"
curl --fail --silent --show-error \
  --dump-header "$scratch/connect.headers" \
  -o "$scratch/connect.html" "$origin/connect"
grep -Fq 'id="frank-connect"' "$scratch/connect.html"
grep -qi '^Cache-Control:[[:space:]]*no-store' "$scratch/connect.headers"
grep -qi '^Referrer-Policy:[[:space:]]*no-referrer' "$scratch/connect.headers"
grep -qi '^X-Content-Type-Options:[[:space:]]*nosniff' "$scratch/connect.headers"
grep -qi '^X-Frame-Options:[[:space:]]*DENY' "$scratch/connect.headers"
grep -qi '^Permissions-Policy:' "$scratch/connect.headers"
grep -qi '^Strict-Transport-Security:[[:space:]]*max-age=31536000; includeSubDomains' "$scratch/connect.headers"
grep -qi "frame-ancestors 'none'" "$scratch/connect.headers"
! grep -qi '^Cross-Origin-Opener-Policy:[[:space:]]*same-origin[[:space:]]*$' "$scratch/connect.headers"
