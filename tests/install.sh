#!/usr/bin/env bash
# install.sh — pointer link, loop unit and watchdog, Orca data path (first part of the split install tests).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
# shellcheck source=tests/lib/install-setup.sh
. "$ROOT/tests/lib/install-setup.sh"
# A complete skill installation still fails --check without the required loop.
rc=0; out="$(cd "$REPO" && PATH="$STUB" ./bin/host/install.sh --check 2>&1)" || rc=$?
if [ "$rc" -ne 0 ] && grep -qF 'loop is not installed' <<<"$out"; then good; else bad "--check must require the loop: rc=$rc $out"; fi

# Pre-make the pointer as a symlink to the repo, then run install FROM INSIDE that symlink — the
# exact scenario that produced the self-link on the host.
ln -s "$REPO" "$HOME/.dev-studio"
( cd "$HOME/.dev-studio" && PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )

# The pointer must resolve to the REAL repo, not loop back on itself.
resolved="$(cd "$HOME/.dev-studio" 2>/dev/null && pwd -P || echo LOOP)"
if [ "$resolved" = "$REPO" ]; then good; else bad "pointer should resolve to [$REPO], got [$resolved]"; fi
if [ -f "$HOME/.dev-studio/bin/host/install.sh" ]; then good; else bad "pointer not reachable (symlink loop)"; fi
if [ -f "$DEST/ds-fake.md" ]; then good; else bad "command ds-fake.md not linked"; fi

# Running it AGAIN (idempotent) must not break the now-correct link.
( cd "$HOME/.dev-studio" && PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
resolved2="$(cd "$HOME/.dev-studio" 2>/dev/null && pwd -P || echo LOOP)"
if [ "$resolved2" = "$REPO" ]; then good; else bad "re-run should keep target [$REPO], got [$resolved2]"; fi

# Orca nested-worker-depth preflight (read-only). Must handle the SPACE after the colon that
# Python's json.dump writes ("nestedWorkerMaxDepth": 5) — the regression that read empty + errored.
printf '{"settings": {"nestedWorkerMaxDepth": 5}}' > "$TMP/od5.json"
out5="$(cd "$HOME/.dev-studio" && DS_ORCA_DATA="$TMP/od5.json" PATH="$STUB" ./bin/host/install.sh "$DEST" 2>&1)"
if grep -qF 'this host: 5 (ok)' <<<"$out5"; then good; else bad "spaced depth 5 should read 'ok 5', got: $(printf '%s' "$out5" | grep -i 'nested\|integer' | head -1)"; fi
if grep -qF 'integer expression' <<<"$out5"; then bad "preflight errored on a spaced value"; else good; fi
printf '{"settings": {"nestedWorkerMaxDepth": 1}}' > "$TMP/od1.json"
out1="$(cd "$HOME/.dev-studio" && DS_ORCA_DATA="$TMP/od1.json" PATH="$STUB" ./bin/host/install.sh "$DEST" 2>&1)"
if grep -qF 'needs >= 2' <<<"$out1"; then good; else bad "spaced depth 1 should warn"; fi

# The loop is the only driver; retired install options cannot disable it.
fresh_host(){ rm -rf "$REPO/state"; : > "$CRONTAB"; }
for option in --no-loop --no-sweep --sweep; do
  rc=0; out="$(cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$option" "$DEST" 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ] && grep -qF 'the loop is required' <<<"$out"; then good; else bad "retired option $option: rc=$rc $out"; fi
done
fresh_host
rc=0; out="$(cd "$REPO" && FAKE_NOSYSTEMD=1 PATH="$STUB_NOCRON" ./bin/host/install.sh "$DEST" 2>&1)" || rc=$?
if [ "$rc" -ne 0 ] && [ ! -e "$REPO/state/.loop-migrated" ]; then good; else bad "no loop driver must fail installation: rc=$rc $out"; fi
rc=0; out="$(cd "$REPO" && PATH="$STUB_NOCRON" ./bin/host/install.sh "$DEST" 2>&1)" || rc=$?
if [ "$rc" -ne 0 ] && [ ! -e "$REPO/state/.loop-migrated" ] && grep -qF 'required loop watchdog' <<<"$out"; then good; else bad "systemd without cron must fail before migration: rc=$rc $out"; fi

