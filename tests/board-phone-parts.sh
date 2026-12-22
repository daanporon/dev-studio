#!/usr/bin/env bash
# board-phone-parts.sh — the parts board-phone.yml runs side by side cover every view and check of
# tests/browser/board-phone.ts exactly once. --list starts no browser and stops on a check that asks for no part.
# It also reads when the workflow runs: on every push to main, where no run cancels another, and on a PR, where one does.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
YML="$ROOT/.github/workflows/board-phone.yml"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
fail() { echo "FAIL: $1" >&2; exit 1; }
list() { bun "$ROOT/tests/browser/board-phone.ts" --list "$@"; }

n="$(sed -n 's/.*--part "\${{ matrix\.part }}\/\([0-9]*\)".*/\1/p' "$YML")"
[ -n "$n" ] || fail "no --part <matrix.part>/<n> in the workflow"
want="$(seq -s ', ' 1 "$n")"
grep -qF "part: [$want]" "$YML" || fail "the matrix is not [$want]"

list >"$TMP/all" || fail "--list failed"
grep -qx '375/page' "$TMP/all" || fail "the list has no 375/page"
grep -qx '1280/past-answer' "$TMP/all" || fail "the list has no 1280/past-answer, the last check"
[ -z "$(sort "$TMP/all" | uniq -d)" ] || fail "a view is listed twice: $(sort "$TMP/all" | uniq -d | head -3)"
echo "ok   the whole run lists $(wc -l <"$TMP/all") views, each once"

: >"$TMP/parts"
for i in $(seq 1 "$n"); do
  list --part "$i/$n" >"$TMP/part" || fail "--list --part $i/$n failed"
  [ -s "$TMP/part" ] || fail "part $i/$n runs nothing"
  cat "$TMP/part" >>"$TMP/parts"
done
diff <(sort "$TMP/all") <(sort "$TMP/parts") || fail "the $n parts together are not the whole run, each view once"
echo "ok   the $n parts cover every view exactly once"

for bad in 0/4 5/4 x/4 4; do
  rc=0; list --part "$bad" >/dev/null 2>&1 || rc=$?
  [ "$rc" = 2 ] || fail "--part $bad exits $rc, not 2"
done
echo "ok   a bad --part is refused"

# Works out the concurrency group as GitHub would, for `a || b` of context names: anything else fails here.
cat >"$TMP/when.ts" <<'TS'
const wf = Bun.YAML.parse(await Bun.file(process.argv[2]).text()) as any;
const fail = (why: string): never => { console.error(`FAIL: ${why}`); process.exit(1); };

const push = wf.on?.push;
if (!push?.branches?.includes("main")) fail("the workflow does not run on a push to main");
if (push.paths || push["paths-ignore"]) fail("a paths filter on the push trigger: the job must always report");

const group = (github: object) =>
  String(wf.concurrency?.group).replace(/\$\{\{(.*?)\}\}/g, (_, expr: string) => {
    for (const name of expr.split("||").map((n) => n.trim())) {
      if (!/^github(\.\w+)+$/.test(name)) fail(`cannot read "${name}" in the concurrency group`);
      const value = name.split(".").slice(1).reduce((o: any, k) => o?.[k], github as any);
      if (value) return String(value);
    }
    return "";
  });
const run = (n: number, ref: string, event: object) =>
  ({ workflow: "board-phone", ref, sha: `sha${n}`, run_id: n, run_number: n, event });

const main = [1, 2].map((n) => group(run(n, "refs/heads/main", {})));
if (main[0] === main[1]) fail(`two pushes to main share the concurrency group ${main[0]}`);
const pr = [3, 4].map((n) => group(run(n, "refs/pull/7/merge", { pull_request: { number: 7 } })));
if (pr[0] !== pr[1] || wf.concurrency["cancel-in-progress"] !== true) fail("a new push to a PR does not cancel the older run");
TS
bun "$TMP/when.ts" "$YML" || exit 1
echo "ok   runs on every push to main; only a PR's newer push cancels a run"
