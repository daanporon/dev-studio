// pr-questions.test.ts — the loop asks the PR questions: human gates, ask, withdraw, poke
// suppression and answer routing, over a hermetic squad (lc) with observed PR rows.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import type { Action, Actuator } from "../../bin/loop/core/plugins.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import lifecycle from "../../bin/loop/reconcilers/lifecycle.ts";
import answerFulfiller from "../../bin/loop/fulfil/answer.ts";
import { open as askOpen, answer } from "../../bin/loop/messages/questions.ts";
import { problemKey, prHealth, storedDoc } from "../../bin/loop/observers/github.ts";
import { DONE_THREADS, askState, prQuestionKey, threadGatesFor } from "../../bin/loop/squad/pr-ready.ts";
import { buildBoard } from "../../bin/board/board-data.ts";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "loop", "state");
const T = 1_800_000_000;
const LEAD = "wt-lead::/ws/ds-lead-lc", B = "wt-b1::/ws/ds-builder-u1-lc";
const NWO = "o/r";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function squad(extra: Row[] = []): { s: Store; root: string } {
  const root = mkdtempSync(join(tmpdir(), "zzpq-")); temps.push(root);
  cpSync(FIXTURE, root, { recursive: true });
  rmSync(join(root, "fx", "squads", "demo.json"));
  rmSync(join(root, "fx", "sweep", "pr-health.json"));
  const doc = {
    type: "feature", status: "running", repo: "path:/x/repo", lead_wt: LEAD,
    members: [{ role: "lead", suffix: "", wt: LEAD }, { role: "builder", suffix: "u1", wt: B }, ...extra],
    units: [{ slug: "u1", status: "dispatched", builder_wt: B, deps: [], hold: false, pr: "7" }],
    leftovers: [],
  };
  writeFileSync(join(root, "fx", "squads", "lc.json"), JSON.stringify(doc, null, 2) + "\n");
  const s = open(root); stores.push(s);
  importJson(s);
  s.upsert("config", { project: "fx", file: "github", key: "repo:path:/x/repo" }, { value: NWO, observed_at: T });
  s.upsert("observed_worktrees", { project: "fx", wt: B }, { path: "/ws/ds-builder-u1-lc", branch: "feat-u1", observed_at: T });
  s.upsert("observed_workers", { project: "fx", wt: B }, { state: "idle", since: T, observed_at: T });
  s.upsert("observed_workers", { project: "fx", wt: LEAD }, { state: "idle", since: T, observed_at: T });
  return { s, root };
}
const cr = (name: string, status: string, conclusion: string | null = null) => ({ __typename: "CheckRun", name, databaseId: 1, status, conclusion, isRequired: false });
const docWith = (checks: unknown[], head = "aaa") => JSON.stringify({
  headRefOid: head, url: "https://github.com/o/r/pull/7",
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }] }, reviews: { nodes: [] },
});
function pr(s: Store, set: Row) {
  s.upsert("observed_prs", { project: "fx", ref: `${NWO}#7` },
    { pr: 7, repo: NWO, head: "feat-u1", base: "main", state: "OPEN", verdict: "blocked", reasons: JSON.stringify("checks-failing"), url: "https://github.com/o/r/pull/7", observed_at: T, ...set });
}
function loop(s: Store) {
  const got: Action[] = [];
  const act: Actuator = { act(a) { got.push(a); } };
  const l = new Loop(s, { observers: [], reconcilers: [lifecycle] }, act, { projects: () => ["fx"] });
  l.boot(T);
  return { got, tick: async (at: number) => (await l.tick(at)).acted };
}
const openQs = (s: Store) => s.db.query("SELECT * FROM questions WHERE project = 'fx' AND squad = 'lc' AND status = 'open'").all() as Row[];
const entry = (q: Row) => JSON.parse(String(q.doc)) as Row;
// The board's answer to pr-7 as operator-writes.ts answerCore gives it: the open asking marked answered first, then
// the request with that asking's seq (fulfil/answer.ts acts only on an answer the question records).
function boardAnswer(s: Store, ans: string): Action {
  const seq = Number((s.db.query("SELECT seq FROM questions WHERE id = 'pr-7' AND status = 'open' ORDER BY seq DESC LIMIT 1").get() as Row | null)?.seq);
  s.db.run("UPDATE questions SET status = 'answered', answer = ?, answered_via = 'board' WHERE id = 'pr-7' AND status = 'open'", [ans]);
  const { row } = s.request("answer", { id: "pr-7", answer: ans, seq, via: "board" }, { project: "fx", squad: "lc", member: LEAD });
  return { project: "fx", squad: "lc", member: LEAD, subject: `req:${row.id}`, kind: "answer", episode: `req:${row.id}`, payload: { id: "pr-7", answer: ans, seq, via: "board", request: Number(row.id) } };
}
const pokesTo = (a: Action[], wt: string) => a.filter((x) => x.kind === "poke" && x.member === wt);

