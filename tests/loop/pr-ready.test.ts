// pr-ready.test.ts — human gates and the ask verdict over observed PR rows.
import { describe, expect, test } from "bun:test";
import type { Row } from "../../bin/loop/core/store.ts";
import { answeredThreads, askState, checksOf, DONE_GATES, DONE_THREADS, humanGates, isDoneAnswer, latestReview, notReady, prQuestionKey, rowNotReady } from "../../bin/loop/squad/pr-ready.ts";

const cr = (name: string, status: string, conclusion: string | null = null, extra: Row = {}) =>
  ({ __typename: "CheckRun", name, databaseId: 1, status, conclusion, isRequired: false, ...extra });
const sc = (context: string, state: string, extra: Row = {}) => ({ __typename: "StatusContext", context, state, isRequired: false, ...extra });
const row = (checks: unknown[], reasons = "", set: Row = {}): Row => ({
  state: "OPEN", reasons: JSON.stringify(reasons),
  doc: JSON.stringify({ headRefOid: "aaa", commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }] }, reviews: { nodes: [] } }),
  ...set,
});

describe("pr-ready", () => {
  test("an older cancelled run of an expected check is dropped for its newer success", () => {
    const r = row([
      { __typename: "CheckRun", name: "e2e", databaseId: 1, status: "COMPLETED", conclusion: "CANCELLED", isRequired: false },
      { __typename: "CheckRun", name: "e2e", databaseId: 2, status: "COMPLETED", conclusion: "SUCCESS", isRequired: false },
      cr("build", "COMPLETED", "SUCCESS", { isRequired: true }),
    ]);
    expect(checksOf(r, ["e2e"]).map((c) => c.name)).toEqual(["e2e", "build"]);
    expect(askState(r, [], ["e2e"])?.blockers).toEqual([]);
  });

  // feedback-notes-cleanup-fixes: the ask judges a head's checks with the observer's own code.
  describe("an older run of a required check that is not in expected_checks", () => {
    const suite = (id: number, status: string) => ({ checkSuite: { status, workflowRun: { databaseId: id, workflow: { databaseId: 1 } } } });
    const tests = (id: number, conclusion: string | null, extra: Row = {}) => cr("tests", conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion, { databaseId: id, isRequired: true, ...extra });

    test("an old failure under a newer success does not block the ask", () => {
      expect(askState(row([tests(1, "FAILURE"), tests(2, "SUCCESS")]))).toEqual({ gates: [], blockers: [], waits: [] });
    });
    test("an old failure with a newer unfinished run blocks as running, not failing", () => {
      expect(askState(row([tests(1, "FAILURE"), tests(2, null)]))?.blockers).toEqual(["checks-running"]);
      // the newer run has not created the job yet, and lists only a finished job nobody requires
      const early = [tests(1, "FAILURE", suite(100, "COMPLETED")), cr("setup", "COMPLETED", "SUCCESS", { databaseId: 2, ...suite(101, "IN_PROGRESS") })];
      expect(askState(row(early, "checks-running"))?.blockers).toEqual(["checks-running"]);
    });
    test("a newest run that failed still blocks", () => {
      expect(askState(row([tests(1, "SUCCESS"), tests(2, "FAILURE")], "checks-failing"))?.blockers).toEqual(["checks-failing"]);
    });
    test("a pending human gate still shows as a gate and does not block", () => {
      const gate = [cr("signoff", "COMPLETED", "FAILURE", { databaseId: 1, isRequired: true }), cr("signoff", "IN_PROGRESS", null, { databaseId: 2, isRequired: true })];
      expect(askState(row([...gate, tests(3, "SUCCESS")]))).toEqual({ gates: ["signoff"], blockers: [], waits: [] });
    });
  });

  test("a StatusContext can fail and pend; a required human gate pending does not block", () => {
    const failing = row([sc("Proof hold", "FAILURE")]);
    expect(humanGates(failing)).toEqual(["Proof hold"]);
    const pending = row([sc("signoff", "PENDING", { isRequired: true }), cr("build", "COMPLETED", "SUCCESS", { isRequired: true })]);
    expect(askState(pending)?.blockers).toEqual([]);
    expect(humanGates(pending)).toEqual(["signoff"]);
  });

  test("a running review-bot CheckRun blocks even though its name matches a gate", () => {
    const r = row([cr("capy/review", "IN_PROGRESS"), cr("Proof hold", "COMPLETED", "FAILURE")]);
    expect(askState(r)?.blockers).toEqual(["checks-running"]);
  });

  // feedback-fixes-plan U2: a run on the branch the checks do not list holds the ask as a check does.
  test("a run on the branch going holds the ask as a running check; a failed one as a failing check", () => {
    const green = [cr("build", "COMPLETED", "SUCCESS")];
    expect(askState(row(green, "run:Verify"))?.blockers).toEqual(["checks-running"]);
    expect(askState(row(green, "runs-unread"))?.blockers).toEqual(["checks-running"]);
    expect(askState(row(green, "checks-failing,run-failed:Verify"))?.blockers).toEqual(["checks-failing"]);
    expect(notReady(["run:Verify", "runs-unread"])).toEqual([]);
    expect(notReady(["checks-failing", "run-failed:Verify"])).toEqual(["checks-failing", "run-failed:Verify"]);
  });

  // review-comment-escalation-gap U2: the `threads` column counts every unresolved thread, as the observer writes it.
  test("answered threads are a human gate, not a blocker; the unanswered rest still blocks", () => {
    const green = [cr("build", "COMPLETED", "SUCCESS")];
    const only = row(green, "answered:2", { threads: 2 });
    expect(askState(only)).toEqual({ gates: ["review threads answered (2)"], blockers: [], waits: [] });
    expect(prQuestionKey(7, only)).toBe("7|aaa|review threads answered (2)");
    const mixed = row(green, "threads:1,answered:2", { threads: 3 });
    expect(askState(mixed)).toEqual({ gates: ["review threads answered (2)"], blockers: ["threads:1"], waits: [] });
    // No reasons detail: the column minus the answered count.
    expect(askState(row(green, "answered:1", { threads: 2 }))?.blockers).toEqual(["threads:1"]);
    const gate = row([sc("signoff", "PENDING", { isRequired: true })], "required:signoff,answered:1", { threads: 1 });
    expect(humanGates(gate)).toEqual(["signoff", "review threads answered (1)"]);
  });

  test("notReady and rowNotReady let answered threads through, as ask-operator and the withdraw check read them", () => {
    expect(notReady(["answered:2"])).toEqual([]);
    expect(notReady(["threads:1", "answered:2"])).toEqual(["threads:1"]);
    expect(rowNotReady(row([], "answered:2", { threads: 2 }), false)).toEqual([]);
  });

  test("both Done options and a bare done are Done; anything else is a send-back", () => {
    for (const a of [DONE_GATES, DONE_THREADS, "done", " Done. "]) expect(isDoneAnswer(a)).toBe(true);
    for (const a of ["Send back to the Builder", "Done — but fix the dispute", ""]) expect(isDoneAnswer(a)).toBe(false);
  });

  const reviewed = (...bodies: string[]) => row([], "", { doc: JSON.stringify({ reviews: { nodes: bodies.map((body) => ({ body })) } }) });

  test("latestReview quotes a bot review as short plain text", () => {
    const body = `<!-- codex-review -->\n**<sub><sub>![P2 Badge](https://example.com/p2)</sub></sub>  Keep the clip**\n\n${"The card overflows. ".repeat(100)}\n<details> <summary>About Codex in GitHub</summary>\n<br/>\nReviews are triggered.\n</details>`;
    const note = latestReview(reviewed("older", body));
    expect(note).toContain("Keep the clip** The card overflows.");
    expect(note).not.toMatch(/<|About Codex|codex-review|Badge|\n/);
    expect(note.endsWith("…")).toBe(true);
    expect(note.length).toBeLessThanOrEqual(301);
  });

  test("latestReview keeps a short body and a bare `<`, and returns nothing for markup only", () => {
    expect(latestReview(reviewed("Fails when n < 3."))).toBe("Fails when n < 3.");
    expect(latestReview(reviewed("<!-- marker -->\n<details><summary>About</summary>text</details>\n<br/>"))).toBe("");
  });

  test("answeredThreads reads the stored doc's answers, disputed first, skipping resolved and unanswered threads", () => {
    const th = (path: string, answer: Row | null, isResolved = false) => ({ isResolved, path, line: 3,
      comments: { nodes: [{ url: `u/${path}`, author: { login: "codex" } }] }, ...(answer ? { answer } : {}) });
    const r: Row = { doc: JSON.stringify({ reviewThreads: { nodes: [
      th("a.ts", { tag: "fixed", url: "r/a", excerpt: "done  in\nthe push" }),
      th("b.ts", null),
      th("c.ts", { tag: "disputed", url: null, excerpt: "out of scope" }),
      th("d.ts", { tag: "fixed", url: "r/d", excerpt: "x" }, true),
    ] } }) };
    expect(answeredThreads(r)).toEqual([
      { tag: "disputed", who: "codex", at: "c.ts:3", url: "u/c.ts", excerpt: "out of scope" },
      { tag: "fixed", who: "codex", at: "a.ts:3", url: "r/a", excerpt: "done in the push" },
    ]);
  });
});
