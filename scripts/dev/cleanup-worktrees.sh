#!/usr/bin/env bash
set -euo pipefail

DRY_RUN=0

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --skip-cwd) ;;
    -h|--help)
      printf 'usage: %s [--dry-run] [--skip-cwd]\n' "$0"
      exit 0
      ;;
    *)
      printf 'cleanup-worktrees: unknown option: %s\n' "$arg" >&2
      exit 2
      ;;
  esac
done

COMMON_DIR="$(git rev-parse --git-common-dir)"
MAIN_ROOT="$(cd "$COMMON_DIR/.." && pwd -P)"
PWD_REAL="$(pwd -P)"
CUR_TOP="$(git rev-parse --show-toplevel 2>/dev/null || printf '%s' "$PWD_REAL")"
CUR_ROOT="$(cd "$CUR_TOP" && pwd -P)"

contains_line() {
  local needle="$1"
  local haystack="$2"
  [ -n "$haystack" ] && grep -Fxq -- "$needle" <<<"$haystack"
}

append_line() {
  local current="$1"
  local item="$2"
  if [ -z "$current" ]; then
    printf '%s' "$item"
  else
    printf '%s\n%s' "$current" "$item"
  fi
}

parse_open_pr_heads() {
  python3 -c '
import json, sys
raw = sys.stdin.read().strip()
if not raw:
    sys.exit(0)
for item in json.loads(raw):
    if item.get("isCrossRepository") is True:
        continue
    name = item.get("headRefName")
    if isinstance(name, str) and name:
        print(name)
'
}

parse_closed_pr_tips() {
  python3 -c '
import json, sys
raw = sys.stdin.read().strip()
if not raw:
    sys.exit(0)
for item in json.loads(raw):
    if item.get("isCrossRepository") is True:
        continue
    name = item.get("headRefName")
    oid = item.get("headRefOid")
    if isinstance(name, str) and name and isinstance(oid, str) and oid:
        print(f"{name}\t{oid}")
'
}

if ! git fetch origin --prune >/dev/null 2>&1; then
  printf 'cleanup-worktrees: warning: git fetch origin --prune failed; continuing with cached remote refs\n' >&2
fi

OPEN_PRS=""
CLOSED_PR_TIPS=""
if command -v gh >/dev/null 2>&1; then
  if raw_open="$(gh pr list --state open --limit 500 --json headRefName,isCrossRepository 2>/dev/null)"; then
    OPEN_PRS="$(printf '%s' "$raw_open" | parse_open_pr_heads 2>/dev/null || true)"
  else
    printf 'cleanup-worktrees: warning: could not query open PRs via gh; falling back to local git state\n' >&2
  fi
  if raw_closed="$(gh pr list --state closed --limit 500 --json headRefName,headRefOid,isCrossRepository 2>/dev/null)"; then
    CLOSED_PR_TIPS="$(printf '%s' "$raw_closed" | parse_closed_pr_tips 2>/dev/null || true)"
  fi
else
  printf 'cleanup-worktrees: warning: gh unavailable; skipping PR-state queries\n' >&2
fi

HAS_ORIGIN_MAIN=0
if git rev-parse --verify --quiet refs/remotes/origin/main >/dev/null 2>&1; then
  HAS_ORIGIN_MAIN=1
fi

GONE_BRANCHES="$(
  git for-each-ref --format='%(refname:short)	%(upstream:track)' refs/heads |
    while IFS=$'\t' read -r b track; do
      case "$track" in
        *"[gone]"*) printf '%s\n' "$b" ;;
      esac
    done
)"

is_merged_into_main() {
  local branch="$1"
  [ "$HAS_ORIGIN_MAIN" = "1" ] || return 1
  if git merge-base --is-ancestor "refs/heads/$branch" refs/remotes/origin/main >/dev/null 2>&1; then
    return 0
  fi
  local merge_count
  merge_count="$(git rev-list --merges --count "refs/remotes/origin/main..refs/heads/$branch" 2>/dev/null || printf '1')"
  [ "$merge_count" = "0" ] || return 1
  local cherry_out
  cherry_out="$(git cherry refs/remotes/origin/main "refs/heads/$branch" 2>/dev/null)" || return 1
  case $'\n'"$cherry_out" in
    *$'\n+'*) return 1 ;;
    *) return 0 ;;
  esac
}