describe("the loop asks the PR questions", () => {
  test("a board answer keeps the Builder waiting until its delivery request finishes", async () => {
    const { s } = squad();
    const seq = askOpen(s, "fx", "lc", { id: "routing", asker: "lead", blocking: true, unit: "u1", question: "Route the upstream fix" });
    const { row } = s.request("answer", { id: "routing", seq, answer: "Proceed" }, { project: "fx", squad: "lc", member: LEAD });
    answer(s, "fx", "lc", "routing", "Proceed", "board");
    pr(s, { verdict: "blocked", reasons: JSON.stringify("conflicting"), problem: "conflicting", since: T, detail: "full", doc: docWith([]) });
    const l = loop(s);
    expect(pokesTo(await l.tick(T), B)).toEqual([]);
    expect(pokesTo(await l.tick(T + 60), B)).toEqual([]);
    s.db.run("UPDATE requests SET done_at = ? WHERE id = ?", [T + 60, Number(row.id)]);
    expect(pokesTo(await l.tick(T + 120), B).length).toBe(1);
  });

  test.each([["question", "conflict"], ["question", "new head"]])("withdrawing an obsolete PR question does not bypass a separate %s after %s", async (waiting, change) => {
    const { s } = squad();
    pr(s, { reasons: JSON.stringify("required:signoff"), verdict: "waiting", doc: docWith([]) });
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s).length).toBe(1);
    askOpen(s, "fx", "lc", { id: "routing", asker: "lead", blocking: true, unit: "u1", question: "Route the upstream fix" }); // U160: a hold no longer silences a dispatched unit
    pr(s, change === "conflict"
      ? { verdict: "blocked", reasons: JSON.stringify("conflicting"), problem: "conflicting", since: T, doc: docWith([]) }
      : { verdict: "waiting", reasons: JSON.stringify("required:signoff"), doc: docWith([], "bbb") });
    expect(pokesTo(await l.tick(T + 60), B)).toEqual([]);
    expect(openQs(s).some((q) => q.id === "pr-7")).toBe(false);
    expect(openQs(s).map((q) => q.id)).toEqual(["routing"]);
  });

  test("a pending review-bot check holds the ask; once it finishes the loop asks with the gate and link, and pokes the Builder nothing", async () => {
    const { s } = squad();
    pr(s, { doc: docWith([cr("capy/review", "IN_PROGRESS"), cr("Proof hold", "COMPLETED", "FAILURE")]), reasons: JSON.stringify("checks-failing,checks-running") });
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s)).toEqual([]);
    pr(s, { doc: docWith([cr("capy/review", "COMPLETED", "SUCCESS"), cr("Proof hold", "COMPLETED", "FAILURE")]), reasons: JSON.stringify("checks-failing") });
    const acted = await l.tick(T + 5);
    expect(openQs(s).length).toBe(1);
    expect(String(entry(openQs(s)[0]).question)).toContain("PR #7 (lc/u1) waits on: Proof hold");
    expect(String(entry(openQs(s)[0]).question)).toContain("https://github.com/o/r/pull/7");
    expect(entry(openQs(s)[0]).options).toEqual(["Done — I cleared the gates", "Send back to the Builder"]);
    expect(pokesTo(acted, B)).toEqual([]);
    await l.tick(T + 10);
    expect(openQs(s).length).toBe(1); // one ask per head
  });

  test("a thread posted after the ask withdraws it and pokes the Builder; clearing it re-asks once", async () => {
    const { s } = squad();
    pr(s, { doc: docWith([cr("Proof hold", "COMPLETED", "FAILURE")]) });
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s).length).toBe(1);
    pr(s, { verdict: "blocked", reasons: JSON.stringify("threads:1"), threads: 1, problem: "threads" });
    const acted = await l.tick(T + 5);
    expect(openQs(s)).toEqual([]);
    const closed = s.db.query("SELECT answer, answered_via FROM questions WHERE id = 'pr-7' ORDER BY seq DESC LIMIT 1").get() as Row;
    expect(String(closed.answer)).toContain("withdrawn");
    expect(pokesTo(acted, B).length).toBeGreaterThan(0);
    pr(s, { verdict: "blocked", reasons: JSON.stringify("checks-failing"), threads: 0, problem: "checks-failing" });
    await l.tick(T + 10);
    expect(openQs(s).length).toBe(1);
    await l.tick(T + 15);
    expect(openQs(s).length).toBe(1);
  });

  test("no ask while the Builder still works; the ask lands once it stops", async () => {
    const { s } = squad();
    s.upsert("observed_workers", { project: "fx", wt: B }, { state: "working", observed_at: T });
    pr(s, { doc: docWith([cr("Proof hold", "COMPLETED", "FAILURE")]) });
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s)).toEqual([]);
    s.upsert("observed_workers", { project: "fx", wt: B }, { state: "idle", observed_at: T });
    await l.tick(T + 5);
    expect(openQs(s).length).toBe(1);
  });

  test("a red non-gate check after the ask withdraws it", async () => {
    const { s } = squad();
    pr(s, { doc: docWith([cr("Proof hold", "COMPLETED", "FAILURE")], "aaa") });
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s).length).toBe(1);
    pr(s, { doc: docWith([cr("Proof hold", "COMPLETED", "FAILURE"), cr("build", "COMPLETED", "FAILURE")], "aaa"), reasons: JSON.stringify("checks-failing") });
    await l.tick(T + 5);
    expect(openQs(s)).toEqual([]);
    expect(String((s.db.query("SELECT answer FROM questions WHERE id = 'pr-7' ORDER BY seq DESC LIMIT 1").get() as Row).answer)).toContain("withdrawn");
  });

  test("a project human_checks entry makes a custom check a gate", async () => {
    const { s } = squad();
    s.upsert("config", { project: "fx", file: "github", key: "human_checks" }, { value: "Deploy hold", observed_at: T });
    pr(s, { verdict: "waiting", reasons: JSON.stringify("required:Deploy hold"), doc: docWith([]) });
    await loop(s).tick(T);
    expect(openQs(s).length).toBe(1);
    expect(String(entry(openQs(s)[0]).question)).toContain("waits on: Deploy hold");
  });

  test("answer routing: Send back pokes the Builder with the operator's words and copies the Lead; Done pokes no one", async () => {
    const { s } = squad();
    pr(s, { doc: docWith([cr("Proof hold", "COMPLETED", "FAILURE")]) });
    await loop(s).tick(T);
    expect(openQs(s).length).toBe(1);
    const poked: { wt: string; text: string }[] = [];
    const exec = async (ans: string) => {
      // The board marks the question answered before the loop routes it.
      const a = boardAnswer(s, ans);
      const x = { store: s, project: "fx", now: T + 100, poked: new Set<string>(),
        act: { seat: () => ({ send: async () => ({ code: 0, out: "", err: "" }) }),
          driver: () => ({ poke: async (m: Row, text: string) => { poked.push({ wt: String(m.wt), text }); return "sent"; } }) } };
      return answerFulfiller.exec(a, x as never);
    };
    expect(await exec("Send back to the Builder: please rebase first")).toMatchObject({ done: true });
    expect(poked.some((p) => p.wt === B && p.text.includes("please rebase first"))).toBe(true);
    expect(poked.some((p) => p.wt === LEAD)).toBe(true);
    poked.length = 0;
    // Ask again (the answer closed the first), then Done.
    pr(s, { doc: docWith([cr("Proof hold", "COMPLETED", "FAILURE")], "bbb") });
    await loop(s).tick(T + 200);
    expect(await exec("Done — I cleared the gates")).toMatchObject({ done: true });
    expect(poked).toEqual([]);
    const ep = s.get("episodes", { project: "fx", subject: "lc/u1", kind: "lifecycle:pr-question" }) as Row;
    expect(ep).toMatchObject({ state: "done-wait", episode_key: "7|bbb|Proof hold", next_at: T + 100 + 86400 });
    await loop(s).tick(T + 200);
    expect(openQs(s)).toEqual([]); // Done does not re-ask on the next tick
  });

  test("a new push withdraws the question even while the gates still remain", async () => {
    const { s } = squad();
    pr(s, { doc: docWith([cr("Proof hold", "COMPLETED", "FAILURE")], "aaa") });
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s).length).toBe(1);
    pr(s, { doc: docWith([cr("Proof hold", "COMPLETED", "FAILURE")], "bbb") });
    await l.tick(T + 5);
    expect(openQs(s)).toEqual([]);
    expect(String((s.db.query("SELECT answer FROM questions WHERE id = 'pr-7' ORDER BY seq DESC LIMIT 1").get() as Row).answer)).toContain("new push");
  });

  test("Done waits a quiet day, reminds once, then alerts", async () => {
    const { s } = squad();
    pr(s, { doc: docWith([cr("Proof hold", "COMPLETED", "FAILURE")], "aaa") });
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s).length).toBe(1);
    // The operator answers Done while the gates are still open (as fulfil/answer records it).
    s.db.run("UPDATE questions SET status = 'answered', answer = 'Done', answered_via = 'board' WHERE id = 'pr-7'");
    s.upsert("episodes", { project: "fx", subject: "lc/u1", kind: "lifecycle:pr-question" }, { squad: "lc", episode_key: "7|aaa|Proof hold", state: "done-wait", next_at: T + 86400, source: "loop", observed_at: T });
    await l.tick(T + 3600);
    expect(openQs(s)).toEqual([]); // no re-ask until the head or gates change, or a quiet day
    const acted = await l.tick(T + 86400);
    expect(openQs(s).length).toBe(1); // the reminder
    s.db.run("UPDATE questions SET status = 'answered', answer = 'Done', answered_via = 'board' WHERE id = 'pr-7' AND status = 'open'");
    const ep = s.get("episodes", { project: "fx", subject: "lc/u1", kind: "lifecycle:pr-question" }) as Row;
    s.upsert("episodes", { project: "fx", subject: "lc/u1", kind: "lifecycle:pr-question" }, { state: "done-wait", next_at: T + 2 * 86400, observed_at: T + 86400 });
    expect(Number(ep.count)).toBe(2);
    const alerted = await l.tick(T + 2 * 86400);
    expect(alerted.some((a) => a.kind === "alert")).toBe(true);
    expect(openQs(s)).toEqual([]);
  });

  test("a question answered in a terminal follows the Done path on the next tick", async () => {
    const { s } = squad();
    pr(s, { doc: docWith([cr("Proof hold", "COMPLETED", "FAILURE")], "aaa") });
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s).length).toBe(1);
    s.db.run("UPDATE questions SET status = 'answered', answer = 'done', answered_via = 'terminal' WHERE id = 'pr-7'");
    await l.tick(T + 5);
    const ep = s.get("episodes", { project: "fx", subject: "lc/u1", kind: "lifecycle:pr-question" }) as Row;
    expect(ep).toMatchObject({ state: "done-wait", next_at: T + 5 + 86400 });
    expect(openQs(s)).toEqual([]);
  });

  test("merging the PR closes the loop's open question", async () => {
    const { s } = squad();
    pr(s, { doc: docWith([cr("Proof hold", "COMPLETED", "FAILURE")], "aaa") });
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s).length).toBe(1);
    pr(s, { state: "MERGED", verdict: "merged" });
    await l.tick(T + 5);
    expect(openQs(s)).toEqual([]);
  });

  test("with the Builder gone the answer reaches the Lead", async () => {
    const { s } = squad();
    pr(s, { doc: docWith([cr("Proof hold", "COMPLETED", "FAILURE")]) });
    await loop(s).tick(T);
    s.db.run("UPDATE members SET status = 'gone' WHERE wt = ?", [B]);
    const poked: { wt: string; text: string }[] = [];
    const a = boardAnswer(s, "Send back: fix the typo");
    const x = { store: s, project: "fx", now: T + 100, poked: new Set<string>(),
      act: { seat: () => ({ send: async () => ({ code: 0, out: "", err: "" }) }),
        driver: () => ({ poke: async (m: Row, text: string) => { poked.push({ wt: String(m.wt), text }); return "sent"; } }) } };
    expect(await answerFulfiller.exec(a, x as never)).toMatchObject({ done: true });
    expect(poked.map((p) => p.wt)).toEqual([LEAD]);
    expect(poked[0].text).toContain("fix the typo");
  });
});

