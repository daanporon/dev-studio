// review-findings.test.ts — what a code review found is kept: review-unit.sh appends each complete review to
// <git-dir>/ds-review-findings, the reviews observer copies it into review_findings once, and a side host's rows
// reach main. The first case runs the real review-unit.sh with the review suite's stub reviewer in a temp state
// root and deletes the run folder before the observer looks.
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { reviewsObserver } from "../../bin/loop/observers/reviews.ts";
import { RowSync, applyUp, downManifest } from "../../bin/link/replica.ts";
import { appendReview, FINDINGS_FILE, readReviews, reviewRecord } from "../../bin/lib/review-findings.ts";

const REPO = join(import.meta.dir, "../..");
const T = 1_800_000_000, HEAD = "a".repeat(40);
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "zzfindings-")); temps.push(d); return d; };
const store = () => { const s = open(tmp()); stores.push(s); return s; };
const worktree = () => { const wt = tmp(); spawnSync("git", ["init", "-q", wt]); return { wt, gdir: join(wt, ".git") }; };
const unit = (s: Store, wt: string, slug = "u") =>
  s.upsert("units", { project: "p", squad: "sq", slug }, { status: "dispatched", builder_wt: wt, observed_at: 1, updated_at: 1 });
const observe = async (s: Store, at = T) => {
  const l = new Loop(s, { observers: [reviewsObserver("/nonexistent")], reconcilers: [] }, { act() {} }, { projects: () => [] });
  l.boot(at);
  await l.tick(at);
};
const rows = (s: Store, cols = "*") => s.db.query(`SELECT ${cols} FROM review_findings ORDER BY at, rowid`).all() as Row[];

const NEW = { title: "drops the last row", severity: "P1", file: "src/a.ts", line: 7, pre_existing: false, reviewers: ["correctness", "adversarial"] };
const OLD = { title: "was already unsafe", severity: "P2", file: "src/b.ts", line: 9, pre_existing: true, reviewers: ["adversarial"] };
const REPORT = { status: "complete", reviewers: ["correctness", "adversarial"], findings: [NEW, OLD], actionable_findings: [NEW], pre_existing_findings: [] };
const CLEAN = { status: "complete", reviewers: ["correctness", "adversarial"], findings: [], actionable_findings: [], pre_existing_findings: [] };

