// thread-replay.test.ts — review-thread-gate-routing U5: the U66 replay end to end. A unit PR with green checks, a
// finished Builder and six answered threads (three sound disputes, one "fixed", one product call, one a person
// opened) goes through the lifecycle, `ds thread rule`'s rule(), the resolver against a stub `gh`, the operator's
// one PR question and the board's PR card. Nothing calls GitHub.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import type { Action, Actuator } from "../../bin/loop/core/plugins.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import lifecycle from "../../bin/loop/reconcilers/lifecycle.ts";
import { threadResolve, type Comment, type ThreadGh } from "../../bin/loop/fulfil/thread-resolve.ts";
import { rule } from "../../bin/loop/squad/thread-rulings.ts";
import { problemKey, prHealth, storedDoc } from "../../bin/loop/observers/github.ts";
import { buildBoard } from "../../bin/board/board-data.ts";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "loop", "state");
const T = 1_800_000_000;
const LEAD = "wt-lead::/ws/ds-lead-lc", B = "wt-b1::/ws/ds-builder-u1-lc", TH = "wt-t::/ws/ds-thinker-lc";
const THINKER_ENV = { DS_MEMBER: "fx/lc/thinker", DS_WT: "/ws/ds-thinker-lc", ORCA_TERMINAL_HANDLE: "term-thinker", CLAUDE_PROJECT_DIR: "/ws/ds-thinker-lc" };
const BOT = { login: "chatgpt-codex-connector", __typename: "Bot" }, OP = { login: "op-login", __typename: "User" };

const temps: string[] = [], stores: Store[] = [];
const saved = process.env.DS_STATE_ROOT;
afterEach(() => {
  if (saved === undefined) delete process.env.DS_STATE_ROOT; else process.env.DS_STATE_ROOT = saved;
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function squad(): { s: Store; root: string } {
  const root = mkdtempSync(join(tmpdir(), "zzreplay-")); temps.push(root);
  process.env.DS_STATE_ROOT = root;
  cpSync(FIXTURE, root, { recursive: true });
  rmSync(join(root, "fx", "squads", "demo.json"));
  rmSync(join(root, "fx", "sweep", "pr-health.json"));
  writeFileSync(join(root, "fx", "squads", "lc.json"), JSON.stringify({
    type: "feature", status: "running", repo: "path:/x/repo", lead_wt: LEAD,
    members: [{ role: "lead", suffix: "", wt: LEAD }, { role: "builder", suffix: "u1", wt: B }, { role: "thinker", suffix: "", wt: TH }],
    units: [{ slug: "u1", status: "dispatched", builder_wt: B, deps: [], hold: false, pr: "7" }],
    leftovers: [],
  }, null, 2) + "\n");
  const s = open(root); stores.push(s);
  importJson(s);
  s.upsert("config", { project: "fx", file: "github", key: "repo:path:/x/repo" }, { value: "o/r", observed_at: T });
  s.upsert("observed_worktrees", { project: "fx", wt: B }, { path: "/ws/ds-builder-u1-lc", branch: "feat-u1", observed_at: T });
  for (const wt of [B, LEAD]) s.upsert("observed_workers", { project: "fx", wt }, { state: "idle", since: T, observed_at: T });
  s.upsert("observed_terminals", { project: "fx", handle: "term-thinker" }, { wt: TH, observed_at: T });
  return { s, root };
}

// The threads as GitHub holds them: the observer reads these and the stub `gh` writes to them.
type Thread = { id: string; path: string; resolved: boolean; comments: (Comment & { createdAt: string })[] };
const url = (id: string, n: number) => `https://github.com/o/r/pull/7#discussion_${id}_${n}`;
function thread(id: string, path: string, tag: "fixed" | "disputed", opener = BOT): Thread {
  return { id, path, resolved: false, comments: [
    { url: url(id, 0), author: opener, body: `P1 finding on ${path}`, createdAt: "2026-12-03T10:00:00Z" },
    { url: url(id, 1), author: OP, body: `Answer on ${path}\n\n<!-- ds:reply ${tag} -->`, createdAt: "2026-12-03T11:00:00Z" },
  ] };
}
function observe(s: Store, threads: Thread[], signOff = false) {
  const n = {
    number: 7, state: "OPEN", isDraft: false, mergeable: "MERGEABLE", headRefOid: "aaa", url: "https://github.com/o/r/pull/7", reviewDecision: null,
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: "CheckRun", name: "tests", databaseId: 1, status: "COMPLETED", conclusion: "SUCCESS", isRequired: false },
      ...(signOff ? [{ __typename: "StatusContext", context: "human sign-off", state: "PENDING", isRequired: false }] : [])] } } } }] },
    reviews: { nodes: [] },
    reviewThreads: { pageInfo: { hasNextPage: false }, nodes: threads.map((t) => ({
      id: t.id, isResolved: t.resolved, isOutdated: false, path: t.path, line: 3,
      comments: { nodes: t.comments.slice(0, 1) }, lastComments: { nodes: t.comments.slice(-3) },
    })) },
  };
  const h = prHealth(n, [], OP.login)!;
  s.upsert("observed_prs", { project: "fx", ref: "o/r#7" }, { pr: 7, repo: "o/r", head: "feat-u1", base: "main", state: "OPEN", url: n.url, observed_at: T,
    verdict: h.verdict, reasons: JSON.stringify(h.reasons.join(",")), problem: problemKey(h.reasons), since: T, detail: "full",
    threads: threads.filter((t) => !t.resolved).length, doc: JSON.stringify(storedDoc(n, OP.login)) });
}
function stubGh(threads: Thread[]) {
  const calls: { op: string; thread: string; body?: string }[] = [];
  const of = (id: string) => threads.find((t) => t.id === id)!;
  const gh: ThreadGh = {
    async read(id) {
      calls.push({ op: "read", thread: id });
      const t = of(id);
      return { resolved: t.resolved, head: "aaa", private: true, total: t.comments.length, comments: t.comments.map((c) => ({ ...c })), viewer: OP.login };
    },
    async reply(id, body) {
      calls.push({ op: "reply", thread: id, body });
      const t = of(id), u = url(id, t.comments.length);
      t.comments.push({ url: u, author: OP, body, createdAt: "2026-12-03T12:00:00Z" });
      return { url: u };
    },
    async resolve(id) { calls.push({ op: "resolve", thread: id }); of(id).resolved = true; return true; },
    async resetAt(_s, now) { return now + 900; },
  };
  return { gh, calls };
}

