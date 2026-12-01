#!/usr/bin/env bash
# leak-words-setup.sh — githooks/setup.sh makes sure the private leak word list is there (side-loop-host U44).
# A temp repo holds a copy of githooks/setup.sh and a fake bin/ds; a fake HOME keeps the machine's own list out.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE GIT_OBJECT_DIRECTORY GIT_COMMON_DIR GIT_ALTERNATE_OBJECT_DIRECTORIES
unset DS_LEAK_WORDS DS_MAIN_URL XDG_CONFIG_HOME CLAUDE_PROJECT_DIR
T="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$T"' EXIT
export GIT_CONFIG_NOSYSTEM=1
pass=0; fail=0
good() { pass=$((pass + 1)); }
bad() { fail=$((fail + 1)); echo "  FAIL: $1" >&2; }
eq() { if [ "$2" = "$3" ]; then good; else bad "$1: got [$2], want [$3]"; fi; }

repo="$T/repo"
mkdir -p "$repo/githooks" "$repo/bin"
cp "$ROOT/githooks/setup.sh" "$repo/githooks/setup.sh"
touch "$repo/githooks/pre-commit"
git -C "$repo" init -q
git -C "$repo" config core.hooksPath githooks
# A fake ds: `ds leak-words` answers the planted list, or fails when FAKE_DS_FAIL is set.
cat > "$repo/bin/ds" <<'DS'
#!/bin/sh
[ -z "${FAKE_DS_FAIL:-}" ] || exit 1
[ "$1" = leak-words ] && printf '# planted\nquuxlistword\n'
DS
chmod +x "$repo/bin/ds"

# run <home> [env...]: setup.sh with a clean HOME; prints its output.
run() { local h="$1"; shift; mkdir -p "$h"; env HOME="$h" "$@" sh "$repo/githooks/setup.sh" 2>&1; echo "exit=$?"; }
mode() { stat -c %a "$1" 2> /dev/null || stat -f %Lp "$1"; }

# 1. A list is there: silent.
h1="$T/h1"; mkdir -p "$h1/.config/dev-studio"; printf 'someword\n' > "$h1/.config/dev-studio/leak-words.txt"
eq "list present is silent" "$(run "$h1" DS_MAIN_URL=http://main.example:1)" "exit=0"

# 2. Missing on a side host: fetched, 0600, no word in the output.
h2="$T/h2"
out="$(run "$h2" DS_MAIN_URL=http://main.example:1)"
eq "fetched line" "$out" $'githooks/setup.sh: leak word list fetched from main\nexit=0'
eq "fetched file holds the list" "$(grep -c quuxlistword "$h2/.config/dev-studio/leak-words.txt")" "1"
eq "fetched file mode" "$(mode "$h2/.config/dev-studio/leak-words.txt")" "600"
case "$out" in *quuxlistword*) bad "the output holds a word" ;; *) good ;; esac
eq "no temp file left" "$(ls -A "$h2/.config/dev-studio")" "leak-words.txt"
eq "second run is silent" "$(run "$h2" DS_MAIN_URL=http://main.example:1)" "exit=0"

# 3. Missing, no main to ask: the warning, exit 0.
h3="$T/h3"
out="$(run "$h3")"
eq "warning, no main" "$out" "githooks/setup.sh: no leak word list at $h3/.config/dev-studio/leak-words.txt — every commit and push in this repo will be refused; copy it from your main host"$'\nexit=0'

# 4. Missing, the ask fails: the warning, nothing written.
h4="$T/h4"
out="$(run "$h4" DS_MAIN_URL=http://main.example:1 FAKE_DS_FAIL=1)"
case "$out" in *"no leak word list at"*"exit=0") good ;; *) bad "failed ask: $out" ;; esac
eq "failed ask leaves nothing" "$(ls -A "$h4/.config/dev-studio" 2> /dev/null)" ""

# 5. DS_LEAK_WORDS set: left alone, even on a side host with no file there.
h5="$T/h5"
out="$(run "$h5" DS_MAIN_URL=http://main.example:1 DS_LEAK_WORDS="$T/none.txt")"
case "$out" in *"no leak word list at $T/none.txt"*) good ;; *) bad "DS_LEAK_WORDS: $out" ;; esac
eq "DS_LEAK_WORDS: nothing fetched" "$(test -e "$T/none.txt" && echo yes || echo no)" "no"
eq "DS_LEAK_WORDS: XDG untouched" "$(test -e "$h5/.config" && echo yes || echo no)" "no"

# 6. The old place counts as present.
h6="$T/h6"; mkdir -p "$h6/.dev-studio/state"; printf 'oldword\n' > "$h6/.dev-studio/state/leak-words.txt"
eq "old list is silent" "$(run "$h6" DS_MAIN_URL=http://main.example:1)" "exit=0"

echo "leak-words-setup: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
