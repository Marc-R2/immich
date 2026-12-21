#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE_IMAGE="$(awk '/^FROM ghcr.io\/immich-app\/base-server-dev/ {print $2; exit}' "$ROOT/server/Dockerfile")"
NATIVE_IMAGE="${DEXOV_NATIVE_IMAGE:-immich-dexov-native:test}"

# The server imports @immich/native-core (Rust + libvips). Build it with upstream's own Dockerfile stage, so the
# Rust toolchain and libvips are exactly the ones of the release image, and copy the addon into the checkout.
# CI builds that stage itself (cached, shared with the image build) and passes it in DEXOV_NATIVE_IMAGE.
if [ -z "${DEXOV_NATIVE_IMAGE:-}" ]; then
  docker build --file "$ROOT/server/Dockerfile" --target native --tag "$NATIVE_IMAGE" "$ROOT"
fi
rm -rf "$ROOT/native/crates/native_core_node/dist"
docker run --rm --user "$(id -u):$(id -g)" -v "$ROOT/native/crates/native_core_node":/out "$NATIVE_IMAGE" \
  cp -r /usr/src/app/native/crates/native_core_node/dist /out/dist

docker run --rm \
  -v "$ROOT":/usr/src/app \
  -v immich-dexov-pnpm-store:/buildcache/pnpm-store \
  -w /usr/src/app \
  -e CI=1 -e COREPACK_ENABLE_DOWNLOAD_PROMPT=0 -e COREPACK_HOME=/tmp \
  "$BASE_IMAGE" bash -ec '
    npm install --global corepack@latest >/dev/null 2>&1
    corepack enable pnpm
    pnpm config set store-dir /buildcache/pnpm-store
    pnpm --filter @immich/sdk --filter @immich/plugin-sdk --filter @immich/native-core --filter immich install --frozen-lockfile
    pnpm --filter @immich/sdk build
    pnpm --filter @immich/plugin-sdk build
    cd server
    pnpm exec prettier --check .
    pnpm check
    pnpm lint
    pnpm test --run
  '
