#!/usr/bin/env bash
set -euo pipefail

UPSTREAM=https://github.com/immich-app/immich.git
BRANCH=dexov

usage() {
  echo "usage: dexov/update.sh [<upstream tag, e.g. v4.0.1> | main]   (default: the latest stable release)" >&2
  echo "Rebases the $BRANCH patches onto an upstream release (or main), runs the server tests and pushes the branch." >&2
  exit 1
}

TARGET="${1:-}"
case "$TARGET" in -h | --help) usage ;; esac

cd "$(dirname "$0")/.."

if [ -n "$(git status --porcelain --untracked-files=no -- . ':!e2e/test-assets')" ]; then
  echo "The working tree has uncommitted changes, commit or stash them first." >&2
  exit 1
fi

git switch "$BRANCH"
git fetch origin "$BRANCH"
OLD="$(git rev-parse "origin/$BRANCH")"
git fetch --tags "$UPSTREAM" "+refs/heads/main:refs/remotes/upstream/main"
if [ -z "$TARGET" ]; then
  TARGET="$(git tag -l 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1)"
fi
if [ "$TARGET" = main ]; then
  ONTO=upstream/main
else
  ONTO="refs/tags/$TARGET"
fi

# The patches are the commits of dexov that are on neither upstream main nor an upstream release tag;
# their parent is the old base, whether dexov sat on main or on a release branch.
mapfile -t PATCHES < <(git rev-list --reverse "$BRANCH" --not upstream/main $(git tag -l 'v*'))
if [ "${#PATCHES[@]}" -eq 0 ]; then
  echo "No dexov patches found on $BRANCH." >&2
  exit 1
fi
BASE="$(git rev-parse "${PATCHES[0]}^")"

if [ "$(git rev-parse "$BASE")" = "$(git rev-parse "$ONTO^{commit}")" ]; then
  echo "$BRANCH is already based on $TARGET."
else
  echo "Rebasing ${#PATCHES[@]} commits of $BRANCH from $(git describe --tags "$BASE") onto $TARGET."
  if ! git rebase --onto "$ONTO" "$BASE" "$BRANCH"; then
    echo >&2
    echo "The rebase stopped on a conflict. Resolve it, 'git rebase --continue', then run this script again." >&2
    exit 1
  fi
fi

dexov/test.sh

VERSION="v$(jq -r .version server/package.json)"
if [ "$OLD" = "$(git rev-parse HEAD)" ]; then
  echo "Nothing changed, nothing pushed (and no CI run)."
  exit 0
fi
# CI only runs on dexov-sync-* pushes (tests, then builds and pushes the image); dexov itself starts no run
git push origin "HEAD:refs/heads/$BRANCH-sync-$(date +%F)"
git push origin "$OLD:refs/heads/$BRANCH-backup-$(date +%F)"
git push --force-with-lease origin "$BRANCH"
echo
echo "Pushed. CI builds ghcr.io/marc-r2/immich-server:$VERSION-dexov. For a stable release, bump the server and"
echo "machine-learning images to $VERSION together in dexov-infra (kubernetes/homelab/apps/immich/kustomization.yaml)."
