// thread-rulings.test.ts — review-thread-gate-routing U2: `ds thread rule` records a squad Thinker's ruling on a
// routed round, and refuses every other caller and every thread that is not the Thinker's to rule.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { rounds, rule, thinkerAt, type RuleInput } from "../../bin/loop/squad/thread-rulings.ts";
import { run as threadCli } from "../../bin/commands/thread.ts";
import { storedDoc } from "../../bin/loop/observers/github.ts";
import { threadGates } from "../../bin/loop/squad/pr-ready.ts";

const T = 1_800_000_000;
const WS = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo";
const THINKER = `${WS}/ds-fx-thinker-demo`, BUILDER = `${WS}/ds-fx-builder-u1-demo`, OTHER = `${WS}/ds-fx-thinker-other`;
const dirOf = (wt: string) => wt.slice(wt.indexOf("::") + 2);
const THINKER_ENV = { DS_MEMBER: "fx/demo/thinker", DS_WT: dirOf(THINKER), ORCA_TERMINAL_HANDLE: "term-thinker", CLAUDE_PROJECT_DIR: dirOf(THINKER) };

const temps: string[] = [], stores: Store[] = [];
const saved = process.env.DS_STATE_ROOT;
afterEach(() => {
  if (saved === undefined) delete process.env.DS_STATE_ROOT; else process.env.DS_STATE_ROOT = saved;
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

// `person` is also the login `gh` runs as: a Builder's tagged reply posts from it.
const bot = { login: "codex", __typename: "Bot" }, person = { login: "sam", __typename: "User" };
const thread = (id: string, o: { first?: object; reply?: string | null; resolved?: boolean } = {}) => ({
  id, isResolved: !!o.resolved, path: "a.ts", line: 3, comments: { nodes: [{ author: o.first ?? bot, url: `u/${id}/0`, body: "finding" }] },
  lastComments: { nodes: [{ author: o.first ?? bot, url: `u/${id}/0`, body: "finding" },
    ...(o.reply === null ? [] : [{ author: person, url: `u/${id}/1`, body: o.reply ?? "no\n<!-- ds:reply disputed -->" }])] },
});
const THREADS = [thread("T_bot"), thread("T_two"), thread("T_human", { first: person }), thread("T_open", { reply: null }), thread("T_done", { resolved: true }), thread("T_unrouted")];

function putPr(s: Store, pr: number, threads: object[], head = "abc123") {
  s.upsert("observed_prs", { project: "fx", ref: `o/r#${pr}` }, { repo: "o/r", pr, state: "OPEN", observed_at: T,
    doc: JSON.stringify(storedDoc({ headRefOid: head, reviewThreads: { nodes: threads } }, person.login)) });
}
function route(s: Store, id: string, o: Row = {}) {
  s.upsert("thread_rulings", { project: "fx", repo: "o/r", pr: 7, thread: id, round: (o.round as number) ?? 1 },
    { squad: "demo", unit: "u1", answer_url: `u/${id}/1`, last_url: `u/${id}/1`, state: "routed", routed_at: T, ...o });
}

function rig() {
  const d = mkdtempSync(join(tmpdir(), "zzthread-"));
  temps.push(d);
  process.env.DS_STATE_ROOT = d;
  const s = open(d);
  stores.push(s);
  for (const topic of ["demo", "other"]) s.upsert("squads", { project: "fx", topic }, { repo: "main", status: "running", observed_at: T, updated_at: T });
  s.upsert("config", { project: "fx", file: "github", key: "repo:main" }, { value: "o/r", observed_at: T });
  for (const [squad, role, suffix, wt] of [["demo", "thinker", "", THINKER], ["demo", "builder", "u1", BUILDER], ["other", "thinker", "", OTHER]])
    s.upsert("members", { project: "fx", squad, wt }, { role, suffix, status: "running", observed_at: T, updated_at: T });
  s.upsert("observed_terminals", { project: "fx", handle: "term-thinker" }, { wt: THINKER, observed_at: T });
  s.upsert("observed_terminals", { project: "fx", handle: "term-builder" }, { wt: BUILDER, observed_at: T });
  s.upsert("units", { project: "fx", squad: "demo", slug: "u1" }, { pr: "7", status: "dispatched", observed_at: T, updated_at: T });
  s.upsert("units", { project: "fx", squad: "other", slug: "u9" }, { pr: "9", status: "dispatched", observed_at: T, updated_at: T });
  putPr(s, 7, THREADS);
  putPr(s, 9, [thread("T_nine")]);
  for (const id of ["T_bot", "T_two", "T_human", "T_open", "T_done"]) route(s, id);
  s.upsert("thread_rulings", { project: "fx", repo: "o/r", pr: 9, thread: "T_nine", round: 1 }, { squad: "other", answer_url: "u/T_nine/1", last_url: "u/T_nine/1", routed_at: T });
  return { s, d };
}

const ask = (s: Store, over: Partial<RuleInput> = {}, env: Record<string, string> = THINKER_ENV, top = dirOf(THINKER)) =>
  rule(s, top, { pr: 7, thread: "T_bot", ruling: "agree", why: "the dispute is sound", ...over }, env, T + 10);
const snapshot = (s: Store) => JSON.stringify([rounds(s), s.db.query("SELECT kind FROM events").all()]);
const journal = (d: string) => join(d, "fx", "journals", "demo-thinker.md");

function refused(s: Store, d: string, why: RegExp, call: () => ReturnType<typeof rule>) {
  const before = snapshot(s), r = call();
  expect(r.ok).toBe(false);
  if (!r.ok) { expect(r.why).toMatch(why); expect(r.why).not.toContain("\n"); }
  expect(snapshot(s)).toBe(before);
  expect(existsSync(journal(d))).toBe(false);
}

describe("ds thread rule", () => {
  test("records agree, reject and operator rulings with the member, the head, an event and a journal line", async () => {
    const { s, d } = rig();
    route(s, "T_unrouted");
    for (const [id, ruling, recommend] of [["T_bot", "agree", null], ["T_two", "reject", null], ["T_unrouted", "operator", "reject"]] as const) {
      const r = ask(s, { thread: id, ruling, recommend, why: `why ${id}` });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.round).toMatchObject({ state: "ruled", ruling, recommend, why: `why ${id}`, head: "abc123", member: "fx/demo/thinker", handle: "term-thinker", ruled_at: T + 10 });
    }
    expect(s.db.query("SELECT count(*) AS n FROM events WHERE kind = 'thread_ruled'").get()).toEqual({ n: 3 });
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await threadCli(["list", "7", "--project", "fx"]);
      const out = log.mock.calls.map((c) => String(c[0])).join("\n");
      expect(out).toContain("o/r#7 T_unrouted round 1 [ruled] operator (recommends reject) — why T_unrouted");
      expect(out).toContain("o/r#7 T_human round 1 [routed]");
      expect(out).not.toContain("o/r#9");
    } finally { log.mockRestore(); }
    const lines = readFileSync(journal(d), "utf8");
    expect(lines).toContain("[decision] thread o/r#7 T_bot: agree — why T_bot");
    expect(lines).toContain("thread o/r#7 unrouted: operator (recommends reject) — why T_unrouted");
  });

  test("refuses a bad ruling and writes nothing", () => {
    const { s, d } = rig();
    refused(s, d, /why is empty/, () => ask(s, { why: "  " }));
    refused(s, d, /needs --recommend/, () => ask(s, { ruling: "operator" }));
    refused(s, d, /agree or reject/, () => ask(s, { ruling: "operator", recommend: "maybe" }));
    refused(s, d, /operator ruling only/, () => ask(s, { recommend: "agree" }));
    refused(s, d, /not other/, () => ask(s, { project: "other" }));
  });

  test("refuses a thread that is not the Thinker's to rule", () => {
    const { s, d } = rig();
    refused(s, d, /person opened or wrote/, () => ask(s, { thread: "T_human" }));
    refused(s, d, /not answered/, () => ask(s, { thread: "T_open" }));
    refused(s, d, /already resolved/, () => ask(s, { thread: "T_done" }));
    refused(s, d, /not routed/, () => ask(s, { thread: "T_unrouted" }));
    refused(s, d, /no review thread/, () => ask(s, { thread: "T_nope" }));
    refused(s, d, /no unit PR of squad demo/, () => ask(s, { pr: 9, thread: "T_nine" }));
    refused(s, d, /no unit PR/, () => ask(s, { pr: 99 }));
    route(s, "T_two", { round: 2, state: "void", error: "human" });
    refused(s, d, /person opened or wrote/, () => ask(s, { thread: "T_two" }));
  });

  test("refuses a round whose binding no longer matches, and a PR that is not open", () => {
    const { s, d } = rig();
    putPr(s, 7, [thread("T_bot", { reply: "again\n<!-- ds:reply fixed -->" }), thread("T_two")]);
    route(s, "T_bot", { answer_url: "u/T_bot/old" });
    refused(s, d, /changed since it was routed/, () => ask(s));
    route(s, "T_two", { last_url: "u/T_two/old" });
    refused(s, d, /changed since it was routed/, () => ask(s, { thread: "T_two" }));
    s.upsert("observed_prs", { project: "fx", ref: "o/r#7" }, { state: "MERGED" });
    refused(s, d, /not open/, () => ask(s));
  });

  test("only the squad's live Thinker rules, and every identity source that is set must name it", () => {
    const { s, d } = rig();
    refused(s, d, /only a squad's Thinker/, () => ask(s, {}, {}, dirOf(BUILDER)));
    // A Builder with DS_MEMBER set to the Thinker: its folder, DS_WT, handle or project dir still names the Builder.
    refused(s, d, /this folder does not name/, () => ask(s, {}, { DS_MEMBER: "fx/demo/thinker" }, dirOf(BUILDER)));
    refused(s, d, /DS_WT does not name/, () => ask(s, {}, { ...THINKER_ENV, DS_WT: dirOf(BUILDER) }));
    refused(s, d, /ORCA_TERMINAL_HANDLE does not name/, () => ask(s, {}, { ...THINKER_ENV, ORCA_TERMINAL_HANDLE: "term-builder" }));
    refused(s, d, /ORCA_TERMINAL_HANDLE does not name/, () => ask(s, {}, { ...THINKER_ENV, ORCA_TERMINAL_HANDLE: "term-unknown" }));
    refused(s, d, /CLAUDE_PROJECT_DIR does not name/, () => ask(s, {}, { ...THINKER_ENV, CLAUDE_PROJECT_DIR: dirOf(BUILDER) }));
    refused(s, d, /DS_MEMBER does not name/, () => ask(s, {}, { DS_MEMBER: "nonsense", DS_WT: dirOf(THINKER) }));
    refused(s, d, /no unit PR of squad other/, () => ask(s, {}, {}, dirOf(OTHER)));
    expect(thinkerAt(s, dirOf(THINKER), {})).toMatchObject({ squad: "demo", member: THINKER });
    s.upsert("members", { project: "fx", squad: "demo", wt: THINKER }, { want: "stopped" });
    refused(s, d, /no live Thinker/, () => ask(s));
    s.upsert("members", { project: "fx", squad: "demo", wt: THINKER }, { want: "running" });
    s.upsert("squads", { project: "fx", topic: "demo" }, { status: "suspended" });
    refused(s, d, /no live Thinker/, () => ask(s));
  });

  test("a second ruling replaces the first while ruled, and is refused from resolving on", () => {
    const { s } = rig();
    expect(ask(s).ok).toBe(true);
    const again = ask(s, { ruling: "reject", why: "on a second read it is wrong" });
    expect(again.ok && again.round).toMatchObject({ ruling: "reject", why: "on a second read it is wrong", state: "ruled" });
    expect(rounds(s, { project: "fx", pr: 7 }).filter((r) => r.thread === "T_bot")).toHaveLength(1);
    for (const state of ["resolving", "resolved", "returned", "void", "failed"]) {
      s.upsert("thread_rulings", { project: "fx", repo: "o/r", pr: 7, thread: "T_bot", round: 1 }, { state });
      const r = ask(s);
      expect(!r.ok && r.why).toContain(`is ${state}`);
    }
  });

  test("the command has no --as", async () => {
    const { s } = rig();
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      const before = snapshot(s);
      expect(await threadCli(["rule", "7", "T_bot", "agree", "why", "--as", "demo/thinker"])).toBe(1);
      expect(String(err.mock.calls[0][0])).toBe("ds thread: unknown option --as");
      expect(snapshot(s)).toBe(before);
    } finally { err.mockRestore(); }
  });
});

