#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 || ! "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._/:@-]*$ ]]; then
  printf 'Usage: %s LOCAL_RAPTURE_PWA_IMAGE\n' "$0" >&2
  exit 64
fi
image="$1"

unset CDPATH
cd -- "$(dirname "${BASH_SOURCE[0]}")/.."

for tool in curl docker node openssl yarn; do
  command -v "$tool" >/dev/null
done

browser=(node --import tsx app/test/browser/cashweb-sign-in.mjs)
if [[ "$(uname -s)" == Linux && -z "${DISPLAY:-}" ]]; then
  command -v xvfb-run >/dev/null
  browser=(xvfb-run --auto-servernum "${browser[@]}")
fi

yarn --cwd app test:unit:ci -- \
  src/accounts/custody/browser-connect.jest.test.ts \
  src/connect/web.jest.test.ts \
  src-bex/cashweb-sign-in-background.jest.test.ts

scratch_dir="$(mktemp -d)"
container=""
cleanup() {
  if [[ -n "$container" ]]; then
    docker rm --force "$container" >/dev/null || true
  fi
  rm -rf -- "$scratch_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

container="$(docker run --detach --rm --pull=never \
  --cap-drop=ALL --security-opt=no-new-privileges \
  --publish 127.0.0.1::8080 "$image")"
listener="$(docker port "$container" 8080/tcp)"
if [[ ! "$listener" =~ ^127\.0\.0\.1:[0-9]+$ ]]; then
  printf 'Expected an isolated loopback Nginx listener.\n' >&2
  exit 1
fi
export CASHWEB_PWA_NGINX_ORIGIN="http://$listener"

curl --fail --silent --show-error --retry 8 --retry-all-errors --max-time 10 \
  --dump-header "$scratch_dir/connect.headers" \
  --output "$scratch_dir/connect.html" \
  "$CASHWEB_PWA_NGINX_ORIGIN/connect"
grep -Fq 'id="frank-connect"' "$scratch_dir/connect.html"
grep -qi '^Cache-Control:[[:space:]]*no-store' "$scratch_dir/connect.headers"
grep -qi '^Referrer-Policy:[[:space:]]*no-referrer' "$scratch_dir/connect.headers"
if grep -qi '^Cross-Origin-Opener-Policy:[[:space:]]*same-origin[[:space:]]*$' "$scratch_dir/connect.headers"; then
  printf '/connect must not send Cross-Origin-Opener-Policy: same-origin.\n' >&2
  exit 1
fi

export APP_BRAND=rapture
export APP_DIST_DIR="$scratch_dir/pwa"
export APP_EXTENSIONS_DIST_DIR="$scratch_dir/extensions"
export CASHWEB_EXTENSION_DIR="$APP_EXTENSIONS_DIST_DIR/chrome"
mkdir -p -- "$APP_DIST_DIR"
docker cp "$container:/usr/share/nginx/html/." "$APP_DIST_DIR/"
node app/scripts/build-extension.mjs --skip-pwa-build --target=chrome
"${browser[@]}"
