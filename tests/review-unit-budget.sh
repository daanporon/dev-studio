#!/usr/bin/env bash
# review-unit-budget.sh — part of the review-unit suite (U233): a unit's review budget (review_unit_max); the stubs and
# helpers are in tests/lib/review-unit-prelude.sh.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/tests/lib/review-unit-prelude.sh"
mkdir -p "$SD"
unset DS_LIMIT_REVIEW_UNIT_MAX   # the shipped default (the prelude turns the budget off)

printf 'builder-review claude opus elevate\n' | sed '/^builder-review /{p;s//builder-review-standard /;}' > "$SD/roles.conf"
RQ="$TMP/budget"; RFQ="$RQ/.git/ds-review"; RBQ="$RQ/.git/ds-review-base"; LOGQ="$RQ/.git/ds-review-log"
gq() { git -C "$RQ" -c user.email=t@t -c user.name=t "$@"; }
runq() { : > "$CLAUDE_LOG"; (cd "$RQ" && clear_last_run && "$RU" "$@") 2>"$TMP/q.err" >"$TMP/q.out"; }
qerr() { cat "$TMP/q.err"; }
calls() { grep -c '^args:' "$CLAUDE_LOG"; }
logf() { tail -1 "$LOGQ" | cut -f"$1"; }
head_() { gq rev-parse HEAD; }
qcommit() { mkdir -p "$RQ/$(dirname "$1")"; printf '%s\n' "$2" >> "$RQ/$1"; gq add -A; gq commit -q -m "$3"; }
git init -q -b main "$RQ"; echo base > "$RQ/base.txt"; gq add -A; gq commit -q -m base; gq update-ref refs/remotes/origin/main main
gq checkout -q -b feat; qcommit unit.txt one "unit v1"

# Five logged reviews: the sixth is still reviewed (the shipped default is 6).
runq "$LBL" origin/main
for n in 2 3 4 5; do qcommit unit.txt "v$n" "fix $n"; runq "$LBL" origin/main; done
check "budget fixture: five reviews are logged"        5 "$(wc -l < "$LOGQ" | tr -d ' ')"
qcommit unit.txt v6 "fix 6"; runq "$LBL" origin/main; rc=$?
check "budget: the sixth review completes"             0 "$rc"
check "budget: ...and runs the engine"                 1 "$(calls)"
check "budget: ...as a delta"                          delta "$(logf 3)"

# A run that left no receipt does not count, and the call after it is reviewed.
qcommit unit.txt f1 "fails"; rc=0; STUB_EXIT=1 DS_LIMIT_REVIEW_UNIT_MAX=7 runq "$LBL" origin/main || rc=$?
has   "budget: a failed run is logged as without a receipt" "$(logf 4)" "(no receipt)"
DS_LIMIT_REVIEW_UNIT_MAX=6 runq "$LBL" origin/main
check "budget: the call after a failed run is reviewed" 1 "$(calls)"
check "budget: ...as a delta"                          delta "$(logf 3)"
qcommit unit.txt f2 "fails again"; rc=0; STUB_EXIT=1 runq "$LBL" origin/main --full "x" || rc=$?
DS_LIMIT_REVIEW_UNIT_MAX=8 runq "$LBL" origin/main
check "budget: failed runs do not count toward it"     1 "$(calls)"

# Eight reviewed: with a budget of 8 a narrow delta is not reviewed.
reviewed="$(head_)"; qcommit unit.txt v7 "fix 7"; DS_LIMIT_REVIEW_UNIT_MAX=8 runq "$LBL" origin/main; rc=$?
check "budget: past the budget the run succeeds"       0 "$rc"
check "budget: ...with no engine call"                 0 "$(calls)"
check "budget: ...a receipt for HEAD"                  "$(head_)" "$(cut -f1 "$RFQ")"
check "budget: ...with six fields and proof"           "6:proof=1" "$(awk -F'\t' '{print NF ":" $6}' "$RFQ")"
check "budget: ...and ds-review-base for HEAD"         "$(head_)" "$(cut -f1 "$RBQ")"
check "budget: ...claiming no findings"                0 "$(cut -f4 "$RFQ")"
check "budget: ...logged as budget"                    budget "$(logf 3)"
check "budget: ...for HEAD"                            "$(head_)" "$(logf 2)"
has   "budget: ...with the count"                      "$(logf 4)" "8 reviews, review_unit_max 8"
check "budget: ...in one stderr line"                  1 "$(grep -vc "^review-unit: info:" "$TMP/q.err")"
has   "budget: ...saying the delta was not reviewed"   "$(qerr)" "from ${reviewed:0:12} to $(head_ | cut -c1-12) was NOT reviewed"

# carried and budget lines do not count: nine reviews allowed, eight counted plus those two kinds.
gq checkout -q main; qcommit other.txt more "base moves"; gq update-ref refs/remotes/origin/main main; gq checkout -q feat; gq rebase -q main
runq "$LBL" origin/main
check "budget fixture: a base-only rebase is carried"  carried "$(logf 3)"
qcommit unit.txt v8 "fix 8"; DS_LIMIT_REVIEW_UNIT_MAX=9 runq "$LBL" origin/main
check "budget: carried and budget lines do not count"  1 "$(calls)"
check "budget: ...so the ninth review runs"          delta "$(logf 3)"

# What still runs past the budget.
qcommit contracts/token.sol a "contract"; DS_LIMIT_REVIEW_RISK_PATHS='contracts/*' runq "$LBL" origin/main
check "budget: a risk-path delta runs"                 1 "$(calls)"
check "budget: ...as full"                             full "$(logf 3)"
qcommit unit.txt wide "wide fix"; DS_LIMIT_REVIEW_DELTA_WIDE_LINES=0 runq "$LBL" origin/main
check "budget: a wide delta runs"                      1 "$(calls)"
check "budget: ...as delta-wide"                       delta-wide "$(logf 3)"
qcommit unit.txt forced "forced fix"; runq "$LBL" origin/main --full "named risk"
check "budget: --full runs"                            1 "$(calls)"
check "budget: ...as full"                             full "$(logf 3)"
qcommit unit.txt retried "retried fix"; runq "$LBL" origin/main --retry "cause fixed"
check "budget: --retry runs"                           1 "$(calls)"

# A dirty tree gets no unreviewed receipt: the delta runs as before and leaves none.
qcommit unit.txt dirty "dirty fix"; echo x > "$RQ/untracked.txt"; rc=0; runq "$LBL" origin/main --uncommitted || rc=$?
check "budget: a dirty tree is not re-stamped"         1 "$(calls)"
check "budget: ...and exits 4"                         4 "$rc"
rm -f "$RQ/untracked.txt"

DS_LIMIT_REVIEW_UNIT_MAX=0 runq "$LBL" origin/main
check "budget: review_unit_max 0 is no budget"         1 "$(calls)"
rc=0; DS_LIMIT_REVIEW_UNIT_MAX=many runq "$LBL" origin/main || rc=$?
check "budget: a non-numeric budget refuses"           2 "$rc"
has   "budget: ...naming the key"                      "$(qerr)" "review_unit_max"

echo "review-unit-budget: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
