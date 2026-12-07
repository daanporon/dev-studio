#!/usr/bin/env bash
# up-empty-repo.sh — `ds up` on a repo with no commits stops before saving anything and says how to push one; once a
# commit is on origin, the same line checks it out in the clone it already has. The install and the loop are stood in
# for (DS_UP_INSTALL_CHECK, DS_UP_LOOP); with no Studio started, `ds up` waits out DS_UP_START_WAIT_S, so the pushed
# cases look at what it made, not at its exit code.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=tests/lib/state-root.sh
. "$ROOT/tests/lib/state-root.sh"
tmp="$(mktemp -d)"
pass=0; fail=0
good() { pass=$((pass + 1)); }
bad() { echo "FAIL: $1"; fail=$((fail + 1)); }
check() { if [ "$2" = "$3" ]; then good; else bad "$1"; echo "  expected: $2"; echo "  actual:   $3"; fi; }
has() { if grep -qF -- "$2" <<<"$3"; then good; else bad "$1"; echo "  wanted: $2"; echo "  in: $3"; fi; }
state_root_on_exit 'rm -rf "$tmp" "$ROOT/repos/zzempty-main" "$ROOT/repos/zzempty-master" "$ROOT/repos/zzempty-dangling"'

unset DS_ROOT DS_MEMBER DS_WT DS_GEN ORCA_TERMINAL_HANDLE HOME_REPO
export DS_WORKTREE_ROOT="$tmp/wts" DS_BIND=127.0.0.1 DS_BOARD_SERVE_WAIT=0 DS_UP_START_WAIT_S=1
export DS_UP_INSTALL_CHECK=true DS_UP_LOOP=true BACKEND=true
up() { "$ROOT/bin/ds" up-ts --no-doctor "$@" 2>&1; }
setting() { "$ROOT/bin/ds" config get "$1" limits.conf worktree_provider 2>/dev/null | jq -r '.value // empty'; }
made() { [ -e "$DS_STATE_ROOT/$1" ] && echo yes || echo no; }

for branch in main master; do
  label="zzempty-$branch" src="$tmp/src/$branch.git"
  git init -q --bare -b "$branch" "$src"
  out="$(up "$src" --backend tmux --worktree git --label "$label")"; rc=$?
  check "$branch, empty: exit 2" "2" "$rc"
  has "$branch, empty: says why" "up: $src has no commits yet" "$out"
  has "$branch, empty: the commands" "commit --allow-empty -m \"Initial commit\" && git -C " "$out"
  has "$branch, empty: the push" "push -u origin HEAD" "$out"
  check "$branch, empty: no project" "no" "$(made "$label")"
  check "$branch, empty: no setting (the default)" "auto" "$(setting "$label")"
  check "$branch, empty: no worktree" "no" "$([ -e "$DS_WORKTREE_ROOT" ] && find "$DS_WORKTREE_ROOT" -name "*$label*" | grep -q . && echo yes || echo no)"

  # The first commit is pushed from elsewhere; the empty clone in repos/<label> is reused.
  git init -q -b "$branch" "$tmp/seed-$branch"
  git -C "$tmp/seed-$branch" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m init
  git -C "$tmp/seed-$branch" push -q "$src" "$branch"
  out="$(up "$src" --backend tmux --worktree git --label "$label")"
  wt="$(jq -r .studio_wt "$DS_STATE_ROOT/$label/dispatcher.json" 2>/dev/null)"
  check "$branch, pushed: the Studio worktree" "yes" "$(case "$wt" in local::"$DS_WORKTREE_ROOT"/*) [ -d "${wt#local::}" ] && echo yes ;; *) echo "no ($wt): $out" ;; esac)"
  check "$branch, pushed: the clone is on it" "$branch" "$(git -C "$ROOT/repos/$label" symbolic-ref --short HEAD)"
  check "$branch, pushed: origin/HEAD set" "origin/$branch" "$(git -C "$ROOT/repos/$label" symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null)"
  check "$branch, pushed: the setting" "git" "$(setting "$label")"
done

# origin has a commit, but its HEAD names a branch it does not have: no advice to push an empty commit.
src="$tmp/src/dangling.git"
git init -q --bare -b master "$src"
git -C "$tmp/seed-main" push -q "$src" main
out="$(up "$src" --backend tmux --label zzempty-dangling)"; rc=$?
check "dangling HEAD: exit 2" "2" "$rc"
has "dangling HEAD: says why" "has commits, but its default branch names none of them" "$out"
check "dangling HEAD: no empty-commit advice" "no" "$(grep -q 'allow-empty' <<<"$out" && echo yes || echo no)"
check "dangling HEAD: no project" "no" "$(made zzempty-dangling)"

# A local repo with no origin: the commit alone.
git init -q "$tmp/lonely"
out="$(up "path:$tmp/lonely" --backend tmux --label zzempty-lonely)"; rc=$?
check "no origin: exit 2" "2" "$rc"
has "no origin: the commit" "commit --allow-empty -m \"Initial commit\"" "$out"
check "no origin: no push" "no" "$(grep -q 'push -u' <<<"$out" && echo yes || echo no)"
check "no origin: no project" "no" "$(made zzempty-lonely)"

echo "up-empty-repo: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
