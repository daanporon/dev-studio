#!/usr/bin/env bash
# install-preflight.sh — preflight, --check, prune, --skills and the closing line.
set -euo pipefail
unset DS_STATE_ROOT   # a role terminal carries the live state root; this test builds its own world

ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
# shellcheck source=tests/lib/install-setup.sh
. "$ROOT/tests/lib/install-setup.sh"
install_prelude
# Each check runs the rendered line the way cron does, with a stub bin/loop/loop.sh recording what it receives.
LOOP_REAL="$TMP/loop.sh.real"; cp "$REPO/bin/loop/loop.sh" "$LOOP_REAL"
LOOP_LOG="$TMP/loop-stub.log"
cat > "$REPO/bin/loop/loop.sh" <<FAKE
#!/usr/bin/env bash
printf '%s|%s\n' "\$1" "\${ORCA_USER_DATA_PATH-UNSET}" >> "$LOOP_LOG"
printf '%s\n' "\${DS_ORCA_CLI_BIN_DIR-UNSET}" > "$TMP/loop-cli.log"
FAKE
# A working unit: both carry the path, by the same rules, since cron can reach the line without a session.
( cd "$REPO" && ORCA_USER_DATA_PATH="$HOME/.config/orca" PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
line_gives "the default path on a working unit" UNSET
if loop_line | grep -qF ORCA_USER_DATA_PATH; then bad "the default should clear the line on a working unit too: $(loop_line)"; else good; fi
( cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
line_gives "no path on a working unit" UNSET
: > "$LOOP_LOG"
( cd "$REPO" && ORCA_USER_DATA_PATH="$TMP/it's 100%" PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
if [ ! -s "$LOOP_LOG" ]; then good; else bad "a working unit restarts through systemd, not --stop: $(cat "$LOOP_LOG")"; fi
line_gives "a custom path on a working unit" "$TMP/it's 100%"
if [ "$(orca_line)" = "Environment=\"ORCA_USER_DATA_PATH=$TMP/it's 100%%\"" ]; then good; else bad "the unit should carry the path too: $(cat "$UNIT")"; fi
( cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
line_gives "a working unit without the variable" "$TMP/it's 100%"
( cd "$REPO" && ORCA_USER_DATA_PATH="$TMP/newer" PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
line_gives "a working unit with another path" "$TMP/newer"
if [ "$(grep -c 'bin/loop/loop.sh' "$CRONTAB")" = 1 ]; then good; else bad "a working unit's reruns should leave one line: $(cat "$CRONTAB")"; fi
# No systemd user session: no unit, and the cron line (which then starts the loop) still goes in.
fresh_host; rm -f "$UNIT"
out="$(cd "$REPO" && FAKE_NOSYSTEMD=1 PATH="$STUB" ./bin/host/install.sh "$DEST" 2>&1)"
if [ ! -e "$UNIT" ] && [ "$(grep -c 'bin/loop/loop.sh' "$CRONTAB")" = 1 ]; then good; else bad "without systemd: no unit, one cron line: $out"; fi
if grep -qF 'the cron line starts it' <<<"$out" && [ ! -e "$REPO/state/loop.pid" ]; then good; else bad "without systemd the cron line starts the loop, not this terminal: $out"; fi
# Preflight runs BEFORE any link: an unreachable runtime fails the install and writes nothing.
mkdir -p "$TMP/home2"
rc=0; out="$(cd "$REPO" && HOME="$TMP/home2" FAKE_ORCA_DOWN=1 PATH="$STUB" ./bin/host/install.sh 2>&1)" || rc=$?
if [ "$rc" -ne 0 ]; then good; else bad "an unreachable runtime should fail the install"; fi
if grep -qF 'not reachable' <<<"$out"; then good; else bad "unreachable runtime should say so: $out"; fi
if [ -e "$TMP/home2/.dev-studio" ] || [ -e "$TMP/home2/.claude" ]; then bad "a failed preflight must write nothing"; else good; fi

# A missing hard prerequisite (jq) fails with a one-line fix.
rc=0; out="$(cd "$REPO" && PATH="$STUB_NOJQ" ./bin/host/install.sh "$DEST" 2>&1)" || rc=$?
if [ "$rc" -ne 0 ]; then good; else bad "a missing jq should fail the install"; fi
if grep -qF "install: 'jq' not found" <<<"$out"; then good; else bad "missing jq should name the fix: $out"; fi

# Soft: no Claude login warns but still installs (exit 0).
rc=0; out="$(cd "$REPO" && FAKE_ORCA_NOACCT=1 PATH="$STUB" ./bin/host/install.sh "$DEST" 2>&1)" || rc=$?
if [ "$rc" -eq 0 ]; then good; else bad "no login is soft — the install should continue"; fi
if grep -qF 'no Claude login found' <<<"$out"; then good; else bad "no login should warn: $out"; fi
# Soft: the system login's credentials file is a real login — no warning.
mkdir -p "$HOME/.claude"; had=0; [ ! -e "$HOME/.claude/.credentials.json" ] || had=1; : > "$HOME/.claude/.credentials.json"
out="$(cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" 2>&1)"
if grep -qF 'no Claude login found' <<<"$out"; then bad "a system login should not warn: $out"; else good; fi
[ "$had" = 1 ] || rm -f "$HOME/.claude/.credentials.json"
# Soft: a login in the accounts table beside the system one counts too — no warning.
# shellcheck source=tests/lib/seed-accounts.sh
. "$ROOT/tests/lib/seed-accounts.sh"
mkdir -p "$TMP/zzds"; seed_claude_accounts "$REPO/state" "zzds:$TMP/zzds"
out="$(cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" 2>&1)"
if grep -qF 'no Claude login found' <<<"$out"; then bad "a listed account should not warn: $out"; else good; fi
seed_claude_accounts "$REPO/state"

# Prune: a dangling checkout link goes; a foreign link, a foreign file, and a live link stay.
ln -s "$REPO/.claude/commands/ds-old.md" "$DEST/ds-old.md"
mkdir -p "$TMP/elsewhere"; ln -s "$TMP/elsewhere/x.md" "$DEST/ds-foreign.md"
printf 'mine\n' > "$DEST/ds-plain.md"
out="$(cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" 2>&1)"
if [ ! -e "$DEST/ds-old.md" ] && [ ! -L "$DEST/ds-old.md" ]; then good; else bad "a dangling checkout link should be pruned"; fi
if grep -qF 'pruned stale ds-old.md' <<<"$out"; then good; else bad "pruning should say what went: $out"; fi
if [ -L "$DEST/ds-foreign.md" ]; then good; else bad "a foreign link must survive pruning"; fi
if [ -f "$DEST/ds-plain.md" ] && [ ! -L "$DEST/ds-plain.md" ]; then good; else bad "a foreign file must survive pruning"; fi
if [ -e "$DEST/ds-fake.md" ]; then good; else bad "a live checkout link must survive pruning"; fi

# --check verifies and changes nothing, even on a fresh HOME. A fresh HOME has no role skills, so
# the run fails (exit 1, naming the system account and the repair) after printing its verdict.
mkdir -p "$TMP/home3"
rc=0; out="$(cd "$REPO" && HOME="$TMP/home3" PATH="$STUB" ./bin/host/install.sh --check 2>&1)" || rc=$?
if [ "$rc" -eq 1 ] && grep -qF 'preflight: ok' <<<"$out"; then good; else bad "--check on a HOME without role skills should print its verdict and exit 1: rc=$rc out=$out"; fi
if grep -qF '⚠ claude[system]: compound-engineering is not installed' <<<"$out" && grep -qF 'bin/host/install-skills.sh' <<<"$out"; then good; else bad "--check should name the broken account + repair: $out"; fi
# ... and the same run on a complete HOME exits 0.
mkdir -p "$TMP/home5/.claude/plugins"; mk_skills_home "$TMP/home5"
rc=0; out="$(cd "$REPO" && HOME="$TMP/home5" PATH="$STUB" ./bin/host/install.sh --check 2>&1)" || rc=$?
if [ "$rc" -eq 0 ] && grep -qF 'claude[system]: skills ok' <<<"$out"; then good; else bad "--check on a complete HOME should exit 0: rc=$rc out=$out"; fi
if [ -z "$(ls -A "$TMP/home3")" ]; then good; else bad "--check must change nothing"; fi
# --check with a missing hard requirement fails, still writing nothing.
mkdir -p "$TMP/home4"
rc=0; out="$(cd "$REPO" && HOME="$TMP/home4" PATH="$STUB_NOJQ" ./bin/host/install.sh --check 2>&1)" || rc=$?
if [ "$rc" -ne 0 ] && grep -qF "install: 'jq' not found" <<<"$out"; then good; else bad "--check should fail on a missing jq: rc=$rc out=$out"; fi
if [ -z "$(ls -A "$TMP/home4")" ]; then good; else bad "--check must change nothing even on failure"; fi
# U262: install.sh is a bash bootstrap for `ds install-ts`. With no bun on PATH or in ~/.bun/bin it stops
# before any install step: one message naming the install line, exit 1, nothing written (HOME, the
# commands dir, the checkout's state), with or without --check.
for args in "$DEST" --check; do
  mkdir -p "$TMP/home-nobun"; fresh_host
  rc=0; out="$(cd "$REPO" && HOME="$TMP/home-nobun" PATH="$STUB_NOBUN" ./bin/host/install.sh "$args" 2>&1)" || rc=$?
  eq "no bun ($args): exit 1" "$rc" 1
  if [ "$(grep -c "install: 'bun' not found" <<<"$out")" -eq 1 ] && grep -qF 'curl -fsSL https://bun.sh/install | bash' <<<"$out" \
    && ! grep -qF 'preflight' <<<"$out"; then good; else bad "no bun ($args): one message naming the install line, no other step: $out"; fi
  if [ -z "$(ls -A "$TMP/home-nobun")" ] && [ ! -e "$REPO/state/.loop-migrated" ] && [ ! -e "$TMP/home-nobun/.dev-studio" ]; then good
  else bad "no bun ($args): nothing may be written"; fi
done

mkdir -p "$HOME/.claude/plugins"; mk_skills_home "$HOME"
# --check requires migrated state and the watchdog, and never repairs either.
fresh_host
rc=0; out="$(cd "$REPO" && PATH="$STUB" ./bin/host/install.sh --check 2>&1)" || rc=$?
if [ "$rc" -ne 0 ] && grep -qF 'loop is not installed' <<<"$out"; then good; else bad "uninstalled loop: rc=$rc $out"; fi
( cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
rc=0; out="$(cd "$REPO" && PATH="$STUB" ./bin/host/install.sh --check 2>&1)" || rc=$?
if [ "$rc" -eq 0 ]; then good; else bad "installed loop must pass --check: rc=$rc $out"; fi
cp "$CRONTAB" "$TMP/installed-cron"
: > "$CRONTAB"
rc=0; out="$(cd "$REPO" && PATH="$STUB" ./bin/host/install.sh --check 2>&1)" || rc=$?
if [ "$rc" -ne 0 ] && grep -qF 'nothing starts the loop' <<<"$out"; then good; else bad "a unit alone lacks the watchdog: rc=$rc $out"; fi
printf '# * * * * * %s/bin/loop/loop.sh --ensure\n' "$REPO" > "$CRONTAB"
rc=0; out="$(cd "$REPO" && PATH="$STUB" ./bin/host/install.sh --check 2>&1)" || rc=$?
if [ "$rc" -ne 0 ]; then good; else bad "a commented watchdog must not pass --check"; fi
cp "$TMP/installed-cron" "$CRONTAB"
cp "$REPO/state/.loop-migrated" "$TMP/migrated-mark"
rm "$REPO/state/.loop-migrated"
rc=0; out="$(cd "$REPO" && PATH="$STUB" ./bin/host/install.sh --check 2>&1)" || rc=$?
if [ "$rc" -ne 0 ] && [ ! -e "$REPO/state/.loop-migrated" ]; then good; else bad "a watchdog alone must fail --check without migrating"; fi
cp "$TMP/migrated-mark" "$REPO/state/.loop-migrated"

# --skills runs bin/host/install-skills.sh; without the flag (or under --check) it never runs.
cat > "$REPO/bin/host/install-skills.sh" <<'SKILLS'
#!/usr/bin/env bash
echo "skills ran" >> "$SKILLS_MARKER"
SKILLS
chmod +x "$REPO/bin/host/install-skills.sh"
export SKILLS_MARKER="$TMP/skills.log"; rm -f "$SKILLS_MARKER"
( cd "$REPO" && PATH="$STUB" ./bin/host/install.sh --skills "$DEST" >/dev/null 2>&1 )
if [ -f "$SKILLS_MARKER" ]; then good; else bad "--skills should run bin/host/install-skills.sh"; fi
rm -f "$SKILLS_MARKER"
( cd "$REPO" && PATH="$STUB" ./bin/host/install.sh --check --skills >/dev/null 2>&1 )
if [ ! -e "$SKILLS_MARKER" ]; then good; else bad "--check must not run the skills installer"; fi
( cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
if [ ! -e "$SKILLS_MARKER" ]; then good; else bad "without --skills the installer must not run"; fi

# Closing line: the exact next step.
out="$(cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" 2>&1)"
if grep -qF 'Next: ~/.dev-studio/bin/ds up <git-url>  (in this shell)' <<<"$out"; then good; else bad "missing the closing next-step line: $out"; fi


# U246: a repeat install starts few processes. A counting bun on the stub PATH logs every start: at most 4 (the
# version line, one backend read for the preflight and every account's config dir, the migration, the skills
# refresh), and wrap-hooks.sh adds none because install.sh hands it the rows.
STUB_COUNT="$TMP/stub-count"; mkdir -p "$STUB_COUNT"
for t in "$STUB"/*; do ln -s "$t" "$STUB_COUNT/${t##*/}"; done
rm "$STUB_COUNT/bun"
printf '#!/usr/bin/env bash\necho "$*" >> "$BUN_COUNT_LOG"\nexec "%s" "$@"\n' "$BUN_REAL" > "$STUB_COUNT/bun"; chmod +x "$STUB_COUNT/bun"
export BUN_COUNT_LOG="$TMP/bun-count.log"
( cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )   # the state a repeat starts from
: > "$BUN_COUNT_LOG"
rc=0; ( cd "$REPO" && PATH="$STUB_COUNT" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 ) || rc=$?
eq "a repeat install succeeds" "$rc" 0
n="$(wc -l < "$BUN_COUNT_LOG")"; echo "install-preflight: a repeat install started $n bun process(es)"
if [ "$n" -le 4 ]; then good; else bad "a repeat install should start at most 4 bun processes, started $n: $(cat "$BUN_COUNT_LOG")"; fi
if grep -q 'backend\|claude-config-dir' <<<"$(grep -c . "$BUN_COUNT_LOG" >/dev/null; awk '{print $2}' "$BUN_COUNT_LOG" | sort | uniq -c | awk '$1>1')"; then bad "no backend verb runs twice in an install: $(cat "$BUN_COUNT_LOG")"; else good; fi

# Orca is a requirement of the backends in use: a PATH with every stub but orca.
STUB_NOORCA="$TMP/stub-noorca"; mkdir -p "$STUB_NOORCA"
for t in "$STUB"/*; do [ "${t##*/}" = orca ] || ln -s "$t" "$STUB_NOORCA/${t##*/}"; done
noorca() { rc=0; out="$(cd "$REPO" && PATH="$STUB_NOORCA" ./bin/host/install.sh "$@" 2>&1)" || rc=$?; }
project_on() { # <label> <studio_backend, empty = orca>
  mkdir -p "$REPO/state/$1"; printf '{"home_repo":"path:/x","studio_backend":"%s"}\n' "$2" > "$REPO/state/$1/dispatcher.json"
}
printf '#!/bin/sh\nexit 0\n' > "$TMP/herdr"; chmod +x "$TMP/herdr"
fresh_host
noorca "$DEST"
eq "no orca, no backend, no project: fails" "$rc" 1
if grep -qF "install: 'orca' not found" <<<"$out"; then good; else bad "should name orca: $out"; fi
noorca --backend orca-lite "$DEST"
eq "no orca, --backend orca-lite: fails" "$rc" 1
printf '{"nestedWorkerMaxDepth": 1}\n' > "$TMP/orca-depth1.json"   # a leftover Orca config must not be read
noorca --backend herdr "$DEST"
eq "no herdr, --backend herdr: fails" "$rc" 1
if grep -qxF "install: 'herdr' not found — bun bin/backend/herdr.ts install" <<<"$out"; then good; else bad "should name the herdr install: $out"; fi
noorca --check --backend herdr
eq "no herdr, --check --backend herdr: fails" "$rc" 1
noorca --backend tmux "$DEST"
eq "no tmux, --backend tmux: fails" "$rc" 1
if grep -qxF "install: 'tmux' not found — install tmux and re-run" <<<"$out"; then good; else bad "should name tmux: $out"; fi
export DS_HERDR_BIN="$TMP/herdr"
DS_ORCA_DATA="$TMP/orca-depth1.json" noorca --backend herdr "$DEST"
eq "no orca, --backend herdr: installs" "$rc" 0
if grep -qE "'orca' not found|not reachable|Nested worker depth" <<<"$out"; then bad "a herdr install should say nothing about Orca: $out"; else good; fi
noorca --check --backend herdr
if grep -qF 'preflight: ok' <<<"$out" && ! grep -qF "'orca' not found" <<<"$out"; then good; else bad "--check --backend herdr should pass the preflight without orca: $out"; fi
project_on zzherdr herdr
noorca "$DEST"
eq "no orca, only a herdr project, no flag: installs" "$rc" 0
project_on zzorca ""
noorca --backend herdr "$DEST"
eq "no orca, an Orca project, --backend herdr: fails" "$rc" 1
if grep -qF "install: 'orca' not found" <<<"$out"; then good; else bad "an Orca project should still need orca: $out"; fi
noorca --backend herd "$DEST"
eq "an unknown --backend: exit 2" "$rc" 2
unset DS_HERDR_BIN
rm -rf "$REPO/state/zzorca"
noorca "$DEST"
eq "a herdr project, no herdr, no flag: fails" "$rc" 1
if grep -qF "install: 'herdr' not found" <<<"$out"; then good; else bad "a herdr project should need herdr: $out"; fi
fresh_host

# Every miss at once, and nothing written: a PATH with neither jq nor crontab, on an empty HOME.
STUB_MISS="$TMP/stub-miss"; mkdir -p "$STUB_MISS"
for t in "$STUB"/*; do case "${t##*/}" in jq|crontab) ;; *) ln -s "$t" "$STUB_MISS/${t##*/}" ;; esac; done
EMPTY_HOME="$TMP/home-empty"; mkdir -p "$EMPTY_HOME"
miss() { rc=0; out="$(cd "$REPO" && HOME="$EMPTY_HOME" PATH="$STUB_MISS" ./bin/host/install.sh "$@" 2>&1)" || rc=$?; }
has_line() { if grep -qxF "$2" <<<"$out"; then good; else bad "$1: no line [$2] in: $out"; fi; }
miss
eq "no jq, no crontab: fails" "$rc" 1
has_line "jq" "install: 'jq' not found — install jq (https://jqlang.github.io/jq/download/) and re-run"
has_line "crontab" "install: 'crontab' not found — install cron: the required loop watchdog runs from it and re-run"
if grep -qF 'one line for this machine' <<<"$out"; then bad "no package manager, no package line: $out"; else good; fi
if [ ! -e "$EMPTY_HOME/.dev-studio" ] && [ ! -e "$EMPTY_HOME/.claude" ] && [ ! -e "$EMPTY_HOME/.config" ] && [ ! -e "$REPO/state" ]; then good; else bad "a failed preflight writes nothing"; fi
manager() { # <package manager> <the command it should print>
  printf '#!/bin/sh\nexit 0\n' > "$STUB_MISS/$1"; chmod +x "$STUB_MISS/$1"
  miss
  has_line "$1" "install: one line for this machine: $2"
  rm "$STUB_MISS/$1"
}
manager apt-get "sudo apt-get install jq cron"
manager dnf "sudo dnf install jq cronie"
manager pacman "sudo pacman -S jq cronie"
manager brew "brew install jq"
printf '#!/bin/sh\nexit 0\n' > "$STUB_MISS/apt-get"; chmod +x "$STUB_MISS/apt-get"
miss --backend tmux
has_line "tmux joins the package line" "install: one line for this machine: sudo apt-get install jq cron tmux"
fresh_host

echo "install-preflight: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
