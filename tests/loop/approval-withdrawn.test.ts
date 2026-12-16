// approval-withdrawn.test.ts — a GitHub approval that releases a marked unit's PR (squad/approval.ts) holds only while
// its reviewer's latest verdict still approves: "changes requested" or a dismissal withdraws it once
// (`merge_approval_withdrawn`), the PR is held and the loop's PR question comes back with Approve once nothing else
// blocks the PR. Another approver on the head releases instead; the operator's board release is never judged again.
// Real ticks over a hermetic state root holding one squad (lc), as approval-gate.test.ts does. No Orca, no network.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import type { Action, Actuator } from "../../bin/loop/core/plugins.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import lifecycle from "../../bin/loop/reconcilers/lifecycle.ts";
import answerFulfiller from "../../bin/loop/fulfil/answer.ts";
import { DONE_GATES } from "../../bin/loop/squad/pr-ready.ts";
import { APPROVAL_EP, APPROVAL_GATE, APPROVE, approvalHolds, recordRelease, releaseOf } from "../../bin/loop/squad/approval.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const T = 1_800_000_000;
const LEAD = "wt-lead::/ws/ds-lead-lc", B1 = "wt-b1::/ws/ds-builder-u1-lc";
const NWO = "o/r";
const MARK = { why: "the project's rules want a person to approve a change to the release flow", by: "plan" };

const temps: string[] = [], stores: Store[] = [];
const savedAutoMerge = process.env.DS_LOOP_AUTO_MERGE;
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  if (savedAutoMerge === undefined) delete process.env.DS_LOOP_AUTO_MERGE;
  else process.env.DS_LOOP_AUTO_MERGE = savedAutoMerge;
});

type Review = { state: string; login: string; oid: string };
const review = (r: Review) => ({ state: r.state, author: { login: r.login, __typename: "User" }, authorAssociation: "MEMBER", commit: { oid: r.oid }, submittedAt: "2027-01-15T00:00:00Z", body: "" });
const ok = (login: string, oid = "h1"): Review => ({ state: "APPROVED", login, oid });
const changes = (login: string, oid = "h1"): Review => ({ state: "CHANGES_REQUESTED", login, oid });
const dismissed = (login: string, oid = "h1"): Review => ({ state: "DISMISSED", login, oid });