matches_closed_pr_tip() {
  local branch="$1"
  local tip
  tip="$(git rev-parse --verify --quiet "refs/heads/$branch" 2>/dev/null || true)"
  [ -n "$tip" ] && contains_line "${branch}	${tip}" "$CLOSED_PR_TIPS"
}

is_t3_managed() {
  case "$1" in */.t3/worktrees/*) return 0 ;; esac
  case "$2" in t3/*) return 0 ;; esac
  return 1
}

cleanup_reason() {
  local branch="$1"
  if [ "$branch" = "main" ] || is_t3_managed "" "$branch" || contains_line "$branch" "$OPEN_PRS"; then
    return 1
  fi
  if is_merged_into_main "$branch"; then
    if contains_line "$branch" "$GONE_BRANCHES"; then
      printf 'gone-merged'
    else
      printf 'merged'
    fi
    return 0
  fi
  if matches_closed_pr_tip "$branch"; then
    if contains_line "$branch" "$GONE_BRANCHES"; then
      printf 'gone-pr-closed'
    else
      printf 'pr-closed'
    fi
    return 0
  fi
  return 1
}

REMOVED_WTS=0
DELETED_BRANCHES=0
SKIPPED_ITEMS=0
DRY_REMOVED_BRANCHES=""

process_worktree() {
  local wt_path="$1"
  local wt_branch="$2"
  local wt_locked="$3"

  [ -n "$wt_path" ] || return 0

  if [ ! -d "$wt_path" ]; then
    SKIPPED_ITEMS=$((SKIPPED_ITEMS + 1))
    return 0
  fi

  local wt_real
  wt_real="$(cd "$wt_path" && pwd -P)"

  if [ "$wt_real" = "$MAIN_ROOT" ]; then
    return 0
  fi

  if [ "$wt_real" = "$CUR_ROOT" ] || [ "$wt_real" = "$PWD_REAL" ]; then
    printf 'skip worktree %s (%s): current working tree\n' "$wt_real" "${wt_branch:-detached}"
    SKIPPED_ITEMS=$((SKIPPED_ITEMS + 1))
    return 0
  fi

  if is_t3_managed "$wt_real" "$wt_branch"; then
    printf 'skip worktree %s (%s): managed by t3\n' "$wt_real" "${wt_branch:-detached}"
    SKIPPED_ITEMS=$((SKIPPED_ITEMS + 1))
    return 0
  fi

  if [ -z "$wt_branch" ]; then
    printf 'skip worktree %s: detached HEAD\n' "$wt_real"
    SKIPPED_ITEMS=$((SKIPPED_ITEMS + 1))
    return 0
  fi

  if [ "$wt_locked" = "1" ]; then
    printf 'skip worktree %s (%s): locked\n' "$wt_real" "$wt_branch"
    SKIPPED_ITEMS=$((SKIPPED_ITEMS + 1))
    return 0
  fi

  if [ "$wt_branch" = "main" ]; then
    return 0
  fi

  if contains_line "$wt_branch" "$OPEN_PRS"; then
    printf 'skip worktree %s (%s): open PR\n' "$wt_real" "$wt_branch"
    SKIPPED_ITEMS=$((SKIPPED_ITEMS + 1))
    return 0
  fi

  local wt_status
  if ! wt_status="$(git -C "$wt_real" status --porcelain 2>/dev/null)"; then
    printf 'skip worktree %s (%s): unable to inspect status\n' "$wt_real" "$wt_branch"
    SKIPPED_ITEMS=$((SKIPPED_ITEMS + 1))
    return 0
  fi

  if [ -n "$wt_status" ]; then
    printf 'skip worktree %s (%s): dirty working tree\n' "$wt_real" "$wt_branch"
    SKIPPED_ITEMS=$((SKIPPED_ITEMS + 1))
    return 0
  fi

  local reason
  if ! reason="$(cleanup_reason "$wt_branch")"; then
    if contains_line "$wt_branch" "$GONE_BRANCHES"; then
      printf 'skip worktree %s (%s): unmerged commits not in origin/main or matching closed PR\n' "$wt_real" "$wt_branch"
      SKIPPED_ITEMS=$((SKIPPED_ITEMS + 1))
    fi
    return 0
  fi

  if [ "$DRY_RUN" = "1" ]; then
    printf '[dry-run] would remove worktree %s (%s: %s)\n' "$wt_real" "$wt_branch" "$reason"
    REMOVED_WTS=$((REMOVED_WTS + 1))
    DRY_REMOVED_BRANCHES="$(append_line "$DRY_REMOVED_BRANCHES" "$wt_branch")"
  else
    if git worktree remove "$wt_real"; then
      printf 'removed worktree %s (%s: %s)\n' "$wt_real" "$wt_branch" "$reason"
      REMOVED_WTS=$((REMOVED_WTS + 1))
    else
      printf 'cleanup-worktrees: warning: failed to remove worktree %s (%s)\n' "$wt_real" "$wt_branch" >&2
      SKIPPED_ITEMS=$((SKIPPED_ITEMS + 1))
    fi
  fi
}

wt_path=""
wt_branch=""
wt_locked=0
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    worktree\ *)
      if [ -n "$wt_path" ]; then
        process_worktree "$wt_path" "$wt_branch" "$wt_locked"
      fi
      wt_path="${line#worktree }"
      wt_branch=""
      wt_locked=0
      ;;
    branch\ refs/heads/*)
      wt_branch="${line#branch refs/heads/}"
      ;;
    locked*)
      wt_locked=1
      ;;
    "")
      if [ -n "$wt_path" ]; then
        process_worktree "$wt_path" "$wt_branch" "$wt_locked"
      fi
      wt_path=""
      wt_branch=""
      wt_locked=0
      ;;
  esac
done < <(git worktree list --porcelain)

if [ -n "$wt_path" ]; then
  process_worktree "$wt_path" "$wt_branch" "$wt_locked"
fi

if [ "$DRY_RUN" = "1" ]; then
  git worktree prune --dry-run --verbose || true
else
  git worktree prune
fi

CHECKED_OUT_BRANCHES=""
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    branch\ refs/heads/*)
      b="${line#branch refs/heads/}"
      if [ "$DRY_RUN" = "1" ] && contains_line "$b" "$DRY_REMOVED_BRANCHES"; then
        continue
      fi
      CHECKED_OUT_BRANCHES="$(append_line "$CHECKED_OUT_BRANCHES" "$b")"
      ;;
  esac
done < <(git worktree list --porcelain)

while IFS= read -r branch || [ -n "$branch" ]; do
  [ -n "$branch" ] || continue
  if [ "$branch" = "main" ] || is_t3_managed "" "$branch"; then
    continue
  fi
  if contains_line "$branch" "$CHECKED_OUT_BRANCHES"; then
    continue
  fi
  if contains_line "$branch" "$OPEN_PRS"; then
    continue
  fi
  if ! reason="$(cleanup_reason "$branch")"; then
    if contains_line "$branch" "$GONE_BRANCHES"; then
      printf 'skip branch %s: unmerged commits not in origin/main or matching closed PR\n' "$branch"
      SKIPPED_ITEMS=$((SKIPPED_ITEMS + 1))
    fi
    continue
  fi
  if [ "$DRY_RUN" = "1" ]; then
    printf '[dry-run] would delete branch %s (%s)\n' "$branch" "$reason"
    DELETED_BRANCHES=$((DELETED_BRANCHES + 1))
  else
    if git branch -D "$branch" >/dev/null 2>&1; then
      printf 'deleted branch %s (%s)\n' "$branch" "$reason"
      DELETED_BRANCHES=$((DELETED_BRANCHES + 1))
    else
      printf 'cleanup-worktrees: warning: failed to delete branch %s (%s)\n' "$branch" "$reason" >&2
      SKIPPED_ITEMS=$((SKIPPED_ITEMS + 1))
    fi
  fi
done < <(git for-each-ref --format='%(refname:short)' refs/heads)

if [ "$DRY_RUN" = "1" ]; then
  printf 'cleanup-worktrees [dry-run]: %d worktree(s) would be removed, %d branch(es) would be deleted, %d skipped\n' "$REMOVED_WTS" "$DELETED_BRANCHES" "$SKIPPED_ITEMS"
else
  printf 'cleanup-worktrees: removed %d worktree(s), deleted %d branch(es), skipped %d\n' "$REMOVED_WTS" "$DELETED_BRANCHES" "$SKIPPED_ITEMS"
fi