test("U66 replayed: the Thinker settles four threads, the loop resolves them, the operator gets one question, the card lists them", async () => {
  const { s, root } = squad();
  const AGREED = [thread("T_d1", "src/dispute1.ts", "disputed"), thread("T_d2", "src/dispute2.ts", "disputed"),
    thread("T_d3", "src/dispute3.ts", "disputed"), thread("T_fix", "src/fixed.ts", "fixed")];
  const product = thread("T_product", "src/tokens.ts", "disputed"), human = thread("T_human", "src/human.ts", "disputed", OP);
  const threads = [...AGREED, product, human];
  observe(s, threads);
  const got: Action[] = [];
  const act: Actuator = { act(a) { got.push(a); } };
  const loop = new Loop(s, { observers: [], reconcilers: [lifecycle] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  const questions = () => s.db.query("SELECT * FROM questions WHERE project = 'fx' AND squad = 'lc' ORDER BY seq").all() as Row[];
  const card = () => ((buildBoard("fx", "", root, false) as Row).squads.find((q: Row) => q.topic === "lc").units[0] as Row).threads;

  // One message to the Thinker for the five bot threads; no question while they are routed.
  await loop.tick(T);
  const batches = s.db.query("SELECT * FROM messages WHERE kind = 'threads'").all() as Row[];
  expect(batches).toHaveLength(1);
  expect(batches[0].to_role).toBe("thinker");
  for (const t of [...AGREED, product]) expect(String(batches[0].body)).toContain(`ds thread rule 7 ${t.id} `);
  expect(String(batches[0].body)).not.toContain("T_human");
  expect(questions()).toEqual([]);
  expect(card()).toBeNull();

  // The Thinker rules.
  const ruleAs = (id: string, ruling: "agree" | "operator", why: string, recommend?: string) =>
    expect(rule(s, "/ws/ds-thinker-lc", { pr: 7, thread: id, ruling, why, recommend }, THINKER_ENV, T + 10)).toMatchObject({ ok: true });
  for (const t of AGREED) ruleAs(t.id, "agree", `sound: ${t.path}`);
  ruleAs("T_product", "operator", "dismissed tokens are a product call", "agree");

  // The loop resolves the four agreed threads, each with a reply naming the ruling and an event.
  const { gh, calls } = stubGh(threads);
  const resolver = threadResolve({ gh, leak: async () => ({ ok: true as const }) });
  const ctx = { store: s, now: T + 20, project: "fx", act } as never;
  const due = resolver.run!(ctx) as Action[];
  expect(due).toHaveLength(4);
  for (const a of due) expect(await resolver.exec(a, ctx)).toEqual({ done: true, result: "resolved" });
  for (const t of AGREED) {
    expect(t.resolved).toBe(true);
    const reply = calls.find((c) => c.op === "reply" && c.thread === t.id)!;
    expect(reply.body!.split("\n")[0]).toBe(`dev-studio: settled by the squad Thinker — sound: ${t.path}`);
    expect(reply.body).toContain("<!-- ds:ruling agree -->");
  }
  expect(s.db.query("SELECT count(*) AS n FROM events WHERE kind = 'thread_resolved'").get()).toEqual({ n: 4 });

  // The observer reads the resolved threads; the operator gets one question.
  observe(s, threads);
  await loop.tick(T + 40);
  await loop.tick(T + 100);
  expect(questions()).toHaveLength(1);
  const entry = JSON.parse(String(questions()[0].doc)) as Row, q = String(entry.question);
  expect(entry.title).toBe("PR #7 waits on: review threads answered (2)");
  const asks = q.indexOf("The Thinker asks you:");
  expect(asks).toBeGreaterThan(-1);
  expect(q).toContain("The Thinker recommends agree: dismissed tokens are a product call");
  expect(q.indexOf("src/tokens.ts")).toBeGreaterThan(asks);
  expect(q.indexOf("src/human.ts")).toBeGreaterThan(asks);
  for (const t of AGREED) expect(q).not.toContain(t.path);

  // The loop resolved neither the human's thread nor the product call.
  expect(product.resolved).toBe(false);
  expect(human.resolved).toBe(false);
  expect(calls.filter((c) => c.thread === "T_human" || c.thread === "T_product")).toEqual([]);

  // The board's PR card lists the four threads the Thinker settled, each linked to the thread.
  expect(card()).toEqual({ settled: AGREED.map((t) => ({ url: url(t.id, 2), why: `sound: ${t.path}` })), rejected: [] });
});

// feedback notes 166/167: threads our own agents open, from the operator's login, tagged on the first comment.
const OWN = (id: string, kind: "finding" | "hold"): Thread => ({ id, path: `src/${kind}.ts`, resolved: false, comments: [
  { url: url(id, 0), author: OP, body: `The ${kind} on this PR\n\n<!-- ds:opened ${kind} -->`, createdAt: "2026-12-03T10:00:00Z" },
  { url: url(id, 1), author: OP, body: `Not yet\n\n<!-- ds:reply disputed -->`, createdAt: "2026-12-03T11:00:00Z" },
] });
// The squad's loop over `threads`; `signOff` adds another human gate (a pending sign-off) to the PR.
function running(threads: Thread[], signOff = false) {
  const { s } = squad();
  const see = () => observe(s, threads, signOff);
  see();
  const got: Action[] = [];
  const loop = new Loop(s, { observers: [], reconcilers: [lifecycle] }, { act(a) { got.push(a); } }, { projects: () => ["fx"] });
  loop.boot(T);
  return {
    s, got, see,
    async tick(at: number) { see(); await loop.tick(at); },
    batches: () => (s.db.query("SELECT body FROM messages WHERE kind = 'threads' ORDER BY rowid").all() as Row[]).map((r) => String(r.body)),
    open: () => (s.db.query("SELECT doc FROM questions WHERE project = 'fx' AND squad = 'lc' AND answered_at IS NULL ORDER BY seq").all() as Row[]).map((r) => JSON.parse(String(r.doc)) as Row),
    rule: (id: string, ruling: string, why: string, at: number) => rule(s, "/ws/ds-thinker-lc", { pr: 7, thread: id, ruling, why }, THINKER_ENV, at),
    async resolve(at: number) {
      const { gh } = stubGh(threads), resolver = threadResolve({ gh, leak: async () => ({ ok: true as const }) });
      const ctx = { store: s, now: at, project: "fx", act: { act() {} } } as never;
      for (const a of resolver.run!(ctx) as Action[]) expect(await resolver.exec(a, ctx)).toEqual({ done: true, result: "resolved" });
    },
  };
}

test("an answered finding thread of our own is routed, ruled agree and resolved", async () => {
  const t = OWN("T_find", "finding"), r = running([t]);
  await r.tick(T);
  expect(r.batches()).toHaveLength(1);
  expect(r.batches()[0]).toContain("ds thread rule 7 T_find agree|reject|operator");
  expect(r.open()).toEqual([]);
  expect(r.rule("T_find", "agree", "the finding is fixed", T + 10)).toMatchObject({ ok: true });
  await r.resolve(T + 20);
  expect(t.resolved).toBe(true);
});

test("a hold of our own raises no question, holds no merge-ready PR open, and lets the other gate be asked", async () => {
  const r = running([OWN("T_hold", "hold")], true);
  await r.tick(T);
  await r.tick(T + 40);
  await r.tick(T + 3 * 3600);
  expect(r.batches()).toHaveLength(1);
  expect(r.batches()[0]).toContain("HOLD T_hold");
  expect(r.batches()[0]).toContain("ds thread rule 7 T_hold agree|operator");
  expect(r.batches()[0]).not.toContain("thinker_rule_min");
  expect(r.open().map((q) => q.title)).toEqual(["PR #7 waits on: human sign-off"]);
  expect(r.s.db.query("SELECT verdict FROM observed_prs WHERE project = 'fx' AND ref = 'o/r#7'").get()).not.toEqual({ verdict: "ready" });
  expect(r.got.filter((a) => a.kind === "merge")).toEqual([]);
});

test("a hold still unruled 24 hours after its routing goes on the operator's question", async () => {
  const t = OWN("T_hold", "hold"), alone = running([t]);
  await alone.tick(T);
  await alone.tick(T + 86400 - 60);
  expect(alone.open()).toEqual([]);
  expect(prHealth({ number: 7, state: "OPEN", mergeable: "MERGEABLE", reviewThreads: { nodes: [{ isResolved: false, comments: { nodes: t.comments.slice(0, 1) }, lastComments: { nodes: t.comments } }] } }, [], OP.login)!.verdict).not.toBe("ready");
  await alone.tick(T + 86400 + 60);
  expect(alone.open().map((q) => q.title)).toEqual(["PR #7 waits on: review threads answered (1)"]);
  expect(String(alone.open()[0].question)).toContain("has not released it in 24 hours");
  // A new reply puts it back with the Thinker: the question that listed it stays open meanwhile.
  t.comments.push({ url: url("T_hold", 2), author: OP, body: "Review passed\n\n<!-- ds:reply fixed -->", createdAt: "2026-12-04T12:00:00Z" });
  await alone.tick(T + 86400 + 120);
  await alone.tick(T + 86400 + 180);
  expect(alone.open().map((q) => q.title)).toEqual(["PR #7 waits on: review threads answered (1)"]);
});

test("a timed-out hold is added to a question already open about another gate", async () => {
  const r = running([OWN("T_hold", "hold")], true);
  await r.tick(T);
  await r.tick(T + 40);
  expect(r.open().map((q) => q.title)).toEqual(["PR #7 waits on: human sign-off"]);
  await r.tick(T + 86400 + 60);
  await r.tick(T + 86400 + 120);
  await r.tick(T + 86400 + 180);
  expect(r.open().map((q) => q.title)).toEqual(["PR #7 waits on: human sign-off, review threads answered (1)"]);
});

test("a second tagged reply on a hold routes it to the Thinker again, and reject is refused", async () => {
  const t = OWN("T_hold", "hold"), r = running([t]);
  await r.tick(T);
  expect(r.rule("T_hold", "reject", "not reviewed", T + 10)).toMatchObject({ ok: false, why: expect.stringContaining("takes no reject") });
  t.comments.push({ url: url("T_hold", 2), author: OP, body: "Review passed on aaa\n\n<!-- ds:reply fixed -->", createdAt: "2026-12-03T12:00:00Z" });
  await r.tick(T + 40);
  await r.tick(T + 100);
  expect(r.batches()).toHaveLength(2);
  expect(r.rule("T_hold", "agree", "the review passed on aaa", T + 110)).toMatchObject({ ok: true });
  await r.resolve(T + 120);
  expect(t.resolved).toBe(true);
});

test("resolving one of two listed holds does not ask the operator again", async () => {
  const one = OWN("T_one", "hold"), two = OWN("T_two", "hold"), r = running([one, two]);
  await r.tick(T);
  await r.tick(T + 86400 + 60);
  const seqs = () => r.s.db.query("SELECT count(*) AS n FROM questions WHERE project = 'fx' AND squad = 'lc'").get();
  expect(r.open().map((q) => q.title)).toEqual(["PR #7 waits on: review threads answered (2)"]);
  one.resolved = true;
  await r.tick(T + 86400 + 120);
  await r.tick(T + 86400 + 180);
  expect(seqs()).toEqual({ n: 1 });
});

test("a held hold the question never listed does not keep it open", async () => {
  const person = thread("T_person", "src/person.ts", "disputed", OP), both = running([person, OWN("T_hold", "hold")]);
  await both.tick(T);
  await both.tick(T + 40);
  expect(both.open().map((q) => q.title)).toEqual(["PR #7 waits on: review threads answered (1)"]);
  person.resolved = true;
  await both.tick(T + 100);
  await both.tick(T + 160);
  expect(both.open()).toEqual([]);
});