describe("review findings", () => {
  test("a real review-unit run: its findings and a clean review are in the table after the run folders are gone", async () => {
    const out = join(tmp(), "paths");
    // The prelude's stubs, one review with findings on one commit and a clean one on the next.
    const r = spawnSync("bash", ["-c", `set -uo pipefail
      ROOT="$1"; . "$ROOT/tests/lib/review-unit-prelude.sh"; . "$ROOT/tests/lib/review-unit-proof-repo.sh"
      trap 'rm -rf "$SD"' EXIT
      printf '%s\\n%s\\n%s\\n' "$TMP" "$RP" "$REVIEW_FIXTURES" > "$2"
      STUB_OUT="$3" proof_run trunk || { cat "$TMP/err" >&2; exit 1; }
      echo more >> "$RP/file"; gp commit -q -am more
      STUB_OUT="$4" proof_run trunk --full "a second review" || { cat "$TMP/err" >&2; exit 1; }`,
      "bash", REPO, out, JSON.stringify(REPORT), JSON.stringify(CLEAN)], { encoding: "utf8" });
    const [top, repo, runs] = existsSync(out) ? readFileSync(out, "utf8").split("\n") : [];
    if (top) temps.push(top);
    expect([r.status, r.status === 0 ? "" : r.stderr]).toEqual([0, ""]);
    expect(existsSync(join(repo, ".git/ds-review-last-run"))).toBe(false);
    rmSync(runs, { recursive: true, force: true });

    const s = store();
    unit(s, repo);
    await observe(s);
    const heads = spawnSync("git", ["-C", repo, "log", "--format=%H", "-2"], { encoding: "utf8" }).stdout.trim().split("\n").reverse();
    const got = rows(s);
    const bare = got.map((x) => ({ n: x.n, head: x.head, title: x.title, severity: x.severity, file: x.file, line: x.line, pre: x.pre_existing }));
    expect(bare).toEqual([
      { n: 0, head: heads[0], title: null, severity: null, file: null, line: null, pre: null },
      { n: 1, head: heads[0], title: NEW.title, severity: "P1", file: "src/a.ts", line: 7, pre: 0 },
      { n: 2, head: heads[0], title: OLD.title, severity: "P2", file: "src/b.ts", line: 9, pre: 1 },
      { n: 0, head: heads[1], title: null, severity: null, file: null, line: null, pre: null },
    ]);
    expect(got.slice(1, 3).map((x) => JSON.parse(String(x.reviewers)))).toEqual([NEW.reviewers, OLD.reviewers]);
    expect([got[0], got[3]].map((x) => JSON.parse(String(x.reviewers)))).toEqual([REPORT.reviewers, CLEAN.reviewers]);
    expect(got.every((x) => x.project === "p" && x.squad === "sq" && x.slug === "u" && x.host === "local" && Number(x.at) > 1_700_000_000)).toBe(true);
  }, 60_000);

  test("a second pass, and the same run written twice, add no rows", async () => {
    const { wt, gdir } = worktree(), s = store();
    unit(s, wt);
    appendReview(gdir, reviewRecord(REPORT, "run-1", HEAD, T - 50));
    appendReview(gdir, reviewRecord(REPORT, "run-1", HEAD, T - 40));
    await observe(s);
    const first = rows(s);
    expect(first.map((r) => [r.run, r.n, r.at])).toEqual([["run-1", 0, T - 50], ["run-1", 1, T - 50], ["run-1", 2, T - 50]]);
    await observe(s, T + 60);
    expect(rows(s)).toEqual(first);
    // a later review is still picked up, and the unit's rows outlive its worktree
    appendReview(gdir, reviewRecord(CLEAN, "run-2", HEAD, T + 70));
    await observe(s, T + 120);
    rmSync(wt, { recursive: true, force: true });
    await observe(s, T + 180);
    expect(rows(s, "run, n")).toEqual([{ run: "run-1", n: 0 }, { run: "run-1", n: 1 }, { run: "run-1", n: 2 }, { run: "run-2", n: 0 }]);
  });

  test("a torn last line does not stop the read, and the next review does not join it", async () => {
    const { wt, gdir } = worktree(), s = store();
    unit(s, wt);
    appendReview(gdir, reviewRecord(REPORT, "run-1", HEAD, T - 50));
    appendFileSync(join(gdir, FINDINGS_FILE), '{"run":"run-2","at":17999');
    await observe(s);
    expect(rows(s, "run, n").length).toBe(3);
    appendReview(gdir, reviewRecord(CLEAN, "run-3", HEAD, T - 10));
    expect(readReviews(gdir).map((r) => r.run)).toEqual(["run-1", "run-3"]);
  });

  test("a finding listed as already there, or in several lists, is kept once with its flag", () => {
    const r = reviewRecord({ ...REPORT, findings: [NEW], pre_existing_findings: [{ ...OLD, pre_existing: undefined }], actionable_findings: [NEW, {}] }, "r", HEAD, T);
    expect(r.findings.map((f) => [f.title, f.pre_existing])).toEqual([[OLD.title, true], [NEW.title, false], ["", false]]);
  });

  test("a side store's rows reach main under its host, and main keeps them when the side starts empty", async () => {
    const main = store(), wtOf = worktree();
    main.upsert("projects", { label: "p" }, { observed_at: 1 });
    main.upsert("hosts", { name: "s1" }, { status: "accepted", public_key: "k", requested_at: 1 });
    main.upsert("members", { project: "p", squad: "sq", role: "builder" }, { wt: `s1::${wtOf.wt}`, host: "s1", status: "running", observed_at: 1, updated_at: 1 });
    unit(main, `s1::${wtOf.wt}`);
    const request = async (_ch: string, body: unknown) => (body as Row).op === "down" ? downManifest(main, "s1") : applyUp(main, "s1", body as Row);
    const side = store(), sync = new RowSync(side, request);
    await sync.tick();                       // the unit comes down
    appendReview(wtOf.gdir, reviewRecord(REPORT, "run-1", HEAD, T - 50));
    await observe(side);
    expect(rows(side, "host, run, n").length).toBe(3);
    await sync.tick();
    const want = [0, 1, 2].map((n) => ({ host: "s1", run: "run-1", n, title: [null, NEW.title, OLD.title][n] }));
    expect(rows(main, "host, run, n, title")).toEqual(want);
    await observe(main);                     // main's own observer leaves them alone
    await new RowSync(store(), request).tick();
    expect(rows(main, "host, run, n, title")).toEqual(want);
  });
});
