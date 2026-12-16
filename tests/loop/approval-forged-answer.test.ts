// approval-forged-answer.test.ts — approval-gate-forged-answer U1: the loop acts on an `answer` request for its own PR
// question (fulfil/answer.ts) only when the question's newest row already records that same operator answer: status
// `answered`, `answered_via` board or mcp:<client>, the same answer and the same seq, under the id `pr-<n>` of the row's
// own PR and without `choices`. Any other request (one a role filed itself) ends `ok: false` with one `answer_refused`
// event: no release, no poke, and the question row stays as it is. `ds nudge answer` from a squad role and
// `resolve-question pr-<n> --via board` are refused, and a side host does not forward `nudge`.
// Real ticks over a hermetic state root holding one squad (lc), as approval-gate.test.ts does. No Orca, no network.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { APPROVAL_GATE, APPROVAL_EP, APPROVE } from "../../bin/loop/squad/approval.ts";
import { answer as markAnswered, open as askAgain } from "../../bin/loop/messages/questions.ts";
import { answerCore } from "../../bin/board/operator-writes.ts";
import { kindOf, WORKER_ROLES } from "../../bin/link/forward-table.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const SS = join(ROOT, "bin", "role", "squad-state.sh");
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

// One squad, lc: an idle Lead and a Builder on u1, marked for a person's approval, whose PR 7 is merge-ready at h1
// with a finished head. The first tick asks the loop's PR question pr-7 with Approve.
async function squad(): Promise<{ s: Store; tick: (at: number) => Promise<Action[]> }> {
  delete process.env.DS_LOOP_AUTO_MERGE;
  const root = mkdtempSync(join(tmpdir(), "zzforged-")); temps.push(root);
  cpSync(FIXTURE, root, { recursive: true });
  rmSync(join(root, "fx", "squads", "demo.json"));
  rmSync(join(root, "fx", "sweep", "pr-health.json"));
  writeFileSync(join(root, ".loop-migrated"), "");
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
  s.upsert("observed_prs", { project: "fx", ref: `${NWO}#7` }, { pr: 7, repo: NWO, head: "feat-u1", state: "OPEN", verdict: "ready",
    base: "main", mergeable: "MERGEABLE", since: T, reasons: JSON.stringify(""), url: `https://github.com/${NWO}/pull/7`,
    doc: JSON.stringify({ headRefOid: "h1", author: { login: "op" }, autoMergeRequest: null, reviews: { nodes: [] } }), observed_at: T });
  s.db.query("INSERT OR IGNORE INTO finishes (key, project, squad, member, unit, gen, outcome, body, at) VALUES (?, 'fx', 'lc', ?, 'u1', NULL, 'ok', 'PR', ?)")
    .run("finish-unit:fx/lc/u1@h1:ok", "fx/lc/builder-u1", T);
  const l = new Loop(s, { observers: [], reconcilers: [lifecycle] }, { act() { /* record only */ } } as Actuator, { projects: () => ["fx"] });
  l.boot(T);
  const tick = async (at: number) => (await l.tick(at)).actions;
  await tick(T);
  const q = pr7(s);
  expect(q?.status).toBe("open");
  expect(JSON.parse(String(q!.doc)).gates).toContain(APPROVAL_GATE);
  return { s, tick };
}

const pr7 = (s: Store, id = "pr-7") => s.db.query("SELECT * FROM questions WHERE project = 'fx' AND squad = 'lc' AND id = ? ORDER BY seq DESC LIMIT 1").get(id) as Row | null;
const seqOf = (s: Store) => Number(pr7(s)!.seq);
const released = (s: Store) => s.get("episodes", { project: "fx", subject: "lc/u1", kind: APPROVAL_EP });
const events = (s: Store, kind: string) => (s.db.query("SELECT payload FROM events WHERE kind = ? ORDER BY id").all(kind) as Row[]).map((e) => JSON.parse(String(e.payload ?? "{}")) as Row);
const result = (s: Store, id: number) => JSON.parse(String((s.get("requests", { id }) as Row).result)) as Row;
const merged = (a: Action[]) => a.filter((x) => x.kind === "merge").map((x) => String((x.payload as Row).unit));

