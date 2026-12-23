#!/usr/bin/env bash
# journal.sh — a standing agent's decision/keep log and its briefing (keeps + last 30 decisions).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/tests/lib/state-root.sh"  # temp DS_STATE_ROOT: no write to the live state (U253)
LBL="zzjn_$$"; JD="$DS_STATE_ROOT/$LBL/journals"
state_root_on_exit 'rm -rf "$DS_STATE_ROOT/$LBL"'
J="$ROOT/bin/role/journal.sh"
mkdir -p "$DS_STATE_ROOT/$LBL/squads"; echo '{}' > "$DS_STATE_ROOT/$LBL/squads/mt.json"

pass=0; fail=0
eq(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — want [$3] got [$2]" >&2; fi; }
has(){ if grep -qF -- "$3" <<<"$2"; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — [$2] missing [$3]" >&2; fi; }

# Paths (KTD6): per topic+role, Builders per unit, the Studio one file.
eq "role path"         "$("$J" "$LBL" mt thinker path)"     "$JD/mt-thinker.md"
eq "builder per unit"  "$("$J" "$LBL" mt builder-u3 path)"  "$JD/mt-builder-u3.md"
eq "studio path"       "$("$J" "$LBL" studio studio path)"  "$JD/studio.md"

# add keep -> briefing shows it (creates the directory).
"$J" "$LBL" mt thinker add keep "never touch billing" "operator said so" >/dev/null
b="$("$J" "$LBL" mt thinker briefing)"
has "keep entry in briefing" "$b" "[keep] never touch billing — operator said so"
case "$(head -1 "$JD/mt-thinker.md")" in
  "- 20"*"T"*" [keep] never touch billing — operator said so") r=ok ;; *) r=no ;; esac
eq "entry format: - <ISO time> [kind] text — why" "$r" "ok"

# 40 decisions -> briefing shows the latest 30, oldest first, after the keeps.
for i in $(seq 1 40); do "$J" "$LBL" mt lead add decision "d$i" "w$i" >/dev/null; done
"$J" "$LBL" mt lead add keep "k1" "kw" >/dev/null
b="$("$J" "$LBL" mt lead briefing)"
eq "30 decisions shown" "$(printf '%s\n' "$b" | grep -c '\[decision\]')" "30"
eq "keeps first"        "$(printf '%s\n' "$b" | grep -m1 '^- ' | grep -o '\[keep\] k1')" "[keep] k1"
first="$(printf '%s\n' "$b" | grep '\[decision\]' | head -1)"; last="$(printf '%s\n' "$b" | grep '\[decision\]' | tail -1)"
has "oldest shown is d11" "$first" "[decision] d11 — w11"
has "newest shown is d40" "$last"  "[decision] d40 — w40"

# U266: the newest checkpoint closes the briefing, behind 30 newer decisions; no checkpoint, no line.
eq "no checkpoint, no trailer" "$(printf '%s\n' "$b" | grep -c '^newest checkpoint')" "0"
"$J" "$LBL" mt builder-u9 add keep "checkpoint stop-old: first" "x" >/dev/null
"$J" "$LBL" mt builder-u9 add keep "checkpoint stop-new: done A; next step B" "before a planned restart" >/dev/null
for i in $(seq 1 35); do "$J" "$LBL" mt builder-u9 add decision "d$i" "w$i" >/dev/null; done
b="$("$J" "$LBL" mt builder-u9 briefing)"
has "newest checkpoint last" "$(printf '%s\n' "$b" | tail -1)" "newest checkpoint (continue from its next step; the 35 newer entries above came after it): "
has "it is the newest one"   "$(printf '%s\n' "$b" | tail -1)" "[keep] checkpoint stop-new: done A; next step B"
"$J" "$LBL" mt builder-u8 add keep "checkpoint stop-a: next step C" "x" >/dev/null
eq "nothing after it, no count" "$("$J" "$LBL" mt builder-u8 briefing | tail -1 | grep -c 'newest checkpoint (continue from its next step): ')" "1"
printf -- '- 2027-01-15T08:00:00Z [keep] checkpoint failed stop-b: no checkpoint within 5 minutes — read the work tree\n' >> "$JD/mt-builder-u8.md"
has "a failed one says so" "$("$J" "$LBL" mt builder-u8 briefing | tail -1)" "newest checkpoint failed (read the work tree and the PR before you go on): "

