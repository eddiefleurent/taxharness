#!/usr/bin/env bash
# Worktree helper: symlinks shared dependencies and downloaded form assets.
set -euo pipefail

COMMON_DIR="$(git rev-parse --git-common-dir)"
MAIN_ROOT="$(cd "$COMMON_DIR/.." && pwd)"
CUR_ROOT="$(pwd -P)"

if [ "$CUR_ROOT" = "$MAIN_ROOT" ]; then
  exit 0
fi

git config core.hooksPath .githooks

if [ "$(git config --get fetch.prune 2>/dev/null || true)" != "true" ]; then
  git config fetch.prune true
fi

if [ ! -e "$CUR_ROOT/node_modules" ] && [ -d "$MAIN_ROOT/node_modules" ] && cmp -s "$CUR_ROOT/bun.lock" "$MAIN_ROOT/bun.lock"; then
  ln -s "$MAIN_ROOT/node_modules" "$CUR_ROOT/node_modules"
elif [ ! -e "$CUR_ROOT/node_modules" ]; then
  bun install --frozen-lockfile
fi

if [ ! -e "$CUR_ROOT/assets/forms" ] && [ -d "$MAIN_ROOT/assets/forms" ]; then
  mkdir -p "$CUR_ROOT/assets"
  ln -s "$MAIN_ROOT/assets/forms" "$CUR_ROOT/assets/forms"
fi

VENV_REL="formal/.venv"
if [ ! -e "$CUR_ROOT/$VENV_REL" ] && [ -d "$MAIN_ROOT/$VENV_REL" ]; then
  ln -s "$MAIN_ROOT/$VENV_REL" "$CUR_ROOT/$VENV_REL"
fi