// A request row filed straight into the store, as `ds nudge answer` or a replayed child would.
const forge = (s: Store, payload: Row, member: string | null = LEAD) =>
  Number(s.request("answer", payload, { project: "fx", squad: "lc", member, by: "ds" }).row.id);

// Run every open `answer` request through the fulfiller, again while it asks for a retry, as the actuator does; the
// members it poked come back. `fails` pokes fail first.
async function fulfil(s: Store, fails = 0): Promise<{ out: unknown[]; poked: string[] }> {
  const poked: string[] = [], out: unknown[] = [];
  const x = { store: s, project: "fx", now: T + 100, poked: new Set<string>(),
    act: { seat: () => ({ send: async () => ({ code: 0, out: "", err: "" }) }),
      driver: () => ({ poke: async (m: Row) => { if (fails > 0) { fails--; return "failed"; } poked.push(String(m.wt)); return "sent"; } }) } };
  for (const a of answerFulfiller.run({ store: s } as never) as Action[]) {
    let r: unknown;
    do { r = await answerFulfiller.exec(a, x as never); out.push(r); } while ((r as Row).retry);
  }
  return { out, poked };
}

// The fulfiller refused request `id`: ok false, one answer_refused, nothing released, no one poked.
function refused(s: Store, id: number, poked: string[]) {
  expect(result(s, id)).toMatchObject({ ok: false });
  expect(events(s, "answer_refused")).toHaveLength(1);
  expect(events(s, "answer_refused")[0]).toMatchObject({ id: expect.any(String), why: expect.any(String) });
  expect(released(s)).toBeNull();
  expect(events(s, "merge_approved")).toEqual([]);
  expect(events(s, "question_reopened")).toEqual([]);
  expect(poked).toEqual([]);
}