// A root with one squad, lc: an idle Lead and a Builder on the marked unit u1 (PR 7), merge-ready on h1 with a finished head.
function squad(): Store {
  delete process.env.DS_LOOP_AUTO_MERGE;
  const root = mkdtempSync(join(tmpdir(), "zzwithdrawn-")); temps.push(root);
  cpSync(FIXTURE, root, { recursive: true });
  rmSync(join(root, "fx", "squads", "demo.json"));
  rmSync(join(root, "fx", "sweep", "pr-health.json"));
  const doc = {
    type: "feature", status: "running", repo: "path:/x/repo", lead_wt: LEAD,
    members: [{ role: "lead", suffix: "", wt: LEAD }, { role: "builder", suffix: "u1", wt: B1 }],
    units: [{ slug: "u1", pr: "7", status: "dispatched", builder_wt: B1, deps: [], hold: false, merge_approval: MARK }], leftovers: [],
  };
  writeFileSync(join(root, "fx", "squads", "lc.json"), JSON.stringify(doc, null, 2) + "\n");
  const s = open(root); stores.push(s);
  importJson(s);
  importConfig(s);
  s.upsert("config", { project: "fx", file: "github", key: "repo:path:/x/repo" }, { value: NWO, observed_at: T });
  s.upsert("config", { project: "fx", file: "github", key: `default_branch:${NWO}` }, { value: "main", observed_at: T });
  s.upsert("config", { project: "fx", file: "limits.conf", key: "auto_merge" }, { value: "squash", observed_at: T });
  for (const wt of [B1, LEAD]) s.upsert("observed_workers", { project: "fx", wt }, { state: "idle", since: null, observed_at: T });
  s.upsert("observed_worktrees", { project: "fx", wt: B1 }, { path: "/ws/ds-builder-u1-lc", branch: "feat-u1", observed_at: T });
  pr(s, "h1");
  finished(s, "h1");
  return s;
}
// PR 7 at `head` with these reviews (null: the doc has no reviews key, as a tick that could not read them), opened by
// `op`; `changesDecision` is GitHub's own review decision "changes requested"; `last` is the head commit as the observer
// reads it (its parents and signature).
function pr(s: Store, head: string, reviews: Review[] | null = [], at = T, opts: { changesDecision?: boolean; last?: Row } = {}) {
  s.upsert("observed_prs", { project: "fx", ref: `${NWO}#7` }, { pr: 7, repo: NWO, head: "feat-u1", state: "OPEN",
    verdict: opts.changesDecision ? "waiting" : "ready", review: opts.changesDecision ? "changes" : "none",
    base: "main", mergeable: "MERGEABLE", since: T, reasons: JSON.stringify(opts.changesDecision ? "changes-requested" : ""),
    url: `https://github.com/${NWO}/pull/7`,
    doc: JSON.stringify({ headRefOid: head, author: { login: "op" }, autoMergeRequest: null,
      ...(reviews ? { reviews: { nodes: reviews.map(review) } } : {}), ...(opts.last ? { commits: { nodes: [{ commit: opts.last }] } } : {}) }),
    observed_at: at });
}
const finished = (s: Store, head: string) =>
  s.db.query("INSERT OR IGNORE INTO finishes (key, project, squad, member, unit, gen, outcome, body, at) VALUES (?, 'fx', 'lc', ?, 'u1', NULL, 'ok', 'PR', ?)")
    .run(`finish-unit:fx/lc/u1@${head}:ok`, "fx/lc/builder-u1", T);
function loop(s: Store) {
  const l = new Loop(s, { observers: [], reconcilers: [lifecycle] }, { act() { /* record only */ } } as Actuator, { projects: () => ["fx"] });
  l.boot(T);
  return async (at: number) => (await l.tick(at)).actions;
}
const commit = (oid: string, parents: string[]): Row => ({ oid, parents: { nodes: parents.map((p) => ({ oid: p })) }, signature: { wasSignedByGitHub: true } });
const mergesU1 = (a: Action[]) => a.filter((x) => x.kind === "merge" && (x.payload as Row).unit === "u1");
const release = (s: Store) => s.get("episodes", { project: "fx", subject: "lc/u1", kind: APPROVAL_EP });
// The marked units whose release does not cover PR 7's head (none: not held).
const held = (s: Store, at: number) => approvalHolds(s, "fx", prRow(s), at).map((h) => h.slug);
const by = (s: Store) => JSON.parse(String(release(s)?.result ?? "{}")).by;
const prRow = (s: Store) => s.get("observed_prs", { project: "fx", ref: `${NWO}#7` })!;
const withdrawals = (s: Store) => (s.db.query("SELECT payload FROM events WHERE project = 'fx' AND kind = 'merge_approval_withdrawn' ORDER BY id").all() as Row[])
  .map((e) => JSON.parse(String(e.payload)) as Row);
