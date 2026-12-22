#!/usr/bin/env bash
# send-peer.sh — cross-squad delivery on a loop root: a send to a Thinker or Lead is a loop.db message row,
# logged with its id in cross-squad.md; --ruling also journals both Leads. Unknown, closed, non-Thinker/Lead
# and own-squad targets are exit 2 with no row and no line. Temp state root; never touches ~/.dev-studio.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export OPEN_DB="$ROOT/tests/lib/open-db.ts"
. "$ROOT/tests/lib/state-root.sh"  # temp DS_STATE_ROOT: no write to the live state (U253)
unset DS_LOOP_CHILD DS_WHO DS_MEMBER DS_GEN
LBL="zzpeer_$$"; SD="$DS_STATE_ROOT/$LBL"
state_root_on_exit 'rm -rf "$SD"'
PASS=0; FAIL=0
check() { if [ "$2" = "$3" ]; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); printf 'FAIL: %s\n  expected: %s\n  actual:   %s\n' "$1" "$2" "$3" >&2; fi; }
loglines() { if [ -f "$SD/cross-squad.md" ]; then wc -l < "$SD/cross-squad.md" | tr -d ' '; else echo 0; fi; }
rows() { bun -e 'const {openDb}=require(process.env.OPEN_DB);const d=openDb(process.argv[1]);console.log(d.query("SELECT COUNT(*) FROM messages").values()[0][0])' "$DS_STATE_ROOT/loop.db"; }

mkdir -p "$SD/squads"
: > "$DS_STATE_ROOT/.loop-migrated"
printf '{"status":"running","members":[{"role":"lead","suffix":"","wt":"wtAL"},{"role":"thinker","suffix":"","wt":"wtAT"}]}' > "$SD/squads/a.json"
printf '{"status":"running","members":[{"role":"lead","suffix":"","wt":"wtBL"},{"role":"thinker","suffix":"","wt":"wtBT"},{"role":"builder","suffix":"u1","wt":"wtBU"}]}' > "$SD/squads/b.json"
printf '{"status":"closed","members":[{"role":"thinker","suffix":"","wt":"wtCT"}]}' > "$SD/squads/c.json"
SP() { "$ROOT/bin/role/send-peer.sh" "$@"; }

SP b thinker "need api" "what field?" --project "$LBL" --from a/thinker >/dev/null 2>&1; rc=$?
check "thinker send exits 0" "0" "$rc"
check "one message row" "1" "$(rows)"
check "log line names from, to, subject, msg" "1" "$(grep -c -- 'a/thinker → b/thinker \[need api\] msg#1$' "$SD/cross-squad.md")"
check "a plain send journals nothing" "no" "$([ -d "$SD/journals" ] && echo yes || echo no)"

SP b thinker "api shape" "use field X" --project "$LBL" --from a/thinker --ruling >/dev/null 2>&1; rc=$?
check "ruling exits 0" "0" "$rc"
check "ruling log line carries the body" "1" "$(tail -n1 "$SD/cross-squad.md" | grep -cF 'RULING: use field X')"
check "ruling journaled in the from-Lead journal" "1" "$(grep -cF '[decision] use field X — peer ruling with b — cross-squad.md' "$SD/journals/a-lead.md")"
check "ruling journaled in the to-Lead journal" "1" "$(grep -cF '[decision] use field X — peer ruling with a — cross-squad.md' "$SD/journals/b-lead.md")"

n="$(loglines) $(rows)"
SP nope thinker s b --project "$LBL" --from a/thinker >/dev/null 2>&1; check "unknown squad -> exit 2" "2" "$?"
SP c thinker s b --project "$LBL" --from a/thinker >/dev/null 2>&1; check "closed squad -> exit 2" "2" "$?"
SP b reviewer s b --project "$LBL" --from a/thinker >/dev/null 2>&1; check "unknown role -> exit 2" "2" "$?"
out="$(SP b builder-u1 s b --project "$LBL" --from a/thinker 2>&1)"; rc=$?
check "builder target -> exit 2" "2" "$rc"
check "builder target says ask your Lead" "1" "$(printf '%s' "$out" | grep -c 'ask your Lead')"
out="$(SP a thinker s b --project "$LBL" --from a/thinker 2>&1)"; rc=$?
check "same-squad worker -> exit 2" "2" "$rc"
check "same-squad hint names send-role" "1" "$(printf '%s' "$out" | grep -c 'send-role.sh')"
check "refusals: no row and no line" "$n" "$(loglines) $(rows)"

check "no direct orca call" "0" "$(grep -vE '^[[:space:]]*#' "$ROOT/bin/role/send-peer.sh" | grep -cE 'orca[[:space:]]')"

echo "send-peer: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