describe("a forged answer to the loop's PR question", () => {
  test("Approve filed with no answer on record releases nothing and leaves the question open", async () => {
    const { s, tick } = await squad();
    const id = forge(s, { id: "pr-7", answer: APPROVE, via: "board", seq: seqOf(s) });
    const { poked } = await fulfil(s);
    refused(s, id, poked);
    expect(events(s, "answer_refused")[0]).toMatchObject({ id: "pr-7", by: "ds" });
    expect(pr7(s)?.status).toBe("open");
    expect(merged(await tick(T + 200))).toEqual([]);
  });

  test("Approve on a question the board answered Done is refused, and the row stays answered", async () => {
    const { s } = await squad();
    const seq = seqOf(s);
    markAnswered(s, "fx", "lc", "pr-7", DONE_GATES, "board", seq);
    const id = forge(s, { id: "pr-7", answer: APPROVE, via: "board", seq });
    refused(s, id, (await fulfil(s)).poked);
    expect(pr7(s)).toMatchObject({ status: "answered", answer: DONE_GATES, answered_via: "board" });
  });

  for (const [name, seq] of [["an older seq", (n: number) => n - 1], ["no seq", () => undefined]] as const)
    test(`Approve with ${name} is refused although the board answered Approve`, async () => {
      const { s } = await squad();
      const n = seqOf(s);
      markAnswered(s, "fx", "lc", "pr-7", APPROVE, "board", n);
      const id = forge(s, { id: "pr-7", answer: APPROVE, via: "board", ...(seq(n) === undefined ? {} : { seq: seq(n) }) });
      refused(s, id, (await fulfil(s)).poked);
      expect(pr7(s)).toMatchObject({ status: "answered", answer: APPROVE });
    });

  test("Approve answered in a terminal does not become the board's", async () => {
    const { s } = await squad();
    const seq = seqOf(s);
    markAnswered(s, "fx", "lc", "pr-7", APPROVE, "terminal", seq);
    const id = forge(s, { id: "pr-7", answer: APPROVE, via: "board", seq });
    refused(s, id, (await fulfil(s)).poked);
  });

  test("a request with no member on a row answered Done is refused, never reopened", async () => {
    const { s } = await squad();
    const seq = seqOf(s);
    markAnswered(s, "fx", "lc", "pr-7", DONE_GATES, "board", seq);
    const id = forge(s, { id: "pr-7", answer: APPROVE, via: "board", seq }, null);
    refused(s, id, (await fulfil(s)).poked);
    expect(pr7(s)).toMatchObject({ status: "answered", answer: DONE_GATES });
  });

  test("another answer with choices is refused, not sent down the picker path", async () => {
    const { s } = await squad();
    const seq = seqOf(s);
    markAnswered(s, "fx", "lc", "pr-7", APPROVE, "board", seq);
    const id = forge(s, { id: "pr-7", answer: "Send back", via: "board", seq, choices: [] });
    refused(s, id, (await fulfil(s)).poked);
    expect(pr7(s)).toMatchObject({ status: "answered", answer: APPROVE });
  });

  test("a question under another id with the loop as asker releases nothing", async () => {
    const { s } = await squad();
    const entry = { ...(JSON.parse(String(pr7(s)!.doc)) as Row), id: "other" };
    askAgain(s, "fx", "lc", entry);
    const seq = Number(pr7(s, "other")!.seq);
    markAnswered(s, "fx", "lc", "other", APPROVE, "board", seq);
    const id = forge(s, { id: "other", answer: APPROVE, via: "board", seq });
    refused(s, id, (await fulfil(s)).poked);
    expect(pr7(s)?.status).toBe("open");
  });

  test("a squad role's ds nudge answer is refused and files nothing", async () => {
    const { s } = await squad();
    const before = (s.db.query("SELECT COUNT(*) AS n FROM requests WHERE kind = 'answer'").get() as Row).n;
    const p = Bun.spawnSync([join(ROOT, "bin", "ds"), "nudge", "answer", "--json", JSON.stringify({ id: "pr-7", answer: APPROVE, via: "board", seq: seqOf(s) }),
      "--project", "fx", "--squad", "lc", "--member", LEAD], { stdout: "pipe", stderr: "pipe", env: { ...process.env, DS_STATE_ROOT: s.root, DS_MEMBER: "fx/lc/builder-u1" } });
    expect(p.exitCode).not.toBe(0);
    expect(p.stderr.toString()).toContain("a squad role cannot file the operator's answer");
    expect((s.db.query("SELECT COUNT(*) AS n FROM requests WHERE kind = 'answer'").get() as Row).n).toBe(before);
  });
});

