#!/usr/bin/env bash
# no-broad-kill-hook.sh — the Bash guard blocks host-wide kills and allows the rest.
# (The broad-kill names below are assembled, never literal: tests/no-broad-kill.sh
# forbids literal pkill/killall in tests.)
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOOK="$ROOT/bin/hooks/no-broad-kill-hook.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

pass=0; fail=0
eq() { if [ "$2" = "$3" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "  FAIL: $1 (want [$3], got [$2])" >&2; fi }

# run <command> — feed the Claude PreToolUse JSON; prints "<rc> <stderr>".
run() {
  local err rc
  err="$(printf '{"tool_name":"Bash","tool_input":{"command":%s}}' "$(printf '%s' "$1" | jq -Rs .)" \
    | bash "$HOOK" 2>&1 >/dev/null)"; rc=$?
  printf '%s %s' "$rc" "$err"
}

PK="pki"; PK+="ll"
KA="killa"; KA+="ll"

# Blocked: the three shapes from the plan, naming ds stop-mine in the reason.
r="$(run "$PK -f \"bun run ship\"")"; eq "broad-pattern kill blocked" "${r%% *}" "2"
eq "broad-pattern reason names ds stop-mine" "$(printf '%s' "$r" | grep -c 'ds stop-mine')" "1"
r="$(run "$KA node")"; eq "all-process kill blocked" "${r%% *}" "2"
eq "all-process reason names ds stop-mine" "$(printf '%s' "$r" | grep -c 'ds stop-mine')" "1"
r="$(run 'kill $(pgrep -f ship.ts)')"; eq "kill fed by pgrep blocked" "${r%% *}" "2"
eq "kill-pgrep reason names ds stop-mine" "$(printf '%s' "$r" | grep -c 'ds stop-mine')" "1"

# Allowed: the four shapes from the plan.
eq "kill <pid> allowed" "$(run 'kill 12345')" "0 "
eq "kill %job allowed" "$(run 'kill %1')" "0 "
eq "ps | grep allowed" "$(run 'ps -ef | grep ship')" "0 "
eq "quoted name allowed" "$(run 'echo "'"$PK"' server"')" "0 "

# The hook is a one-line exec into its port (bin/ds no-broad-kill-hook-ts, U193): every case above and
# below runs the port. The project comes from the role worktree's name.
mkdir -p "$TMP/state/zzkill" "$TMP/ds-zzkill-builder-x"
cmdjson() { printf '{"tool_name":"Bash","tool_input":{"command":%s}}' "$(printf '%s' "$1" | jq -Rs .)"; }
both() { # <name> <payload> — the exit code the hook gives for a project worktree; RC is it
  local out
  out="$(printf '%s' "$2" | DS_STATE_ROOT="$TMP/state" CLAUDE_PROJECT_DIR="$TMP/ds-zzkill-builder-x" bash "$HOOK" 2>&1 >/dev/null; echo "rc=$?")"
  RC="${out##*rc=}"
}
for c in "$PK -f ship" "$KA node" 'kill $(pgrep -f ship.ts)' 'kill `pgrep ship`' 'pgrep -f ship | xargs kill' \
  "sudo $PK x" "/usr/bin/$PK x" "FOO=1 $PK x" "ls; $PK x" 'kill -9 $(pidof node)' 'pidof node | xargs -r kill -9' \
  "echo hi && $KA x" "$(printf 'cd /x\n%s y' "$PK")"; do
  both "$c" "$(cmdjson "$c")"; eq "project worktree blocks: $c" "$RC" "2"
done
for c in 'kill 12345' 'kill %1' 'kill -l' "echo '$PK x'" "echo \"$PK server\"" 'ps -ef | grep ship' \
  "grep $PK notes.txt" 'kill $(cat pid.txt)' 'pgrep -f ship' "$(printf 'echo a\necho b')" '   '; do
  both "$c" "$(cmdjson "$c")"; eq "project worktree allows: $c" "$RC" "0"
done
for p in 'not json' '' '[1,2]' '{"tool_name":"Read","tool_input":{"command":"x"}}' '{"tool_name":"Bash","tool_input":"x"}' \
  '{"tool_name":"Bash","tool_input":{"command":5}}' '{"tool_name":"Bash"}' '{"tool_name":"Bash","tool_input":{"command":null}}'; do
  both "$p" "$p"; eq "fails open on junk: $p" "$RC" "0"
done

# Skipping git hooks: blocked with the hook-skip reason, and the look-alikes allowed.
for c in 'git commit --no-verify -m x' 'git commit -nm x' 'git push --no-verify' 'git -c core.hooksPath=/dev/null commit' \
  'git config core.hooksPath x' 'git config --local core.hooksPath x' 'git -C /x commit -a --no-verify' 'FOO=1 git rebase --no-verify main' \
  'git commit -m x -n' 'git merge --no-verify topic' 'git config --global core.hooksPath /dev/null' 'echo a && git push origin x --no-verify' \
  'git commit "--no-verify" -m x' "git commit '--no-verify'" 'git "-c" core.hooksPath=x commit' 'git config "core.hooksPath" x' 'git config core.hooksPath ""' \
  'git -ccore.hooksPath=x commit' 'sudo git push --no-verify' '/usr/bin/git commit --no-verify' 'git cherry-pick --no-verify x' 'git am --no-verify' 'git revert --no-verify x' \
  'git commit -an' 'git -C x -c CORE.HOOKSPATH=y commit' 'git commit -m a -nm b'; do
  r="$(run "$c")"; eq "hook skip blocked: $c" "${r%% *}" "2"
  eq "hook skip reason: $c" "$(printf '%s' "$r" | grep -c 'skipping git hooks')" "1"