// five-notes-plan U1: the open question blocks its unit, so it closes once nothing on it is open any more.
describe("the loop's open question closes once its gates clear", () => {
  const PQ = { project: "fx", subject: "lc/u1", kind: "lifecycle:pr-question" };
  const lastAnswer = (s: Store) => s.db.query("SELECT answer, answered_via FROM questions WHERE id = 'pr-7' ORDER BY seq DESC LIMIT 1").get() as Row;
  const thread = (resolved: boolean) => ({
    id: "T1", isResolved: resolved, isOutdated: false, path: "src/fix.ts", line: 12,
    comments: { nodes: [{ url: "https://github.com/o/r/pull/7#discussion_r100", author: { login: "review-bot" } }] },
    lastComments: { nodes: [
      { author: { login: "review-bot", __typename: "Bot" }, url: "https://github.com/o/r/pull/7#discussion_r100", createdAt: "2026-11-29T10:00:00Z", body: "P1 finding" },
      { author: { login: "op-login", __typename: "User" }, url: "https://github.com/o/r/pull/7#discussion_r200", createdAt: "2026-11-29T11:00:00Z", body: "Fixed.\n\n<!-- ds:reply fixed -->" },
    ] },
  });
  // The row as the GitHub observer writes it from a full read.
  function observe(s: Store, checks: unknown[], threads: unknown[] = [], set: Row = {}) {
    const n = {
      number: 7, state: "OPEN", isDraft: false, mergeable: "MERGEABLE", headRefOid: "aaa", url: "https://github.com/o/r/pull/7", reviewDecision: null,
      commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }] },
      reviews: { nodes: [] }, reviewThreads: { pageInfo: { hasNextPage: false }, nodes: threads },
    };
    const h = prHealth(n)!;
    pr(s, { verdict: h.verdict, reasons: JSON.stringify(h.reasons.join(",")), problem: problemKey(h.reasons), since: T, detail: "full", mergeable: "MERGEABLE",
      threads: threads.filter((x) => (x as Row).isResolved !== true).length, doc: JSON.stringify(storedDoc(n)), ...set });
  }
  const green = cr("tests", "COMPLETED", "SUCCESS"), hold = (conclusion: string) => cr("Proof hold", "COMPLETED", conclusion);
  // A squad whose loop merges, on a head the Builder finished.
  function merging(): Store {
    const { s } = squad();
    s.upsert("config", { project: "fx", file: "github", key: `default_branch:${NWO}` }, { value: "main", observed_at: T });
    s.upsert("config", { project: "fx", file: "limits.conf", key: "auto_merge" }, { value: "squash", observed_at: T });
    s.db.run("INSERT INTO finishes (key, project, squad, member, unit, gen, outcome, body, at) VALUES ('finish-unit:fx/lc/u1@aaa:ok', 'fx', 'lc', 'fx/lc/builder-u1', 'u1', NULL, 'ok', 'PR', ?)", [T]);
    return s;
  }
  const merges = (a: Action[]) => a.filter((x) => x.kind === "merge").length;
  const ruling = (s: Store, doneAt: number) => s.db.run(
    "INSERT INTO thread_rulings (project, repo, pr, thread, round, squad, unit, state, ruling, why, routed_at, done_at) VALUES ('fx', ?, 7, 'T0', 1, 'lc', 'u1', 'resolved', 'agree', 'sound', ?, ?)", [NWO, T - 200, doneAt]);

  test("an answered thread resolved on GitHub without a ruling closes it, and the merge follows", async () => {
    const s = merging();
    observe(s, [green], [thread(false)]);
    const l = loop(s);
    expect(merges(await l.tick(T))).toBe(0);
    expect(openQs(s).map((q) => entry(q).title)).toEqual(["PR #7 waits on: review threads answered (1)"]);
    observe(s, [green], [thread(true)]);
    await l.tick(T + 5);
    expect(openQs(s).length).toBe(0);
    expect(lastAnswer(s)).toEqual({ answer: "PR #7: nothing it asked about is still open; question closed", answered_via: "reality" });
    expect(s.get("squads", { project: "fx", topic: "lc" })?.status).toBe("running");
    expect(merges(await l.tick(T + 10))).toBe(1);
  });

  test("a human-gate check that turns green on the same head closes it, and the merge follows", async () => {
    const s = merging();
    observe(s, [green, hold("FAILURE")]);
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s).length).toBe(1);
    observe(s, [green, hold("SUCCESS")]);
    await l.tick(T + 5);
    expect(openQs(s).length).toBe(0);
    expect(merges(await l.tick(T + 10))).toBe(1);
  });

  test("a named check outside the required ones closes it too, once a required check is posted", async () => {
    const { s } = squad();
    observe(s, [green, hold("FAILURE")]);
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s).length).toBe(1);
    observe(s, [{ ...green, isRequired: true }, hold("SUCCESS")]);
    await l.tick(T + 5);
    expect(openQs(s).length).toBe(0);
  });

  test("a gate that comes back on the same head after the close asks again", async () => {
    const { s } = squad();
    observe(s, [green, hold("FAILURE")]);
    const l = loop(s);
    await l.tick(T);
    observe(s, [green, hold("SUCCESS")]);
    await l.tick(T + 5);
    expect(openQs(s).length).toBe(0);
    expect(s.get("episodes", PQ)?.state).toBe("closed");
    observe(s, [green, hold("FAILURE")]);
    await l.tick(T + 10);
    expect(openQs(s).map((q) => entry(q).title)).toEqual(["PR #7 waits on: Proof hold"]);
  });

  test("a required gate whose name has a comma closes it once it is posted green", async () => {
    const { s } = squad();
    pr(s, { verdict: "waiting", reasons: JSON.stringify("required:Review; legal"), detail: "full", doc: docWith([green]) });
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s).map((q) => entry(q).title)).toEqual(["PR #7 waits on: Review; legal"]);
    observe(s, [green, cr("Review, legal", "COMPLETED", "SUCCESS")]);
    await l.tick(T + 5);
    expect(openQs(s).length).toBe(0);
  });

  test("it stays open on a light read, and while a check it named is gone from the list", async () => {
    const { s } = squad();
    observe(s, [green, hold("FAILURE")]);
    const l = loop(s);
    await l.tick(T);
    observe(s, [green, hold("SUCCESS")], [], { detail: "light" });
    await l.tick(T + 5);
    expect(openQs(s).length).toBe(1);
    observe(s, [green]);
    await l.tick(T + 10);
    expect(openQs(s).length).toBe(1);
    observe(s, [green, hold("SUCCESS")]);
    await l.tick(T + 15);
    expect(openQs(s).length).toBe(0);
  });

  test("a named check that was skipped, neutral or stale did not pass, so it stays open", async () => {
    const { s } = squad();
    const run = (id: number, conclusion: string) => ({ ...hold(conclusion), databaseId: id });
    observe(s, [green, run(1, "CANCELLED")]);
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s).length).toBe(1);
    let at = T;
    const open: Record<string, number> = {};
    for (const c of ["SKIPPED", "NEUTRAL", "STALE", "SUCCESS"]) {
      observe(s, [green, run(1, "CANCELLED"), run(2, c)]);
      await l.tick(at += 5);
      open[c] = openQs(s).length;
    }
    expect(open).toEqual({ SKIPPED: 1, NEUTRAL: 1, STALE: 1, SUCCESS: 0 });
  });

  test("the text names the Thinker only for a thread question with a ruling resolved after it was asked", async () => {
    const texts: string[] = [];
    for (const [checks, threads, cleared, at] of [
      [[green, hold("FAILURE")], [], [[green, hold("SUCCESS")], []], T - 100],                  // a check, an old ruling
      [[green, hold("FAILURE")], [], [[green, hold("SUCCESS")], []], T + 3],                    // a check, a new ruling
      [[green], [thread(false)], [[green], [thread(true)]], T - 100],                           // a thread, an old ruling
      [[green], [thread(false)], [[green], [thread(true)]], T + 3],                             // a thread, a new ruling
    ] as [unknown[], unknown[], [unknown[], unknown[]], number][]) {
      const { s } = squad();
      observe(s, checks, threads);
      const l = loop(s);
      await l.tick(T);
      expect(openQs(s).length).toBe(1);
      ruling(s, at);
      observe(s, ...cleared);
      await l.tick(T + 5);
      texts.push(String(lastAnswer(s).answer).includes("settled by the Thinker") ? "thinker" : String(lastAnswer(s).answer));
    }
    const neutral = "PR #7: nothing it asked about is still open; question closed";
    expect(texts).toEqual([neutral, neutral, neutral, "thinker"]);
  });
});

