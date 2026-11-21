#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE_IMAGE="$(awk '/^FROM ghcr.io\/immich-app\/base-server-dev/ {print $2; exit}' "$ROOT/server/Dockerfile")"

docker run --rm \
  -v "$ROOT":/usr/src/app \
  -v immich-dexov-pnpm-store:/buildcache/pnpm-store \
  -w /usr/src/app \
  -e CI=1 -e COREPACK_ENABLE_DOWNLOAD_PROMPT=0 -e COREPACK_HOME=/tmp \
  "$BASE_IMAGE" bash -ec '
    npm install --global corepack@latest >/dev/null 2>&1
    corepack enable pnpm
    pnpm config set store-dir /buildcache/pnpm-store
    pnpm --filter @immich/sdk --filter @immich/plugin-sdk --filter immich install --frozen-lockfile
    pnpm --filter @immich/sdk build
    pnpm --filter @immich/plugin-sdk build
    cd server
    pnpm check
    pnpm lint
    pnpm test --run
  '