# Bun (the loop, the board) is required and checked, never installed: neither on PATH nor in
# ~/.bun/bin (where its installer puts it) fails the install naming ~/.bun/bin and writes nothing;
# in ~/.bun/bin alone it is found.
mkdir -p "$TMP/home-nobun"
rc=0; out="$( cd "$REPO" && HOME="$TMP/home-nobun" PATH="$STUB_NOBUN" ./bin/host/install.sh 2>&1 )" || rc=$?
if [ "$rc" -ne 0 ]; then good; else bad "no bun should fail the install"; fi
# shellcheck disable=SC2088  # the message names ~/.bun/bin literally
if grep -qF "install: 'bun' not found" <<<"$out" && grep -qF '~/.bun/bin' <<<"$out" && grep -qF 'https://bun.sh/install' <<<"$out"; then good; else bad "no bun should name ~/.bun/bin and the install line: $out"; fi
if [ -z "$(ls -A "$TMP/home-nobun")" ]; then good; else bad "a failed bun preflight must write nothing"; fi
# The bootstrap execs the install on the bun it found: a wrapper in ~/.bun/bin that marks its use.
mkdir -p "$HOME/.bun/bin"; printf '#!/bin/bash\n: > "%s"\nexec "%s" "$@"\n' "$TMP/home-bun-used" "$BUN_REAL" > "$HOME/.bun/bin/bun"; chmod +x "$HOME/.bun/bin/bun"
rm -f "$TMP/home-bun-used"
out="$( cd "$REPO" && PATH="$STUB_NOBUN" ./bin/host/install.sh "$DEST" 2>&1 )" || true
if [ -e "$TMP/home-bun-used" ] && grep -qF "bun: $("$BUN_REAL" --version) (ok)" <<<"$out"; then good; else bad "bun in ~/.bun/bin should be found: $out"; fi
rm -rf "$HOME/.bun"