describe("the round binding steps back over a trailing bot comment (the rule answerOf uses)", () => {
  const gates = (extra: object) => {
    const t = thread("T_bot");
    t.lastComments.nodes.push(extra as never);
    const doc = JSON.stringify(storedDoc({ reviewThreads: { nodes: [t] } }, person.login));
    // The round was routed when the Builder's tagged answer (u/T_bot/1) was the thread's newest comment.
    const round = { thread: "T_bot", round: 1, state: "ruled", ruling: "agree", answer_url: "u/T_bot/1", last_url: "u/T_bot/1" };
    return threadGates({ doc }, [round], { now: T, thinker: true, on: true, ruleMin: 60 });
  };
  test("a bot's thanks after the answer keeps the round bound, so the agreed thread settles", () => {
    const g = gates({ author: bot, url: "u/T_bot/2", body: "Thanks!" });
    expect(g.settling.map((x) => x.id)).toEqual(["T_bot"]);
    expect(g.stale).toEqual([]);
  });
  test("a person's comment after the answer voids the round: the thread is asked again", () => {
    const g = gates({ author: person, url: "u/T_bot/2", body: "No." });
    expect(g.settling).toEqual([]);
    // No longer an answered thread at all (its newest comment is a person's): it counts as open again.
    expect([g.settled, g.operator, g.pending, g.routed].flat()).toEqual([]);
  });
});