# U16: the briefing lists the role's own answered operator questions, those after its checkpoint marked.
# Before the checkpoint's time: old1..old6 (only the latest 5 show). After it: new1. Never: open, re-asked, picker, another asker.
printf -- '- 2027-01-15T08:00:00Z [keep] checkpoint stop-q: next step: raise the new1 ask — x\n' >> "$JD/mt-builder-u7.md"
(cd "$ROOT" && bun -e '
const { open } = await import("./bin/loop/core/store.ts");
const s = open(process.env.DS_STATE_ROOT), cp = Date.parse("2027-01-15T08:00:00Z") / 1000;
const q = (id, at, o = {}) => s.db.run("INSERT INTO questions (id, project, squad, asker, title, answer, answered_via, answered_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  [id, process.argv[1], "mt", o.asker ?? "builder-u7", `title ${id}`, o.answer ?? `yes\n${id}`, o.via ?? "board", at, o.status ?? "answered"]);
q("no-words", cp + 95, { answer: "", via: "terminal" }); q("withdrawn", cp + 96, { via: "reality" });
for (let i = 1; i <= 6; i++) q(`old${i}`, cp - 100 + i);
q("new1", cp + 60); q("still-open", null, { status: "open" }); q("picker-abc", cp + 70); q("theirs", cp + 80, { asker: "lead" });
q("again", cp + 90); q("again", null, { status: "open" });
s.close();
' "$LBL")
b="$("$J" "$LBL" mt builder-u7 briefing)"
has "answered since the checkpoint" "$b" "  new1 answered 2027-01-15 via board (since your last checkpoint): title new1 → yes new1"
has "an older one, unmarked" "$b" "  old6 answered 2027-01-15 via board: title old6 → yes old6"
eq "latest 5 only"      "$(printf '%s\n' "$b" | grep -c ' answered 20')" "5"
eq "open, picker, unanswered and others left out" "$(printf '%s\n' "$b" | grep -cE '^  (still-open|picker-abc|theirs|again|no-words|withdrawn) ')" "0"
has "checkpoint still closes it" "$(printf '%s\n' "$b" | tail -1)" "newest checkpoint (continue from its next step): "
has "no journal file, still listed" "$("$J" "$LBL" mt lead-x briefing; rm -f "$JD/mt-lead.md"; "$J" "$LBL" mt lead briefing)" "  theirs answered "

# Unknown kind -> exit 2, nothing written.
set +e; "$J" "$LBL" mt nope add maybe "x" "y" >/dev/null 2>&1; rc=$?; set -e
eq "unknown kind exits 2" "$rc" "2"
[ -e "$JD/mt-nope.md" ] && r=written || r=none
eq "unknown kind writes nothing" "$r" "none"

# A topic that is no squad (a unit slug): add is refused and names the squads, briefing only warns.
set +e; out="$("$J" "$LBL" u8-some-unit builder-u8-some-unit add keep "x" "y" 2>&1)"; rc=$?; set -e
eq "unit slug as topic exits 2" "$rc" "2"
[ -e "$JD/u8-some-unit-builder-u8-some-unit.md" ] && r=written || r=none
eq "unit slug as topic writes nothing" "$r" "none"
has "it names the squads" "$out" "Squads: mt"
set +e; out="$("$J" "$LBL" u8-some-unit builder-u8-some-unit briefing 2>&1)"; rc=$?; set -e
eq "briefing on an unknown topic still runs" "$rc" "0"
has "and warns" "$out" "journal: warning: 'u8-some-unit' is no squad of $LBL"
has "and prints the briefing" "$out" "(journal empty: "
"$J" "$LBL" studio studio add keep "s-keep" "w" >/dev/null
has "the Studio still writes" "$("$J" "$LBL" studio studio briefing 2>&1)" "s-keep"
# A squad that only has its loop.db row is a squad too.
(cd "$ROOT" && bun -e '
const { open } = await import("./bin/loop/core/store.ts");
const s = open(process.env.DS_STATE_ROOT);
s.db.query("INSERT INTO squads (project, topic, observed_at, updated_at) VALUES (?, ?, 0, 0)").run(process.argv[1], "rowonly");
s.close();
' "$LBL")
"$J" "$LBL" rowonly lead add keep "r-keep" "w" >/dev/null
has "a squad known from loop.db writes" "$(cat "$JD/rowonly-lead.md")" "r-keep"

# Quotes and | round-trip.
t='he said "ship it" | then '"'"'stop'"'"''
"$J" "$LBL" mt thinker add decision "$t" 'a|b "c"' >/dev/null
has "quotes and pipes survive" "$("$J" "$LBL" mt thinker briefing)" "[decision] $t — a|b \"c\""

# A briefing over 4,000 bytes leaves out the oldest decisions first and says how to print them.
pad="$(printf 'p%.0s' $(seq 1 200))"
"$J" "$LBL" mt big add keep "keep-one $pad" "w" >/dev/null
"$J" "$LBL" mt big add keep "checkpoint stop-1: next run the check" "w" >/dev/null
for i in $(seq 101 130); do "$J" "$LBL" mt big add decision "dec-$i $pad" "w" >/dev/null; done
b="$("$J" "$LBL" mt big briefing)"
eq "under 4,000 bytes" "$(( $(printf '%s\n' "$b" | wc -c) < 4000 ))" "1"
has "the keep stays" "$b" "keep-one "
has "the newest decision stays" "$b" "dec-130 "
has "the checkpoint closes it" "$(tail -1 <<<"$b")" "newest checkpoint"
eq "the oldest decision is left out" "$(grep -c 'dec-101 ' <<<"$b" || true)" "0"
shown="$(grep -c ' dec-' <<<"$b")"
has "it says how many it left out" "$b" "oldest first: $((30 - shown)) decision(s)"
has "and the command" "$b" "journal.sh $LBL mt big rest"

# Keeps that alone pass the limit: the newest that fit, and the command that prints every other one.
for i in $(seq 101 140); do "$J" "$LBL" mt keeps add keep "k-$i $pad" "w" >/dev/null; done
"$J" "$LBL" mt keeps add decision "lonely decision" "w" >/dev/null
b="$("$J" "$LBL" mt keeps briefing)"
eq "keeps briefing under 4,000 bytes" "$(( $(printf '%s\n' "$b" | wc -c) < 4000 ))" "1"
has "newest keep shown" "$b" "k-140 "
eq "oldest keep left out" "$(grep -c 'k-101 ' <<<"$b" || true)" "0"
has "it says to read them" "$b" "read the keeps before you go on"
parts="$(grep -o 'so on up to --part [0-9]*' <<<"$b" | grep -o '[0-9]*$')"
cmd="$(grep -o '`[^`]* rest --part 1`' <<<"$b" | tr -d '`')"
has "the command for the rest is printed" "$cmd" "journal.sh $LBL mt keeps rest --part 1"
rest=""
for p in $(seq 1 "$parts"); do
  out="$(bash -c "${cmd% 1} $p")"; eq "rest part $p under 4,000 bytes" "$(( $(printf '%s\n' "$out" | wc -c) < 4000 ))" "1"
  rest="$rest$out"$'\n'
done
eq "shown and rest hold every keep once" "$(printf '%s\n%s' "$b" "$rest" | grep -o ' k-[0-9]* ' | sort | uniq -c | awk '$1==1' | wc -l | tr -d ' ')" "40"
has "the decision is with the rest" "$rest" "lonely decision"

# Answered questions and a very long checkpoint still show, shortened, under the limit.
"$J" "$LBL" mt long add keep "checkpoint stop-2: $pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad" "w" >/dev/null
b="$("$J" "$LBL" mt long briefing)"
eq "a huge checkpoint still fits" "$(( $(printf '%s\n' "$b" | wc -c) < 4000 ))" "1"
has "and shows" "$(tail -1 <<<"$b")" "newest checkpoint (continue from its next step): "
has "its full line is in the rest" "$("$J" "$LBL" mt long rest --part 1)" "checkpoint stop-2"

# A long checkpoint behind short entries hides none of them.
for i in 1 2 3 4 5; do "$J" "$LBL" mt cp add keep "short-$i" "w" >/dev/null; done
"$J" "$LBL" mt cp add decision "short-dec" "w" >/dev/null
"$J" "$LBL" mt cp add keep "checkpoint stop-3: $pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad" "w" >/dev/null
b="$("$J" "$LBL" mt cp briefing)"
eq "every short keep shows" "$(grep -c ' short-[1-5] ' <<<"$b")" "5"
has "and the decision" "$b" "short-dec"
# The same for one oversized keep that is no checkpoint.
"$J" "$LBL" mt fat add keep "small-keep" "w" >/dev/null
"$J" "$LBL" mt fat add keep "fat-keep $pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad$pad" "w" >/dev/null
b="$("$J" "$LBL" mt fat briefing)"
has "the small keep shows beside a fat one" "$b" "small-keep"
has "the fat one is with the rest" "$("$J" "$LBL" mt fat rest)" "fat-keep"

# A newest decision that no longer fits beside the keeps never gives way to an older one.
for i in $(seq 101 111); do "$J" "$LBL" mt tight add keep "t-$i $pad" "w" >/dev/null; done
"$J" "$LBL" mt tight add decision "old-small" "w" >/dev/null
"$J" "$LBL" mt tight add decision "new-long $pad$pad$pad$pad$pad$pad$pad$pad" "w" >/dev/null
b="$("$J" "$LBL" mt tight briefing)"
eq "every keep still shows" "$(grep -c ' t-1' <<<"$b")" "11"
eq "no older decision in the newest one's place" "$(grep -c 'old-small' <<<"$b" || true)" "0"

# Over the limit, the answered operator questions still show, shortened when there are many.
mkdir -p "$JD"
DS_ROOT="$ROOT" bun -e '
const { open } = await import(process.env.DS_ROOT + "/bin/loop/core/store.ts");
const s = open(process.env.DS_STATE_ROOT);
for (let i = 1; i <= 12; i++) s.db.query("INSERT INTO questions (id, project, squad, asker, title, status, answer, answered_via, answered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
  .run(`q-${i}`, process.argv[1], "mt", "asked", "t".repeat(300), "answered", "a".repeat(300), "board", 2000000000 + i);
s.close();
' "$LBL"
"$J" "$LBL" mt asked add keep "checkpoint stop-4: go" "w" >/dev/null
sed -i 's/^- [^ ]* /- 2020-01-01T00:00:00Z /' "$JD/mt-asked.md"
for i in $(seq 101 130); do "$J" "$LBL" mt asked add decision "ans-$i $pad" "w" >/dev/null; done
b="$("$J" "$LBL" mt asked briefing)"
eq "answered questions stay under 4,000 bytes" "$(( $(printf '%s\n' "$b" | wc -c) < 4000 ))" "1"
eq "every answered question shows" "$(grep -c '^  q-[0-9]* answered' <<<"$b")" "12"

echo "journal: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