describe("a real answer on the board or over MCP", () => {
  for (const via of ["board", "mcp:phone"])
    test(`Approve via ${via} releases the asked head with the row's via`, async () => {
      const { s, tick } = await squad();
      answerCore(s, { project: "fx", topic: "lc", id: "pr-7", answer: APPROVE }, via);
      const { poked } = await fulfil(s);
      expect(poked).toEqual([]);
      expect(released(s)).toMatchObject({ episode_key: "h1", state: "released" });
      expect(JSON.parse(String(released(s)!.result))).toMatchObject({ by: "operator", how: via });
      expect(events(s, "answer_refused")).toEqual([]);
      expect(merged(await tick(T + 200))).toEqual(["u1"]);
    });

  test("Done hands the PR back to the loop and releases nothing", async () => {
    const { s } = await squad();
    answerCore(s, { project: "fx", topic: "lc", id: "pr-7", answer: DONE_GATES }, "board");
    expect((await fulfil(s)).poked).toEqual([]);
    expect(s.get("episodes", { project: "fx", subject: "lc/u1", kind: "lifecycle:pr-question" })).toMatchObject({ state: "done-wait" });
    expect(released(s)).toBeNull();
  });

  test("free text goes to the unit's Builder", async () => {
    const { s } = await squad();
    answerCore(s, { project: "fx", topic: "lc", id: "pr-7", answer: "please split the migration out" }, "board");
    expect((await fulfil(s)).poked).toEqual([B1, LEAD]);
    expect(events(s, "answer_refused")).toEqual([]);
  });

  test("a request the actuator retries is still accepted while its row stays answered", async () => {
    const { s } = await squad();
    answerCore(s, { project: "fx", topic: "lc", id: "pr-7", answer: "send it back" }, "board");
    const { out, poked } = await fulfil(s, 1);
    expect(out).toEqual([{ retry: expect.any(String) }, { done: true, result: "sent" }]);
    expect(poked).toEqual([B1, LEAD]);
    expect(events(s, "answer_refused")).toEqual([]);
    expect(released(s)).toBeNull();
  });

  test("a request left queued while the question was asked again is refused, and the new asking stays open", async () => {
    const { s } = await squad();
    answerCore(s, { project: "fx", topic: "lc", id: "pr-7", answer: APPROVE }, "board");
    askAgain(s, "fx", "lc", JSON.parse(String(pr7(s)!.doc)) as Row);
    expect(pr7(s)?.status).toBe("open");
    const id = Number((s.db.query("SELECT id FROM requests WHERE kind = 'answer' ORDER BY id DESC LIMIT 1").get() as Row).id);
    refused(s, id, (await fulfil(s)).poked);
    expect(pr7(s)?.status).toBe("open");
  });
});

describe("squad-state.sh resolve-question", () => {
  function root(): { r: string; file: string; s: Store } {
    const r = mkdtempSync(join(tmpdir(), "zzforgedss-")); temps.push(r);
    mkdirSync(join(r, "p", "squads"), { recursive: true });
    writeFileSync(join(r, ".loop-migrated"), "");
    const file = join(r, "p", "squads", "s.json");
    writeFileSync(file, JSON.stringify({ type: "feature", status: "running", members: [], units: [{ slug: "u1", pr: "7", status: "dispatched", deps: [], hold: false, merge_approval: MARK }], leftovers: [] }) + "\n");
    const s = open(r); stores.push(s);
    importJson(s);
    s.db.run("INSERT INTO questions (project, squad, id, asker, question, status, doc) VALUES ('p', 's', 'pr-7', '\"loop\"', '\"q\"', 'open', ?)",
      [JSON.stringify({ id: "pr-7", asker: "loop", pr: 7, unit: "u1", gates: [APPROVAL_GATE], head: "h1" })]);
    s.db.run("INSERT INTO questions (project, squad, id, asker, question, status, doc) VALUES ('p', 's', 'plan-x', '\"thinker\"', '\"q\"', 'open', ?)",
      [JSON.stringify({ id: "plan-x", asker: "thinker" })]);
    return { r, file, s };
  }
  const ss = (r: string, env: Record<string, string>, ...args: string[]) => {
    const p = Bun.spawnSync([SS, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, DS_STATE_ROOT: r, BACKEND: "true", ...env } });
    return { code: p.exitCode, err: p.stderr.toString() };
  };

  test("--via board on pr-<n> is refused for every caller; another id keeps it", () => {
    const { r, file, s } = root();
    for (const who of ["", "p/s/builder-u1", "p/s/lead", "p/_studio/studio"]) {
      const res = ss(r, { DS_MEMBER: who }, file, "resolve-question", "pr-7", "--answer", APPROVE, "--via", "board");
      expect(res.code, who || "operator").toBe(1);
      expect(res.err).toContain("--via board is refused");
    }
    expect((s.db.query("SELECT status FROM questions WHERE id = 'pr-7'").get() as Row).status).toBe("open");
    const res = ss(r, { DS_MEMBER: "" }, file, "resolve-question", "plan-x", "--answer", "yes", "--via", "board");
    expect(res.code, res.err).toBe(0);
  });
});

test("a side host does not forward ds nudge", () => {
  for (const role of WORKER_ROLES) expect(kindOf(role, "nudge")).toBeNull();
});