const loopQ = (s: Store) => {
  const q = s.db.query("SELECT doc FROM questions WHERE project = 'fx' AND squad = 'lc' AND id = 'pr-7' AND status = 'open'").get() as Row | null;
  return q ? JSON.parse(String(q.doc)) as Row : null;
};
// The board's answer to question pr-7, through the answer fulfiller (the board marks the open asking answered first
// and files the request with its seq, as operator-writes.ts answerCore does).
async function answer(s: Store, ans: string, at: number) {
  const seq = Number((s.db.query("SELECT seq FROM questions WHERE id = 'pr-7' AND status = 'open' ORDER BY seq DESC LIMIT 1").get() as Row | null)?.seq);
  s.db.run("UPDATE questions SET status = 'answered', answer = ?, answered_via = 'board', answered_at = ? WHERE id = 'pr-7' AND status = 'open'", [ans, at]);
  const { row } = s.request("answer", { id: "pr-7", answer: ans, seq, via: "board" }, { project: "fx", squad: "lc", member: LEAD });
  const a: Action = { project: "fx", squad: "lc", member: LEAD, subject: `req:${row.id}`, kind: "answer", episode: `req:${row.id}`, payload: { id: "pr-7", answer: ans, seq, via: "board", request: Number(row.id) } };
  const x = { store: s, project: "fx", now: at, poked: new Set<string>(),
    act: { seat: () => ({ send: async () => ({ code: 0, out: "", err: "" }) }), driver: () => ({ poke: async () => "sent" }) } };
  return answerFulfiller.exec(a, x as never);
}
// A root whose PR 7 alice approved on h1, released and merged on the first tick.
async function approvedBy(reviews: Review[] = [ok("alice")]) {
  const s = squad(), tick = loop(s);
  pr(s, "h1", reviews);
  expect(mergesU1(await tick(T))).toHaveLength(1);
  expect(release(s)).toMatchObject({ episode_key: "h1", state: "released" });
  expect(by(s)).toBe("alice");
  return { s, tick };
}

describe("a GitHub release is judged again", () => {
  test("the reviewer's later CHANGES_REQUESTED withdraws it once: no release, no merge", async () => {
    const { s, tick } = await approvedBy();
    pr(s, "h1", [ok("alice"), changes("alice")], T + 60);
    expect(mergesU1(await tick(T + 60))).toEqual([]);
    expect(releaseOf(s, "fx", "lc", "u1", prRow(s), T + 60)).toBeNull();
    expect(release(s)?.state).toBe("withdrawn");
    expect(withdrawals(s)).toEqual([{ pr: 7, head: "h1", by: "alice", verdict: "CHANGES_REQUESTED" }]);
  });

  test("a COMMENTED review after the changes request (a thread reply) leaves it withdrawn", async () => {
    const { s, tick } = await approvedBy();
    pr(s, "h1", [ok("alice"), changes("alice"), { state: "COMMENTED", login: "alice", oid: "h1" }], T + 60);
    expect(mergesU1(await tick(T + 60))).toEqual([]);
    expect(release(s)?.state).toBe("withdrawn");
    expect(withdrawals(s)).toEqual([{ pr: 7, head: "h1", by: "alice", verdict: "CHANGES_REQUESTED" }]);
  });

  test("a dismissed approval withdraws it, and two more ticks write no second event", async () => {
    const { s, tick } = await approvedBy();
    pr(s, "h1", [dismissed("alice")], T + 60);
    expect(mergesU1(await tick(T + 60))).toEqual([]);
    expect(mergesU1(await tick(T + 120))).toEqual([]);
    expect(withdrawals(s)).toEqual([{ pr: 7, head: "h1", by: "alice", verdict: "DISMISSED" }]);
  });

  test("another approver with write access on the head releases instead, and the PR is not held", async () => {
    const { s, tick } = await approvedBy();
    pr(s, "h1", [ok("alice"), changes("alice"), ok("bob")], T + 60);
    await tick(T + 60);
    expect(held(s, T + 60)).toEqual([]);
    expect(release(s)).toMatchObject({ episode_key: "h1", state: "released" });
    expect(by(s)).toBe("bob");
    expect(withdrawals(s)).toEqual([]);
  });

  test("a doc with no reviews (an unread tick) or without the reviewer's review keeps the release", async () => {
    for (const reviews of [null, [ok("carol")]]) {
      const { s, tick } = await approvedBy();
      pr(s, "h1", reviews, T + 60);
      expect(releaseOf(s, "fx", "lc", "u1", prRow(s), T + 60)).toMatchObject({ head: "h1", by: "alice", how: "github" });
      await tick(T + 60);
      expect(release(s)?.state).toBe("released");
      expect(withdrawals(s)).toEqual([]);
    }
  });

  test("a board release is never judged again: a reviewer's changes request leaves it standing", () => {
    const s = squad();
    recordRelease(s, "fx", "lc", "u1", "h1", "operator", "board", T);
    // A review under the release's own name, so only the board/github distinction keeps it.
    pr(s, "h1", [changes("operator")], T + 60);
    expect(releaseOf(s, "fx", "lc", "u1", prRow(s), T + 60)).toMatchObject({ head: "h1", by: "operator", how: "board" });
    expect(release(s)?.state).toBe("released");
    expect(withdrawals(s)).toEqual([]);
  });

  test("a release dismissed across the loop's base update is not carried: the PR is held", async () => {
    const { s, tick } = await approvedBy();
    s.event("pr_branch_updated", { project: "fx", squad: "lc", unit: "u1", payload: { pr: 7, repo: NWO, base: "main", head: "h1", out: null } });
    pr(s, "h1u", [dismissed("alice")], T + 60, { last: commit("h1u", ["h1", "m9"]) });
    expect(mergesU1(await tick(T + 60))).toEqual([]);
    expect(release(s)).toMatchObject({ episode_key: "h1", state: "withdrawn" });
    expect(withdrawals(s)).toEqual([{ pr: 7, head: "h1", by: "alice", verdict: "DISMISSED" }]);
  });

  test("the same reviewer approving the head again releases it again", async () => {
    const { s, tick } = await approvedBy();
    pr(s, "h1", [ok("alice"), changes("alice")], T + 60);
    expect(mergesU1(await tick(T + 60))).toEqual([]);
    expect(held(s, T + 60)).toEqual(["u1"]);
    pr(s, "h1", [ok("alice"), changes("alice"), ok("alice")], T + 120);
    await tick(T + 120);
    expect(held(s, T + 120)).toEqual([]);
    expect(release(s)).toMatchObject({ episode_key: "h1", state: "released" });
  });
});