done
for c in 'git commit -m "use --no-verify"' 'git config --get core.hooksPath' 'git config core.hooksPath' 'git log -n 5' 'echo --no-verify' \
  'git commit -m x' 'git commit -am "n"' 'git push origin main' 'git push -n' 'git status -n' 'git commit -m -n' 'git commit -- -n' 'git commit -m "a -n"' "git commit -m 'git -c core.hooksPath=x'"; do
  eq "hook skip allowed: $c" "$(run "$c")" "0 "
done

# Moving the host checkout: HOME is a temp folder whose .dev-studio links to a temp repo.
H="$TMP/home"; REPO="$TMP/hostrepo"; OTHER="$TMP/other"
mkdir -p "$H" "$REPO/bin" "$OTHER"
git -C "$REPO" init -q; git -C "$OTHER" init -q
ln -s "$REPO" "$H/.dev-studio"
REAL="$(cd "$REPO" && pwd -P)"
# at <cwd> <command> — like run, with the payload's cwd.
at() {
  local err rc
  err="$(jq -nc --arg c "$2" --arg d "$1" '{tool_name:"Bash",cwd:$d,tool_input:{command:$c}}' \
    | HOME="$H" bash "$HOOK" 2>&1 >/dev/null)"; rc=$?
  printf '%s %s' "$rc" "$err"
}
moved() { # <name> <cwd> <command> — blocked, and the reason names /ds-update
  local r; r="$(at "$2" "$3")"; eq "host move blocked: $1" "${r%% *}" "2"
  eq "host move reason: $1" "$(printf '%s' "$r" | grep -c '/ds-update')" "1"
}
kept() { eq "host move allowed: $1" "$(at "$2" "$3")" "0 "; }

for v in pull reset checkout switch merge rebase restore clean stash; do
  moved "$v" "$OTHER" "git -C ~/.dev-studio $v"
done
for c in 'git -C ~/.dev-studio reset --hard origin/main' 'git -C $HOME/.dev-studio pull' 'git -C "$HOME/.dev-studio" pull' \
  'git -C ${HOME}/.dev-studio pull' 'git -C "${HOME}/.dev-studio" pull' "git -C $REAL pull" "git -C \"$REAL/bin\" clean -fd" \
  'git -C ~ -C .dev-studio pull' 'git -c a.b=1 -C ~/.dev-studio checkout main' 'cd ~/.dev-studio && git pull' \
  'cd "$HOME/.dev-studio"; git fetch -q; git reset --hard origin/main' "cd $REAL && git switch main" 'pushd ~/.dev-studio && git pull' \
  '(cd ~/.dev-studio && git pull)' 'if true; then git -C ~/.dev-studio pull; fi' 'ls && git -C ~/.dev-studio stash pop'; do
  moved "$c" "$OTHER" "$c"
done
moved "bare reset in the host" "$H/.dev-studio" 'git reset --hard'
moved "bare pull below the host" "$REAL/bin" 'git pull'
for c in 'git -C ~/.dev-studio fetch -q' 'git -C ~/.dev-studio show origin/main:AGENTS.md' 'git -C ~/.dev-studio log --oneline -3' \
  'git -C ~/.dev-studio diff origin/main' 'git -C ~/.dev-studio status' "git -C $OTHER reset --hard" 'git reset --hard' \
  'cd ~/.dev-studio && git log -1' "cd ~/.dev-studio && cd $OTHER && git pull" '(cd ~/.dev-studio && git log -1); git reset --hard' \
  'echo "git -C ~/.dev-studio pull"' 'git -C "$WT" reset --hard'; do
  kept "$c" "$OTHER" "$c"
done
kept "cd out of the host" "$REAL" "cd $OTHER && git reset --hard"
kept "-C out of the host" "$REAL" "git -C $OTHER reset --hard"
git -C "$REPO/bin" init -q
kept "a repo of its own inside the host" "$REAL/bin" 'git reset --hard'

# The wrapper: it execs bin/ds no-broad-kill-hook-ts with DS_ROOT and passes stdin and the exit code on.
mkdir -p "$TMP/co/bin/hooks"
cp "$HOOK" "$TMP/co/bin/hooks/"
printf '#!/usr/bin/env bash\necho "port $*" >&2; exit 7\n' > "$TMP/co/bin/ds"; chmod +x "$TMP/co/bin/ds"
eq "the hook runs its port" "$(cmdjson 'kill 1' | CLAUDE_PROJECT_DIR="$TMP/ds-zzkill-builder-x" bash "$TMP/co/bin/hooks/no-broad-kill-hook.sh" 2>&1; echo "rc=$?")" "$(printf 'port no-broad-kill-hook-ts\nrc=7')"

echo "no-broad-kill-hook: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
