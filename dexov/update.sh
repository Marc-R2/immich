#!/usr/bin/env bash
set -euo pipefail

UPSTREAM=https://github.com/immich-app/immich.git
BRANCH=dexov

usage() {
  echo "usage: dexov/update.sh <upstream tag, e.g. v3.4.3>" >&2
  echo "Rebases the $BRANCH patches onto the tag, runs the server tests and pushes the branch." >&2
  exit 1
}

TARGET="${1:-}"
[ -n "$TARGET" ] || usage

cd "$(dirname "$0")/.."

if [ -n "$(git status --porcelain --untracked-files=no -- . ':!e2e/test-assets')" ]; then
  echo "The working tree has uncommitted changes, commit or stash them first." >&2
  exit 1
fi

git switch "$BRANCH"
CURRENT="v$(jq -r .version server/package.json)"

git fetch --no-tags "$UPSTREAM" "refs/tags/$CURRENT:refs/tags/$CURRENT" "refs/tags/$TARGET:refs/tags/$TARGET"

if [ "$CURRENT" = "$TARGET" ]; then
  echo "$BRANCH is already based on $TARGET."
else
  echo "Rebasing $BRANCH from $CURRENT onto $TARGET ($(git rev-list --count "$CURRENT..$BRANCH") commits)."
  if ! git rebase --onto "$TARGET" "$CURRENT" "$BRANCH"; then
    echo >&2
    echo "The rebase stopped on a conflict. Resolve it, 'git rebase --continue', then run this script again." >&2
    exit 1
  fi
fi

dexov/test.sh

git push --force-with-lease origin "$BRANCH"
echo
echo "Pushed. CI builds ghcr.io/marc-r2/immich-server:$TARGET-dexov; then bump the server and machine-learning"
echo "images to $TARGET in dexov-infra (kubernetes/homelab/apps/immich/kustomization.yaml)."