describe("the PR question comes back with Approve", () => {
  test("a question closed by the reviewer's approval is asked again once the approval is dismissed", async () => {
    const s = squad(), tick = loop(s);
    await tick(T);
    expect(loopQ(s)?.gates).toEqual([APPROVAL_GATE]);
    pr(s, "h1", [ok("alice")], T + 60);
    await tick(T + 60);
    expect(loopQ(s)).toBeNull();
    pr(s, "h1", [dismissed("alice")], T + 120);
    await tick(T + 120);
    await tick(T + 180);
    expect((loopQ(s)?.options as string[] | undefined)?.[0]).toBe(APPROVE);
  });

  test("a question answered Done, then approved on GitHub and dismissed, is asked again within the hour", async () => {
    const s = squad(), tick = loop(s);
    await tick(T);
    expect((await answer(s, DONE_GATES, T + 30))).toMatchObject({ done: true, result: "loop" });
    pr(s, "h1", [ok("alice")], T + 60);
    await tick(T + 60);
    expect(loopQ(s)).toBeNull();
    pr(s, "h1", [dismissed("alice")], T + 120);
    await tick(T + 120);
    await tick(T + 180);
    expect((loopQ(s)?.options as string[] | undefined)?.[0]).toBe(APPROVE);
  });

  test("while GitHub reports changes requested the PR is held with no question; once it clears, Approve is asked", async () => {
    const s = squad(), tick = loop(s);
    await tick(T);
    pr(s, "h1", [ok("alice")], T + 60);
    await tick(T + 60);
    expect(loopQ(s)).toBeNull();
    pr(s, "h1", [changes("alice")], T + 120, { changesDecision: true });
    expect(mergesU1(await tick(T + 120))).toEqual([]);
    expect(mergesU1(await tick(T + 180))).toEqual([]);
    expect(loopQ(s)).toBeNull();
    pr(s, "h1", [changes("alice")], T + 240);
    expect(mergesU1(await tick(T + 240))).toEqual([]);
    await tick(T + 300);
    expect((loopQ(s)?.options as string[] | undefined)?.[0]).toBe(APPROVE);
  });
});
