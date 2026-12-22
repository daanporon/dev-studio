// review-input-findings.test.ts — "What reviews found" in `ds review-input` (bot-village-learnings U7), on
// made-up review_findings rows. "tool" is a dev-studio round, which reads every project except here.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { collect, render, windowOf } from "../../bin/commands/review-input.ts";
import { FOUND_CAP } from "../../bin/loop/squad/review-found.ts";

const DAY = 86_400;
const T = Date.UTC(2026, 10, 20, 9) / 1000;
const SINCE = T - 7 * DAY;
let dir = "", saved: string | undefined, s: Store;

function insert(table: string, row: Record<string, unknown>) {
  const k = Object.keys(row);
  s.db.run(`INSERT INTO ${table} (${k.join(",")}) VALUES (${k.map(() => "?").join(",")})`, k.map((x) => row[x]) as never);
}
/** One review: its n = 0 row, then a row per finding. */
function review(run: string, at: number, slug: string, findings: { title: string; file: string; by?: string }[], project = "tool") {
  const row = { run, project, squad: "alpha", slug, at };
  insert("review_findings", { ...row, n: 0, reviewers: JSON.stringify(["correctness", "testing"]) });
  findings.forEach((f, i) => insert("review_findings", { ...row, n: i + 1, title: f.title, severity: "P1", file: f.file, line: 4, pre_existing: 0,
    reviewers: JSON.stringify([f.by ?? "correctness"]) }));
}
const facts = () => collect(s, windowOf(s, "tool", { scope: "dev-studio", since: String(SINCE), until: String(T) }, T));
const block = () => {
  const text = render(facts()).join("\n");
  return text.slice(text.indexOf("## What reviews found"), text.indexOf("## Previous round"));
};

beforeEach(() => {
  saved = process.env.DS_STATE_ROOT;
  dir = mkdtempSync(join(tmpdir(), "ds-found-"));
  process.env.DS_STATE_ROOT = dir;
  s = open(join(dir, "loop.db"));
  for (const label of ["tool", "shop"]) insert("projects", { label, home_repo: `path:${dir}/${label}`, observed_at: T });
});
afterEach(() => {
  s.close();
  if (saved === undefined) delete process.env.DS_STATE_ROOT; else process.env.DS_STATE_ROOT = saved;
  rmSync(dir, { recursive: true, force: true });
});

describe("What reviews found", () => {
  test("one heading per file with the PR or the unit, reviewers counted, this project only", () => {
    insert("units", { project: "tool", squad: "alpha", slug: "u1", pr: "41", observed_at: T, updated_at: T });
    review("r1", T - DAY, "u1", [{ title: "unchecked exit code", file: "bin/a.sh" }]);
    review("r2", T - 2 * DAY, "u2", [{ title: "torn line read", file: "bin/a.sh", by: "testing" }]);
    review("r3", T - 3 * DAY, "u2", []);
    review("r4", T - DAY, "s1", [{ title: "shop secret finding", file: "shop.ts" }], "shop");
    const out = block();
    expect(out.split("#### bin/a.sh").length - 1).toBe(1);
    expect(out).toContain("unchecked exit code (#41)");
    expect(out).toContain("torn line read (alpha/u2)");
    expect(out).toContain("This window: 3 reviews, 2 findings");
    expect(out).toContain("correctness 3/1, testing 3/1");
    expect(out).not.toContain("shop");
  });

  test("an earlier finding stays in the window before, and an older one is left out", () => {
    review("new", T - DAY, "u1", [{ title: "new one", file: "a.ts" }]);
    review("old", SINCE - DAY, "u1", [{ title: "earlier one", file: "a.ts" }]);
    review("ancient", SINCE - 8 * DAY, "u1", [{ title: "ancient one", file: "a.ts" }]);
    const f = facts().reviews!;
    expect(f.now.files[0].items.map((i) => i.title)).toEqual(["new one"]);
    expect(f.before.files[0].items.map((i) => i.title)).toEqual(["earlier one"]);
    expect([f.now.reviews, f.before.reviews]).toEqual([1, 1]);
  });

  test("a finding reported again by the next review of the unit is listed once", () => {
    review("r1", T - 2 * DAY, "u1", [{ title: "same", file: "a.ts" }]);
    review("r2", T - DAY, "u1", [{ title: "same", file: "a.ts" }]);
    expect(block()).toContain("same (alpha/u1, in 2 reviews)");
    expect(facts().reviews!.now.findings).toBe(1);
  });

  test("one review naming a title at two lines is not two reviews", () => {
    review("r1", T - DAY, "u1", [{ title: "same", file: "a.ts" }, { title: "same", file: "a.ts" }]);
    expect(facts().reviews!.now.files[0].items.map((i) => i.times)).toEqual([1]);
  });

  test("the cap says how many findings and files it hides", () => {
    review("r1", T - DAY, "u1", [...Array.from({ length: FOUND_CAP + 3 }, (_, i) => ({ title: `t${i}`, file: "big.ts" })), { title: "other", file: "small.ts" }]);
    expect(block()).toContain("left out: 4 more findings, 1 files not named at all");
    expect(facts().reviews!.now.files[0].items.length).toBe(FOUND_CAP);
  });

  test("nothing saved prints one plain line, no zeros", () => {
    expect(block().trim().split("\n")).toEqual(["## What reviews found", "- no code review was saved for this project in this window or the one before"]);
  });

  test("an answer via self is counted apart from the operator's", () => {
    const ask = (id: string, via: string) => insert("questions", { id, project: "tool", squad: "alpha", question: id,
      doc: JSON.stringify({ id, plan_approval: true }), blocking: 1, asked_at: T - DAY, status: "answered", answered_at: T - DAY + 60, answered_via: via });
    ask("plan-a", "board");
    ask("plan-b", "self");
    expect(facts().questions.items).toEqual([{ project: "tool", asked: 1, plan_approvals: 1, blocking_answered: 1, median_blocking_answer_s: 60, self: 1 }]);
    expect(render(facts()).join("\n")).toContain("1 started by itself (answered via self, not by the operator)");
  });
});