// review-comment-escalation-gap U2: the incident behind this squad, replayed. A unit PR with green checks, no human gate,
// its Builder idle, and open Codex threads whose newest comment is the Builder's tagged reply, posted from
// the operator's own login. The row is written the way the GitHub observer writes it.
describe("answered review threads (review-comment-escalation-gap U2)", () => {
  const CODEX = { login: "chatgpt-codex-connector", __typename: "Bot" };
  const OP = { login: "op-login", __typename: "User" };
  type Th = { path: string; line: number; tag?: "fixed" | "disputed"; resolved?: boolean };
  const thread = (t: Th, i: number) => ({
    isResolved: t.resolved === true, isOutdated: false, path: t.path, line: t.line,
    comments: { nodes: [{ url: `https://github.com/o/r/pull/7#discussion_r${100 + i}`, author: { login: CODEX.login } }] },
    lastComments: { nodes: [
      { author: CODEX, url: `https://github.com/o/r/pull/7#discussion_r${100 + i}`, createdAt: "2026-11-29T10:00:00Z", body: `P1 finding ${i}` },
      ...(t.tag ? [{ author: OP, url: `https://github.com/o/r/pull/7#discussion_r${200 + i}`, createdAt: "2026-11-29T11:00:00Z",
        body: `${t.tag === "disputed" ? "Out of scope: the plan keeps this" : "Fixed in the last push"} (${t.path})\n\n<!-- ds:reply ${t.tag} -->` }] : []),
    ] },
  });
  const nodeOf = (threads: Th[], head = "aaa") => ({
    number: 7, state: "OPEN", isDraft: false, mergeable: "MERGEABLE", headRefOid: head, url: "https://github.com/o/r/pull/7", reviewDecision: null,
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [cr("tests", "COMPLETED", "SUCCESS")] } } } }] },
    reviews: { nodes: [] }, reviewThreads: { pageInfo: { hasNextPage: false }, nodes: threads.map(thread) },
  });
  // As prRow (observers/github.ts) writes it: verdict, reasons, the `threads` column (every unresolved one), the doc.
  function observe(s: Store, threads: Th[], head = "aaa") {
    const n = nodeOf(threads, head), h = prHealth(n)!;
    pr(s, { verdict: h.verdict, reasons: JSON.stringify(h.reasons.join(",")), problem: problemKey(h.reasons), since: T, detail: "full",
      threads: threads.filter((t) => !t.resolved).length, doc: JSON.stringify(storedDoc(n)) });
  }
  const INCIDENT: Th[] = [{ path: "src/fix.ts", line: 12, tag: "fixed" }, { path: "src/scope.ts", line: 40, tag: "disputed" }];

  test("the incident: one question naming both threads, disputed first, and no Builder, Lead or alert nag", async () => {
    const { s, root } = squad();
    observe(s, INCIDENT);
    const l = loop(s);
    const acted = await l.tick(T);
    expect(openQs(s).map((q) => q.id)).toEqual(["pr-7"]);
    // The board shows the unit as needing the operator, on the loop's question.
    const card = (buildBoard("fx", "", root, false) as Row).flow.cards.find((c: Row) => c.slug === "u1");
    expect(card).toMatchObject({ stage: "needs_you", needs_you: true, ask: "fx/lc/pr-7" });
    const e = entry(openQs(s)[0]), q = String(e.question);
    expect(e.title).toBe("PR #7 waits on: review threads answered (2)");
    expect(e.unit).toBe("u1");
    expect(e.options).toEqual([DONE_THREADS, "Send back to the Builder"]);
    expect(e.suggestion).toBe(DONE_THREADS);
    expect(q.indexOf("Builder disputes:")).toBeGreaterThan(-1);
    expect(q.indexOf("Builder disputes:")).toBeLessThan(q.indexOf("Builder says fixed:"));
    expect(q).toContain("- chatgpt-codex-connector on src/scope.ts:40 https://github.com/o/r/pull/7#discussion_r201\n  \"Out of scope: the plan keeps this (src/scope.ts)\"");
    expect(q).toContain("- chatgpt-codex-connector on src/fix.ts:12 https://github.com/o/r/pull/7#discussion_r200");
    expect(q).not.toContain("ds:reply");
    expect(String((s.get("squads", { project: "fx", topic: "lc" }) as Row).status)).toBe("waiting-on-you");
    expect(pokesTo(acted, B)).toEqual([]);
    // Hours on: the Builder hears nothing about the answered threads, and neither the Lead nor the Studio is told it is stale.
    for (const at of [T + 3600, T + 2 * 3600, T + 4 * 3600]) {
      const later = await l.tick(at);
      expect(pokesTo(later, B)).toEqual([]);
      expect(pokesTo(later, LEAD)).toEqual([]);
      expect(later.filter((a) => a.kind === "alert")).toEqual([]);
    }
    expect(openQs(s).length).toBe(1);
  });

  test("a fresh thread withdraws the question and pokes the Builder about that thread only; answering it asks again", async () => {
    const { s } = squad();
    observe(s, INCIDENT);
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s).length).toBe(1);
    observe(s, [...INCIDENT, { path: "src/new.ts", line: 7 }]);
    const acted = await l.tick(T + 5);
    expect(openQs(s)).toEqual([]);
    expect(String((s.db.query("SELECT answer FROM questions WHERE id = 'pr-7' ORDER BY seq DESC LIMIT 1").get() as Row).answer)).toContain("not ready (threads:1)");
    // The withdrawal pokes this tick; the pr-stale poke (naming the threads) the next, once no question is open.
    const texts = [...pokesTo(acted, B), ...pokesTo(await l.tick(T + 6), B)].map((p) => String((p.payload as Row).text ?? ""));
    expect(texts.length).toBe(2);
    expect(texts.some((t) => t.includes("src/new.ts:7"))).toBe(true);
    expect(texts.some((t) => t.includes("<!-- ds:reply disputed -->"))).toBe(true);
    for (const t of texts) { expect(t).not.toContain("src/fix.ts"); expect(t).not.toContain("src/scope.ts"); }
    observe(s, [...INCIDENT, { path: "src/new.ts", line: 7, tag: "fixed" }]);
    await l.tick(T + 10);
    expect(openQs(s).map((q) => entry(q).title)).toEqual(["PR #7 waits on: review threads answered (3)"]);
  });

  test("a push withdraws the question", async () => {
    const { s } = squad();
    observe(s, INCIDENT);
    const l = loop(s);
    await l.tick(T);
    expect(openQs(s).length).toBe(1);
    observe(s, INCIDENT, "bbb");
    await l.tick(T + 5);
    expect(openQs(s)).toEqual([]);
    expect(String((s.db.query("SELECT answer FROM questions WHERE id = 'pr-7' ORDER BY seq DESC LIMIT 1").get() as Row).answer)).toContain("new push");
  });

  test("a human gate next to answered threads: both named, the threads' Done option", async () => {
    const { s } = squad();
    const n = nodeOf([INCIDENT[1]]);
    n.commits.nodes[0].commit.statusCheckRollup.contexts.nodes.push(cr("Proof hold", "COMPLETED", "FAILURE"));
    const h = prHealth(n)!;
    pr(s, { verdict: h.verdict, reasons: JSON.stringify(h.reasons.join(",")), since: T, detail: "full", threads: 1, doc: JSON.stringify(storedDoc(n)) });
    await loop(s).tick(T);
    const e = entry(openQs(s)[0]);
    expect(e.title).toBe("PR #7 waits on: Proof hold, review threads answered (1)");
    expect(e.options).toEqual([DONE_THREADS, "Send back to the Builder"]);
    expect(String(e.question)).not.toContain("Builder says fixed:");
  });

  function exec(s: Store, ans: string, poked: { wt: string; text: string }[]) {
    const a = boardAnswer(s, ans);
    const x = { store: s, project: "fx", now: T + 100, poked: new Set<string>(),
      act: { seat: () => ({ send: async () => ({ code: 0, out: "", err: "" }) }),
        driver: () => ({ poke: async (m: Row, text: string) => { poked.push({ wt: String(m.wt), text }); return "sent"; } }) } };
    return answerFulfiller.exec(a, x as never);
  }

  test("the relabelled Done pokes no Builder and waits a quiet day on the same gates", async () => {
    const { s } = squad();
    observe(s, INCIDENT);
    const l = loop(s);
    await l.tick(T);
    const poked: { wt: string; text: string }[] = [];
    expect(await exec(s, DONE_THREADS, poked)).toMatchObject({ done: true, result: "loop" });
    expect(poked).toEqual([]);
    expect(s.get("episodes", { project: "fx", subject: "lc/u1", kind: "lifecycle:pr-question" }))
      .toMatchObject({ state: "done-wait", episode_key: "7|aaa|review threads answered (2)" });
    expect(pokesTo(await l.tick(T + 200), B)).toEqual([]);
    expect(openQs(s)).toEqual([]);
  });

  test("Send back pokes the Builder with the operator's words", async () => {
    const { s } = squad();
    observe(s, INCIDENT);
    await loop(s).tick(T);
    const poked: { wt: string; text: string }[] = [];
    expect(await exec(s, "Send back to the Builder: the dispute is right, but fix src/fix.ts again", poked)).toMatchObject({ done: true });
    expect(poked.some((p) => p.wt === B && p.text.includes("fix src/fix.ts again"))).toBe(true);
  });

  test("the relabelled Done answered in a terminal follows the Done path", async () => {
    const { s } = squad();
    observe(s, INCIDENT);
    const l = loop(s);
    await l.tick(T);
    s.db.run("UPDATE questions SET status = 'answered', answer = ?, answered_via = 'terminal' WHERE id = 'pr-7'", [DONE_THREADS]);
    const acted = await l.tick(T + 5);
    expect(pokesTo(acted, B)).toEqual([]);
    expect(s.get("episodes", { project: "fx", subject: "lc/u1", kind: "lifecycle:pr-question" })).toMatchObject({ state: "done-wait", next_at: T + 5 + 86400 });
  });
});