# The loop installs by default: the systemd user unit rendered for this checkout, enabled and
# started, and one `loop.sh --ensure` cron line however often install runs, other lines kept, and the
# sweep's line gone.
UNIT="$HOME/.config/systemd/user/ds-loop.service"
fresh_host; : > "$SYSTEMCTL_LOG"; rm -f "$UNIT"
printf '0 3 * * * /usr/bin/true\n* * * * * [ -x %s/bin/%s.sh ] && %s/bin/%s.sh\n' "$REPO" sweep "$REPO" sweep > "$CRONTAB"
( cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
if [ "$(grep -c 'bin/loop/loop.sh' "$CRONTAB" 2>/dev/null || true)" = 1 ]; then good; else bad "default install should add one loop cron line: $(cat "$CRONTAB")"; fi
if grep -qF "* * * * * [ -x $REPO/bin/loop/loop.sh ] && PATH=" "$CRONTAB" && grep -qF "$REPO/bin/loop/loop.sh --ensure >> $REPO/state/loop-cron.log 2>&1" "$CRONTAB"; then good; else bad "loop line shape: $(cat "$CRONTAB")"; fi
if [ "$(grep -c 'sweep[.]sh' "$CRONTAB" || true)" = 0 ]; then good; else bad "the switch must take the sweep line out: $(cat "$CRONTAB")"; fi
if grep -qF '/usr/bin/true' "$CRONTAB"; then good; else bad "the switch dropped another crontab line"; fi
if [ -f "$UNIT" ] && grep -qxF "ExecStart=$STUB/bun $REPO/bin/loop/main.ts" "$UNIT" && grep -qxF "Environment=\"DS_STATE_ROOT=$REPO/state\"" "$UNIT"; then good; else bad "unit file should be rendered for this checkout: $(cat "$UNIT" 2>/dev/null || echo missing)"; fi
if grep -qxF "ConditionPathExists=$REPO/bin/loop/main.ts" "$UNIT"; then good; else bad "the unit needs bin/loop/main.ts in its checkout (the rollback): $(cat "$UNIT")"; fi
if grep -v '^#' "$UNIT" | grep -qF '@'; then bad "unit file keeps a template field: $(grep -v '^#' "$UNIT" | grep -F '@')"; else good; fi
if grep -qxF -- '--user daemon-reload' "$SYSTEMCTL_LOG" && grep -qxF -- '--user enable ds-loop.service' "$SYSTEMCTL_LOG" && grep -qxF -- '--user start ds-loop.service' "$SYSTEMCTL_LOG"; then good; else bad "install should reload, enable and start the unit: $(cat "$SYSTEMCTL_LOG")"; fi
( cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
if [ "$(grep -c 'bin/loop/loop.sh' "$CRONTAB")" = 1 ]; then good; else bad "install twice should keep exactly one loop line"; fi
# U37: an install whose crontab text is unchanged makes no `crontab -` call; a refused write keeps an
# existing watchdog line (warning, exit 0) and fails the install when there is no line.
rm -f "$CRONTAB.writes"
( cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
if [ ! -e "$CRONTAB.writes" ]; then good; else bad "an unchanged crontab must not be written: $(cat "$CRONTAB.writes")"; fi
out="$(cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" 2>&1)"
if grep -qF 'loop: crontab line unchanged' <<<"$out"; then good; else bad "an unchanged crontab should say so: $out"; fi
cp "$CRONTAB" "$TMP/crontab.u37"
{ cat "$TMP/crontab.u37"; echo '0 4 * * * /usr/bin/true'; } > "$TMP/crontab.u37b"
sed -i "s#PATH='[^']*'#PATH='/changed/path:/usr/bin'#" "$CRONTAB"
rc=0; out="$(cd "$REPO" && CRONTAB_FAIL=1 PATH="$STUB" ./bin/host/install.sh "$DEST" 2>&1)" || rc=$?
if [ "$rc" -eq 0 ] && grep -qF 'WARNING' <<<"$out" && grep -qF 'Operation not permitted' <<<"$out" && grep -qF 'Full Disk Access' <<<"$out"; then good; else bad "a refused write with a watchdog line should warn and exit 0: rc=$rc $out"; fi
grep -v 'bin/loop/loop.sh' "$CRONTAB" > "$CRONTAB.tmp"; mv "$CRONTAB.tmp" "$CRONTAB"
rc=0; out="$(cd "$REPO" && CRONTAB_FAIL=1 PATH="$STUB" ./bin/host/install.sh "$DEST" 2>&1)" || rc=$?
if [ "$rc" -ne 0 ] && grep -qF 'Operation not permitted' <<<"$out"; then good; else bad "a refused write without a watchdog line must fail: rc=$rc $out"; fi
cp "$TMP/crontab.u37" "$CRONTAB"; rm -f "$CRONTAB.writes" "$TMP/crontab.u37b"
# U185: a pre-move watchdog line (bin/loop.sh, now a shim) is replaced, not doubled, and its CLI pin carries.
# The crontab and unit are put back after, so the pin does not leak into the cases below.
cp "$CRONTAB" "$TMP/crontab.u185"; cp "$UNIT" "$TMP/unit.u185"; rm -f "$UNIT"
printf "0 3 * * * /usr/bin/true\n* * * * * [ -x %s/bin/loop.sh ] && PATH='/pin/cli:/usr/bin' DS_ORCA_CLI_BIN_DIR=/pin/cli %s/bin/loop.sh --ensure >> %s/state/loop-cron.log 2>&1\n" "$REPO" "$REPO" "$REPO" > "$CRONTAB"
( cd "$REPO" && env -u DS_ORCA_CLI_BIN_DIR -u ORCA_CLI_BIN_DIR PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
if [ "$(grep -c 'loop.sh --ensure' "$CRONTAB")" = 1 ] && ! grep -qF "$REPO/bin/loop.sh" "$CRONTAB"; then good; else bad "a pre-U185 loop line should be replaced by the new one: $(cat "$CRONTAB")"; fi
if grep -F "$REPO/bin/loop/loop.sh --ensure" "$CRONTAB" | grep -qF "DS_ORCA_CLI_BIN_DIR='/pin/cli' "; then good; else bad "the old line's CLI pin should carry over: $(cat "$CRONTAB")"; fi
cp "$TMP/crontab.u185" "$CRONTAB"; cp "$TMP/unit.u185" "$UNIT"
# A path containing this checkout path is still a foreign checkout. Both shell-word
# edges must match; quoting a managed path must not prevent its retirement.
retired_path="$(printf '%s/bin/%s.sh' "$REPO" sweep)"
foreign_suffix="* * * * * /mnt/backup$retired_path"
foreign_quoted="* * * * * '/mnt/backup$retired_path'"
foreign_child="* * * * * $retired_path/backup"
foreign_extension="* * * * * $retired_path.old"
foreign_nested="* * * * * $retired_path$retired_path"
managed_quoted="* * * * * '$retired_path'"
managed_double_quoted="* * * * * \"$retired_path\""
managed_after_foreign="* * * * * /mnt/backup$retired_path; $retired_path"
printf '%s\n' "$foreign_suffix" "$foreign_quoted" "$foreign_child" "$foreign_extension" "$foreign_nested" "$managed_quoted" "$managed_double_quoted" "$managed_after_foreign" >> "$CRONTAB"
( cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
for foreign in "$foreign_suffix" "$foreign_quoted" "$foreign_child" "$foreign_extension" "$foreign_nested"; do
  if grep -qxF "$foreign" "$CRONTAB"; then good; else bad "install pruned a foreign cron path: $foreign"; fi
done
for managed in "$managed_quoted" "$managed_double_quoted" "$managed_after_foreign"; do
  if grep -qxF "$managed" "$CRONTAB"; then bad "install retained a managed legacy cron path: $managed"; else good; fi
done
# Remove only the synthetic foreign entries from this fake crontab before the
# remaining install/recovery fixtures assert the absence of legacy jobs.
grep -vF "$retired_path" "$CRONTAB" > "$CRONTAB.tmp"; mv "$CRONTAB.tmp" "$CRONTAB"
# Orca's data path (U50): no path and the default write no line, so the unit reads as the template does;
# a custom path is written, escaped for systemd; a later install without the variable keeps it, the
# default clears it.
orca_line() { grep -F 'ORCA_USER_DATA_PATH' "$UNIT" || true; }
no_orca_line() { # <what>
  if [ -z "$(orca_line)" ] && grep -A1 -F 'Environment="PATH=' "$UNIT" | grep -qxF 'Restart=on-failure'; then good; else bad "$1 should leave the unit without a data path or a gap: $(cat "$UNIT")"; fi
}
rm -f "$UNIT"
( cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
no_orca_line "no path"
( cd "$REPO" && ORCA_USER_DATA_PATH="$HOME/.config/orca" PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
no_orca_line "the default path"
( cd "$REPO" && ORCA_USER_DATA_PATH="$HOME/.config/orca/" PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
no_orca_line "the default path with a trailing slash"
XDG_UNIT="$TMP/xdg/systemd/user/ds-loop.service"
( cd "$REPO" && XDG_CONFIG_HOME="$TMP/xdg" ORCA_USER_DATA_PATH="$TMP/xdg/orca" PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
if [ -f "$XDG_UNIT" ] && ! grep -qF ORCA_USER_DATA_PATH "$XDG_UNIT"; then good; else bad "the default under XDG_CONFIG_HOME should write no line: $(cat "$XDG_UNIT" 2>/dev/null || echo missing)"; fi
( cd "$REPO" && ORCA_USER_DATA_PATH="$TMP/custom orca" PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
if [ "$(orca_line)" = "Environment=\"ORCA_USER_DATA_PATH=$TMP/custom orca\"" ]; then good; else bad "a custom path should be in the unit: $(cat "$UNIT")"; fi
if grep -A1 -F 'Environment="PATH=' "$UNIT" | grep -qF ORCA_USER_DATA_PATH; then good; else bad "the data path line belongs after PATH: $(cat "$UNIT")"; fi
( cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
if [ "$(orca_line)" = "Environment=\"ORCA_USER_DATA_PATH=$TMP/custom orca\"" ]; then good; else bad "an install without the variable should keep the unit's path: $(cat "$UNIT")"; fi
( cd "$REPO" && ORCA_USER_DATA_PATH="$HOME/.config/orca" PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
no_orca_line "going back to the default path"
( cd "$REPO" && ORCA_USER_DATA_PATH='/o/100%"\x' PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
if [ "$(orca_line)" = 'Environment="ORCA_USER_DATA_PATH=/o/100%%\"\\x"' ]; then good; else bad "a custom path should be escaped for systemd: $(orca_line)"; fi
if [ "$(grep -c 'ORCA_DATA_ENV' "$UNIT" || true)" = 0 ]; then good; else bad "the unit keeps the template's data path field: $(cat "$UNIT")"; fi
# A running loop keeps its environment, so a changed path restarts it; an unchanged one does not.
: > "$SYSTEMCTL_LOG"
( cd "$REPO" && ORCA_USER_DATA_PATH="$TMP/other" PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
if grep -qxF -- '--user try-restart ds-loop.service' "$SYSTEMCTL_LOG"; then good; else bad "a changed path should restart a running loop: $(cat "$SYSTEMCTL_LOG")"; fi
: > "$SYSTEMCTL_LOG"
( cd "$REPO" && ORCA_USER_DATA_PATH="$TMP/other" PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
( cd "$REPO" && PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
if grep -qF try-restart "$SYSTEMCTL_LOG"; then bad "an unchanged path should not restart the loop: $(cat "$SYSTEMCTL_LOG")"; else good; fi
: > "$SYSTEMCTL_LOG"
( cd "$REPO" && ORCA_USER_DATA_PATH="$HOME/.config/orca" PATH="$STUB" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
if grep -qxF -- '--user try-restart ds-loop.service' "$SYSTEMCTL_LOG"; then good; else bad "clearing the path should restart a running loop: $(cat "$SYSTEMCTL_LOG")"; fi

# --- leak hooks (public-readiness U11): the repo turns its own hooks on, so the install never touches a clone ---
# A stub with real git, the checkout made a clone of a dev-studio origin (its main carries tests/leak-guard.sh) and
# a home_repo clone of it: the install and --check change no clone's git config and say nothing about leak hooks.
STUB_GIT="$TMP/stub-git"; mkdir -p "$STUB_GIT"
for t in "$STUB"/*; do ln -s "$t" "$STUB_GIT/${t##*/}"; done
rm "$STUB_GIT/git"; ln -s "$(command -v git)" "$STUB_GIT/git"
lg() { env -u GIT_DIR -u GIT_INDEX_FILE -u GIT_WORK_TREE GIT_CONFIG_NOSYSTEM=1 git -c user.name=t -c user.email=t@example.com "$@"; }
w="$TMP/seed-ds"; lg init -q -b main "$w"; echo r > "$w/README.md"; mkdir -p "$w/tests"; echo g > "$w/tests/leak-guard.sh"
lg -C "$w" add -A && lg -C "$w" commit -qm root && lg init -q --bare -b main "$TMP/ds-origin.git" && lg -C "$w" push -q "$TMP/ds-origin.git" main
lg -C "$REPO" init -q -b main && lg -C "$REPO" remote add origin "$TMP/ds-origin.git" && lg -C "$REPO" fetch -q origin \
  && lg -C "$REPO" remote set-head origin main
lg clone -q "$TMP/ds-origin.git" "$TMP/home-ds"
mkdir -p "$REPO/state/pa"
printf '{"home_repo":"path:%s"}\n' "$TMP/home-ds" > "$REPO/state/pa/dispatcher.json"
hooks_cfg() { lg -C "$1" config --get-regexp '^core\.hookspath$' || true; }
out="$(cd "$REPO" && PATH="$STUB_GIT" ./bin/host/install.sh --check 2>&1)" || true
if grep -qi 'leak' <<<"$out"; then bad "--check should say nothing about leak hooks: $out"; else good; fi
( cd "$REPO" && PATH="$STUB_GIT" ./bin/host/install.sh "$DEST" >/dev/null 2>&1 )
eq "the install leaves the host checkout's git config alone" "$(hooks_cfg "$REPO")" ""
eq "the install leaves a dev-studio home_repo's git config alone" "$(hooks_cfg "$TMP/home-ds")" ""
rm -rf "$REPO/.git" "$REPO/state/pa"

# --- a Mac: the loop as a LaunchAgent in the desktop session, the cron line its watchdog ---
# Fake launchctl: $MAC/desktop is a login on the desktop, $MAC/<label> a loaded job. loop.sh only logs its calls here;
# what it does with launchd is tests/loop/loop-launchd.test.ts.
MAC="$TMP/mac"; STUB_MAC="$TMP/stub-mac"; mkdir -p "$MAC" "$STUB_MAC"
for t in "$STUB"/*; do ln -s "$t" "$STUB_MAC/${t##*/}"; done
cat > "$STUB_MAC/launchctl" <<FAKE
#!/bin/sh
echo "\$*" >> "$MAC/calls"
[ -f "$MAC/desktop" ] || exit 125
case "\$1 \$2" in
  "print gui/"*/*) [ -f "$MAC/\${2##*/}" ];;
  "bootout gui/"*/*) rm "$MAC/\${2##*/}";;
esac
FAKE
chmod +x "$STUB_MAC/launchctl"
cp -r "$ROOT/launchd" "$REPO/launchd"
mv "$REPO/bin/loop/loop.sh" "$TMP/loop.sh.real"
printf '#!/bin/sh\necho "$*" >> "%s"\n' "$LOOP_LOG" > "$REPO/bin/loop/loop.sh"; chmod +x "$REPO/bin/loop/loop.sh"
AGENTS="$HOME/Library/LaunchAgents"; PLIST="$AGENTS/ds-loop.plist"
rm -f "$UNIT"; fresh_host
mac_install() { # [VAR=value…] — sets $out
  : > "$LOOP_LOG"
  out="$(cd "$REPO" && env PATH="$STUB_MAC" DS_PLATFORM=darwin FAKE_NOSYSTEMD=1 "$@" ./bin/host/install.sh "$DEST" 2>&1)" || bad "the install on a Mac failed: $out"
}
says() { if grep -qF -- "$2" <<<"$out"; then good; else bad "$1: $out"; fi; }
plist_there() { if [ -f "$PLIST" ]; then echo yes; else echo no; fi; }

# Nobody at the desktop (an SSH-only Mac): as before.
mac_install
eq "an SSH-only Mac gets no LaunchAgent" "$(plist_there)" no
says "an SSH-only Mac keeps its cron loop" "loop: the cron line starts it within a minute."
if loop_line | grep -qF -- '--ensure' && ! grep -qF DS_LOOP_LAUNCHD "$CRONTAB"; then good; else bad "an SSH-only Mac keeps a plain cron line: $(cat "$CRONTAB")"; fi

# Somebody is logged in: the plist is written, the loop reloaded with it, and an unchanged one is left alone.
: > "$MAC/desktop"
mac_install
eq "a Mac with a desktop session gets the LaunchAgent" "$(plist_there)" yes
eq "the changed LaunchAgent is loaded" "$(cat "$LOOP_LOG")" --ensure
if [ -f "$REPO/state/loop/launchd.reload" ]; then good; else bad "a changed plist should ask for a reload"; fi
if grep -qF "<key>DS_STATE_ROOT</key><string>$REPO/state</string>" "$PLIST" && grep -qF "<string>$REPO/bin/loop/main.ts</string>" "$PLIST"; then good; else bad "the plist should name this checkout and its state: $(cat "$PLIST")"; fi
if grep -q '@[A-Z_]*@' "$PLIST"; then bad "the plist keeps a template field: $(cat "$PLIST")"; else good; fi
if loop_line | grep -qF -- '--ensure'; then good; else bad "cron should stay the watchdog: $(cat "$CRONTAB")"; fi
rm "$REPO/state/loop/launchd.reload"; : > "$MAC/ds-loop"
mac_install
says "an unchanged LaunchAgent is left alone" "loop: LaunchAgent unchanged"
if [ -f "$REPO/state/loop/launchd.reload" ]; then bad "an unchanged plist should not be reloaded"; else good; fi
mac_install ORCA_USER_DATA_PATH="$TMP/a & b"
if grep -qF "<key>ORCA_USER_DATA_PATH</key><string>$TMP/a &amp; b</string>" "$PLIST"; then good; else bad "the plist should carry a custom data path: $(cat "$PLIST")"; fi
eq "a changed data path is loaded, not left to a stop" "$(cat "$LOOP_LOG")" --ensure
mac_install
says "a shell without the data path keeps it" "loop: LaunchAgent unchanged"

# An update that holds the checkout restarts the loop itself.
printf '{"pid":%s}\n' "$$" > "$REPO/state/loop/host-update.hold"
mac_install ORCA_USER_DATA_PATH="$HOME/.config/orca"
eq "under an update the install starts nothing" "$(cat "$LOOP_LOG")" ""
rm "$REPO/state/loop/host-update.hold"

# --check reads the PATH from the plist, as it does from the unit.
mkdir -p "$TMP/orca-cli"; ln -s "$STUB/orca" "$TMP/orca-cli/orca"
out="$(cd "$REPO" && env PATH="$STUB_MAC" DS_PLATFORM=darwin FAKE_NOSYSTEMD=1 DS_ORCA_CLI_BIN_DIR="$TMP/orca-cli" ./bin/host/install.sh --check 2>&1)" || true
says "--check names a LaunchAgent on an older orca" "the loop's LaunchAgent resolves 'orca' to $STUB_MAC/orca"
mac_install DS_ORCA_CLI_BIN_DIR="$TMP/orca-cli"
out="$(cd "$REPO" && env PATH="$STUB_MAC" DS_PLATFORM=darwin FAKE_NOSYSTEMD=1 DS_ORCA_CLI_BIN_DIR="$TMP/orca-cli" ./bin/host/install.sh --check 2>&1)" || true
if grep -qF "resolves 'orca'" <<<"$out"; then bad "--check should accept the LaunchAgent: $out"; else good; fi

# Logged out: the installed one stays and waits for the next login.
rm "$MAC/desktop"
mac_install
eq "a logout keeps the LaunchAgent" "$(plist_there)" yes
says "a logout says when the loop starts" "it starts at the next desktop login."
eq "nothing is started without a desktop" "$(cat "$LOOP_LOG")" ""

# The opt-out unloads and removes it, and the cron line remembers it until DS_LOOP_LAUNCHD=1.
: > "$MAC/desktop"
mac_install DS_LOOP_LAUNCHD=0
eq "DS_LOOP_LAUNCHD=0 removes the LaunchAgent" "$(plist_there)" no
if [ -f "$MAC/ds-loop" ]; then bad "DS_LOOP_LAUNCHD=0 should unload the job"; else good; fi
mac_install
eq "a later install keeps the opt-out" "$(plist_there)" no
if loop_line | grep -qF "&& DS_LOOP_LAUNCHD=0 PATH='"; then good; else bad "the cron line should remember the opt-out: $(cat "$CRONTAB")"; fi
mac_install DS_LOOP_LAUNCHD=1
eq "DS_LOOP_LAUNCHD=1 brings it back" "$(plist_there)" yes
eq "and the cron line forgets the opt-out" "$(grep -c 'DS_LOOP_LAUNCHD' "$CRONTAB" || true)" 0

# A main that joins as a side host: its own LaunchAgent replaces main's.
: > "$MAC/ds-loop"; mkdir -p "$REPO/state/link"
printf '{"main":"http://127.0.0.1:9","name":"side-a"}\n' > "$REPO/state/link/host.json"
mac_install
eq "a side host removes main's LaunchAgent" "$(plist_there)" no
if [ -f "$MAC/ds-loop" ]; then bad "a side host should unload main's job"; else good; fi
if grep -qF '<string>--role</string>' "$AGENTS/ds-side-loop.plist" && grep -qF '<string>side</string>' "$AGENTS/ds-side-loop.plist"; then good; else bad "the side LaunchAgent should run the side loop"; fi
eq "the install leaves a side host's first start to ds join" "$(cat "$LOOP_LOG")" ""
mv "$TMP/loop.sh.real" "$REPO/bin/loop/loop.sh"

echo "install: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