// review-thread-gate-routing U3: answered threads from review bots go to the squad's Thinker first; the operator's
// PR question waits for its rulings and lists only what the Thinker sends on, or what it never got.
describe("the Thinker rules on answered bot threads (review-thread-gate-routing U3)", () => {
  const BOT = { login: "chatgpt-codex-connector", __typename: "Bot" };
  const OP = { login: "op-login", __typename: "User" };
  const TH = "wt-t::/ws/ds-thinker-lc";
  const THINKER = { role: "thinker", suffix: "", wt: TH };
  // A bot thread the Builder answered from the operator's login; `human` opens it as a person, `reply` names the
  // reply (a new reply is a new url), `rebuttal` adds a bot comment after the reply.
  type Th = { id: string; line: number; human?: boolean; reply?: number; rebuttal?: boolean };
  const thread = (t: Th, i: number) => {
    const url = (n: number) => `https://github.com/o/r/pull/7#discussion_r${n}`;
    const opener = t.human ? OP : BOT;
    return {
      id: t.id, isResolved: false, isOutdated: false, path: `src/f${i}.ts`, line: t.line,
      comments: { nodes: [{ url: url(100 + i), author: opener }] },
      lastComments: { nodes: [
        { author: opener, url: url(100 + i), createdAt: "2026-11-29T10:00:00Z", body: `P1 finding ${i}` },
        { author: OP, url: url(t.reply ?? 200 + i), createdAt: "2026-11-29T11:00:00Z", body: `Out of scope: the plan keeps this (${i})\n\n<!-- ds:reply disputed -->` },
        ...(t.rebuttal ? [{ author: BOT, url: url(400 + i), createdAt: "2026-11-29T12:00:00Z", body: "Still wrong." }] : []),
      ] },
    };
  };
  function observe(s: Store, threads: Th[], head = "aaa") {
    const n = {
      number: 7, state: "OPEN", isDraft: false, mergeable: "MERGEABLE", headRefOid: head, url: "https://github.com/o/r/pull/7", reviewDecision: null,
      commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [cr("tests", "COMPLETED", "SUCCESS")] } } } }] },
      reviews: { nodes: [] }, reviewThreads: { pageInfo: { hasNextPage: false }, nodes: threads.map(thread) },
    };
    const h = prHealth(n, [], OP.login)!;
    pr(s, { verdict: h.verdict, reasons: JSON.stringify(h.reasons.join(",")), problem: problemKey(h.reasons), since: T, detail: "full",
      threads: threads.length, doc: JSON.stringify(storedDoc(n, OP.login)) });
  }
  const BOTS: Th[] = ["T1", "T2", "T3", "T4", "T5"].map((id, i) => ({ id, line: 10 + i }));
  const HUMAN: Th = { id: "T6", line: 60, human: true };
  const batches = (s: Store) => s.db.query("SELECT * FROM messages WHERE kind = 'threads' ORDER BY id").all() as Row[];
  const roundsOf = (s: Store, id: string) => s.db.query("SELECT * FROM thread_rulings WHERE thread = ? ORDER BY round").all(id) as Row[];
  // What `ds thread rule` writes (thread-rulings.ts rule()), on the thread's newest round.
  function rule(s: Store, id: string, ruling: string, why: string, at: number, recommend: string | null = null) {
    s.db.run("UPDATE thread_rulings SET state = 'ruled', ruling = ?, why = ?, recommend = ?, ruled_at = ?, head = 'aaa' WHERE thread = ? AND round = (SELECT MAX(round) FROM thread_rulings WHERE thread = ?)",
      [ruling, why, recommend, at, id, id]);
  }
  const prRowOf = (s: Store) => s.get("observed_prs", { project: "fx", ref: `${NWO}#7` }) as Row;

  test("five bot threads go to the Thinker in one message; the question waits for the rulings, then names the Thinker's ask and the human thread", async () => {
    const { s } = squad([THINKER]);
    observe(s, [...BOTS, HUMAN]);
    const l = loop(s);
    expect(pokesTo(await l.tick(T), B)).toEqual([]);
    const [m] = batches(s);
    expect(batches(s).length).toBe(1);
    expect(m).toMatchObject({ to_role: "thinker", needs_reply: 0, key: "threads:o/r#7:T1@1,T2@1,T3@1,T4@1,T5@1" });
    for (const id of ["T1", "T2", "T3", "T4", "T5"]) expect(String(m.body)).toContain(`ds thread rule 7 ${id} agree|reject|operator`);
    expect(String(m.body)).not.toContain("T6");
    expect(String(m.body)).toContain("Rule of thumb: agree when the dispute is sound");
    expect(String(m.body)).toContain("Rule within 60 minutes (thinker_rule_min)");
    expect(roundsOf(s, "T1")).toMatchObject([{ round: 1, state: "routed", squad: "lc", unit: "u1", answer_url: "https://github.com/o/r/pull/7#discussion_r200" }]);
    expect(openQs(s)).toEqual([]);
    await l.tick(T + 10);
    expect(batches(s).length).toBe(1);
    expect(openQs(s)).toEqual([]);
    // Rulings: one for the operator, four agreed: those wait in settling for the resolver (U4) and are no gate.
    rule(s, "T1", "operator", "a product call the plan does not settle", T + 20, "reject");
    for (const id of ["T2", "T3", "T4", "T5"]) rule(s, id, "agree", "the dispute is sound", T + 20);
    await l.tick(T + 40);
    expect(threadGatesFor(s, "fx", "lc", prRowOf(s), T + 40).settling.map((x) => x.id)).toEqual(["T2", "T3", "T4", "T5"]);
    expect(openQs(s).map((q) => entry(q).title)).toEqual(["PR #7 waits on: review threads answered (2)"]);
    const q = String(entry(openQs(s)[0]).question);
    expect(q).toContain("The Thinker asks you:");
    expect(q).toContain("The Thinker recommends reject: a product call the plan does not settle");
    expect(q).toContain("src/f5.ts:60");
    expect(q.indexOf("The Thinker asks you:")).toBeLessThan(q.indexOf("src/f5.ts:60"));
    for (const f of ["src/f1.ts", "src/f2.ts", "src/f3.ts", "src/f4.ts"]) expect(q).not.toContain(f);
    expect(String(entry(openQs(s)[0]).why)).toContain("the squad Thinker asks you");
    // The board's Done path computes the same key from the same groups.
    const qe = s.get("episodes", { project: "fx", subject: "lc/u1", kind: "lifecycle:pr-question" }) as Row;
    expect(qe.episode_key).toBe(prQuestionKey(7, prRowOf(s), [], [], threadGatesFor(s, "fx", "lc", prRowOf(s), T + 100)));
    expect(await exec(s, DONE_THREADS)).toMatchObject({ done: true });
    expect(s.get("episodes", { project: "fx", subject: "lc/u1", kind: "lifecycle:pr-question" })).toMatchObject({ state: "done-wait", episode_key: qe.episode_key });
  });

  test("with a thread in every group, Done and Send back write the key the lifecycle computes", async () => {
    const { s } = squad([THINKER]);
    const [routed, agreed, rejected, fresh] = BOTS;
    observe(s, [routed, agreed, rejected]);
    const l = loop(s);
    await l.tick(T);
    rule(s, agreed.id, "agree", "the dispute is sound", T + 5);
    rule(s, rejected.id, "reject", "the fix is not in the head", T + 5);
    await l.tick(T + 10);
    // The Builder is at work again, so the fresh thread stays pending (KTD7).
    s.upsert("observed_workers", { project: "fx", wt: B }, { state: "working", since: T + 15, observed_at: T + 15 });
    observe(s, [routed, agreed, rejected, fresh, HUMAN]);
    await l.tick(T + 20);
    const groups = threadGatesFor(s, "fx", "lc", prRowOf(s), T + 100);
    expect(Object.fromEntries((["pending", "routed", "settling", "returned", "operator"] as const).map((k) => [k, groups[k].map((x) => x.id)])))
      .toEqual({ pending: [fresh.id], routed: [routed.id], settling: [agreed.id], returned: [rejected.id], operator: [HUMAN.id] });
    const lifecycleKey = `7|aaa|${askState(prRowOf(s), [], [], groups)!.gates.join(",")}`;
    expect(lifecycleKey).toBe("7|aaa|review threads answered (1)");
    const ask = () => askOpen(s, "fx", "lc", { id: "pr-7", asker: "loop", blocking: false, unit: "u1", pr: 7, question: "PR #7 waits on: review threads answered (1)" });
    ask();
    const pq = () => s.get("episodes", { project: "fx", subject: "lc/u1", kind: "lifecycle:pr-question" }) as Row;
    expect(await exec(s, DONE_THREADS)).toMatchObject({ done: true });
    expect(pq().episode_key).toBe(lifecycleKey);
    s.db.run("DELETE FROM episodes WHERE kind = 'lifecycle:pr-question'");
    // The board answers an open asking only: the loop asks again before the second answer.
    ask();
    expect(await exec(s, "Send back to the Builder: look again")).toMatchObject({ done: true });
    expect(pq().episode_key).toBe(lifecycleKey);
  });

  test("a Thinker that does not rule within thinker_rule_min: every thread is the operator's", async () => {
    const { s } = squad([THINKER]);
    observe(s, [...BOTS, HUMAN]);
    const l = loop(s);
    await l.tick(T);
    await l.tick(T + 3599);
    expect(openQs(s)).toEqual([]);
    await l.tick(T + 3600);
    expect(openQs(s).map((q) => entry(q).title)).toEqual(["PR #7 waits on: review threads answered (6)"]);
    expect(String(entry(openQs(s)[0]).question)).toContain("(the Thinker did not rule in time)");
  });

  test("an open question closes once the Thinker settled every thread on it", async () => {
    const { s } = squad([THINKER]);
    observe(s, [BOTS[0]]);
    const l = loop(s);
    await l.tick(T);
    await l.tick(T + 3600);
    expect(openQs(s).length).toBe(1);
    rule(s, "T1", "agree", "the dispute is sound", T + 3610);
    await l.tick(T + 3620);
    expect(openQs(s).length).toBe(1);   // settling: no gate left, but nothing settled yet
    s.db.run("UPDATE thread_rulings SET state = 'resolved', done_at = ? WHERE thread = 'T1'", [T + 3625]);
    await l.tick(T + 3630);
    expect(openQs(s)).toEqual([]);
    expect(String((s.db.query("SELECT answer FROM questions WHERE id = 'pr-7' ORDER BY seq DESC LIMIT 1").get() as Row).answer)).toContain("review threads settled by the Thinker");
  });

  test("a reject goes back to the Builder once with a copy to the Lead; a new reply routes again; a second reject is the operator's, no poke", async () => {
    const { s } = squad([THINKER]);
    observe(s, [BOTS[0]]);
    const l = loop(s);
    await l.tick(T);
    rule(s, "T1", "reject", "the fix is not in the head", T + 5);
    const acted = await l.tick(T + 10);
    const pokes = pokesTo(acted, B).map((p) => String((p.payload as Row).text));
    expect(pokes.length).toBe(1);
    expect(pokes[0]).toContain("the Thinker rejected your answer on https://github.com/o/r/pull/7#discussion_r200");
    expect(pokes[0]).toContain("the fix is not in the head");
    expect(roundsOf(s, "T1")).toMatchObject([{ round: 1, state: "returned", done_at: T + 10 }]);
    expect(s.db.query("SELECT to_role, body FROM messages WHERE key = ?").get(`thread-reject:${roundsOf(s, "T1")[0].id}`)).toMatchObject({ to_role: "lead" });
    expect(pokesTo(await l.tick(T + 20), B)).toEqual([]);
    expect(openQs(s)).toEqual([]);
    // The Builder answers again: round 1 voids, round 2 goes out in a second message with the earlier ruling.
    observe(s, [{ ...BOTS[0], reply: 300 }]);
    await l.tick(T + 30);
    expect(roundsOf(s, "T1").map((r) => [r.round, r.state])).toEqual([[1, "void"], [2, "routed"]]);
    expect(batches(s).length).toBe(2);
    expect(String(batches(s)[1].body)).toContain("your previous ruling (round 1): reject — the fix is not in the head");
    rule(s, "T1", "reject", "still not fixed", T + 35);
    expect(pokesTo(await l.tick(T + 40), B)).toEqual([]);
    expect(roundsOf(s, "T1")[1].state).toBe("ruled");
    expect(openQs(s).map((q) => entry(q).title)).toEqual(["PR #7 waits on: review threads answered (1)"]);
    expect(String(entry(openQs(s)[0]).question)).toContain("the Thinker rejected the Builder's answer twice: still not fixed");
  });

  test("a reject for a gone Builder goes to the Lead, asking it to restart the Builder", async () => {
    const { s } = squad([THINKER]);
    observe(s, [BOTS[0]]);
    const l = loop(s);
    await l.tick(T);
    s.db.run("UPDATE members SET status = 'gone' WHERE wt = ?", [B]);
    rule(s, "T1", "reject", "the fix is not in the head", T + 5);
    const acted = await l.tick(T + 10);
    expect(pokesTo(acted, B)).toEqual([]);
    const lead = pokesTo(acted, LEAD).map((p) => String((p.payload as Row).text)).filter((t) => t.includes("rejected"));
    expect(lead.length).toBe(1);
    expect(lead[0]).toContain("the Thinker rejected the Builder's answer on https://github.com/o/r/pull/7#discussion_r200");
    expect(lead[0]).toContain("the unit's Builder is gone: restart it");
    expect(roundsOf(s, "T1")[0].state).toBe("returned");
  });

  test("a Builder that does not answer a reject within thinker_rule_min: the thread is the operator's", async () => {
    const { s } = squad([THINKER]);
    observe(s, [BOTS[0]]);
    const l = loop(s);
    await l.tick(T);
    rule(s, "T1", "reject", "the fix is not in the head", T + 5);
    await l.tick(T + 10);
    await l.tick(T + 3609);
    expect(openQs(s)).toEqual([]);
    await l.tick(T + 3610);
    expect(String(entry(openQs(s)[0]).question)).toContain("(the Builder did not answer the Thinker's reject)");
  });

  test("a bot comment after the reply keeps the round: the Builder's answer is still the thread's answer", async () => {
    const { s } = squad([THINKER]);
    observe(s, [BOTS[0]]);
    const l = loop(s);
    await l.tick(T);
    observe(s, [{ ...BOTS[0], rebuttal: true }]);
    await l.tick(T + 10);
    expect(roundsOf(s, "T1").map((r) => [r.round, r.state, r.last_url])).toEqual([
      [1, "routed", "https://github.com/o/r/pull/7#discussion_r200"]]);
    expect(batches(s).map((m) => m.key)).toEqual(["threads:o/r#7:T1@1"]);
  });

  test.each([["thinker_threads off", true], ["no Thinker in the squad", false]])("%s: the loop asks the operator at once", async (_, withThinker) => {
    const { s } = squad(withThinker ? [THINKER] : []);
    if (withThinker) s.upsert("config", { project: "fx", file: "limits.conf", key: "thinker_threads" }, { value: "off", observed_at: T });
    observe(s, BOTS);
    await loop(s).tick(T);
    expect(batches(s)).toEqual([]);
    expect(openQs(s).map((q) => entry(q).title)).toEqual(["PR #7 waits on: review threads answered (5)"]);
  });

  function exec(s: Store, ans: string) {
    const a = boardAnswer(s, ans);
    const x = { store: s, project: "fx", now: T + 100, poked: new Set<string>(),
      act: { seat: () => ({ send: async () => ({ code: 0, out: "", err: "" }) }), driver: () => ({ poke: async () => "sent" }) } };
    return answerFulfiller.exec(a, x as never);
  }
});
