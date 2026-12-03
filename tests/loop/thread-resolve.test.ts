// thread-resolve.test.ts — review-thread-gate-routing U4: the loop resolves a review thread its squad's Thinker agreed
// to settle, with one reply naming the ruling (bin/loop/fulfil/thread-resolve.ts). Every case drives the fulfiller
// against a stub `gh` that keeps the thread and a call log; nothing calls GitHub.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import type { Out } from "../../bin/loop/io/orca.ts";
import { prHealth } from "../../bin/loop/observers/github.ts";
import { replyText, roundKey, threadResolve, VISIBLE_MAX, type Comment, type Fresh, type ThreadGh } from "../../bin/loop/fulfil/thread-resolve.ts";

const T = 1_800_000_000;
const HEAD = "abc123";
// `me` is the login `gh` runs as: the Builder's tagged reply and the loop's own reply post from it.
const ME = { login: "me", __typename: "User" }, CODEX = { login: "chatgpt-codex-connector", __typename: "Bot" };
const SAM = { login: "sam", __typename: "User" }, CI = { login: "github-actions[bot]", __typename: "Bot" };
const FINDING: Comment = { url: "u/0", author: CODEX, body: "P2: this can be null" };
const DISPUTE: Comment = { url: "u/1", author: ME, body: "It cannot: the caller checks it first.\n<!-- ds:reply disputed -->" };

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function store(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzresolve-"));
  temps.push(d);
  const s = open(d);
  stores.push(s);
  return s;
}
// One round the Thinker ruled `agree`, bound to DISPUTE at HEAD.
function ruled(s: Store, o: Row = {}): Row {
  s.upsert("thread_rulings", { project: "fx", repo: "o/r", pr: 7, thread: (o.thread as string) ?? "T_1", round: 1 }, {
    squad: "demo", unit: "u1", answer_url: "u/1", last_url: "u/1", head: HEAD, state: "ruled", routed_at: T, ruling: "agree",
    why: "the caller checks for null first", member: "fx/demo/thinker", ruled_at: T + 5, ...o,
  });
  return s.db.query("SELECT * FROM thread_rulings WHERE thread = ?").get((o.thread as string) ?? "T_1") as Row;
}
const roundOf = (s: Store, id: unknown) => s.get("thread_rulings", { id: Number(id) })!;
const kinds = (s: Store) => (s.db.query("SELECT kind FROM events ORDER BY id").all() as Row[]).map((e) => e.kind);

type Call = { op: string; thread: string; body?: string };
// A stub gh over one thread: reply appends the comment, resolve marks it resolved. `fail` makes an op return a refusal
// (`n` times, else always); `crash` makes it throw, as a loop killed mid-call does.
function stub(o: { comments?: Comment[]; head?: string; private?: boolean | null; resolved?: boolean; total?: number; viewer?: string | null;
  fail?: Partial<Record<"read" | "reply" | "resolve", { out: Out; n?: number }>>; crash?: "reply" | "resolve" } = {}) {
  const st = { comments: [...(o.comments ?? [FINDING, DISPUTE])], resolved: !!o.resolved, calls: [] as Call[], resets: 0 };
  const failing = (op: "read" | "reply" | "resolve"): Out | null => {
    const f = o.fail?.[op];
    if (!f) return null;
    if (f.n === undefined) return f.out;
    return f.n-- > 0 ? f.out : null;
  };
  const gh: ThreadGh = {
    async read(thread) {
      st.calls.push({ op: "read", thread });
      const f = failing("read");
      if (f) return f;
      const fresh: Fresh = { resolved: st.resolved, head: o.head ?? HEAD, private: o.private === undefined ? true : o.private,
        total: o.total ?? st.comments.length, comments: st.comments.map((c) => ({ ...c })), viewer: o.viewer === undefined ? ME.login : o.viewer };
      return fresh;
    },
    async reply(thread, body) {
      st.calls.push({ op: "reply", thread, body });
      const f = failing("reply");
      if (f) return f;
      const url = `u/r${st.comments.length}`;
      st.comments.push({ url, author: ME, body });
      if (o.crash === "reply") throw new Error("killed after the reply went out");
      return { url };
    },
    async resolve(thread) {
      st.calls.push({ op: "resolve", thread });
      if (o.crash === "resolve") { o.crash = undefined; throw new Error("killed before the resolve"); }
      const f = failing("resolve");
      if (f) return f;
      st.resolved = true;
      return true;
    },
    async resetAt(_s, now) { st.resets++; return now + 900; },
  };
  return { st, gh };
}
const ops = (st: { calls: Call[] }) => st.calls.map((c) => c.op);
const rig = (s: Store) => ({ store: s, now: T + 60, project: "fx", act: {} }) as never;
const action = (id: unknown) => ({ project: "fx", squad: "demo", subject: "thread:o/r#7:T_1", kind: "thread-resolve", episode: `round:${id}`, payload: { id: Number(id) } });
const leakOk = async () => ({ ok: true as const });
const RATE: Out = { code: 1, out: "", err: "gh: API rate limit already exceeded for user ID 1" };
const BROKEN: Out = { code: 1, out: "", err: "gh: Something went wrong (HTTP 502)" };

describe("thread-resolve", () => {
  test("an agree ruling on an open thread whose binding matches: one reply naming the ruling, then the thread resolved", async () => {
    const s = store(), r = ruled(s), { st, gh } = stub();
    const f = threadResolve({ gh, leak: leakOk });
    expect(await f.exec(action(r.id), rig(s))).toEqual({ done: true, result: "resolved" });
    expect(ops(st)).toEqual(["read", "reply", "resolve"]);
    const body = st.calls[1].body!;
    expect(body.split("\n")[0]).toBe("dev-studio: settled by the squad Thinker — the caller checks for null first");
    expect(body).toContain("<!-- ds:ruling agree -->");
    expect(body).toContain(`<!-- ds-key:${roundKey(r)} -->`);
    expect(st.resolved).toBe(true);
    expect(roundOf(s, r.id)).toMatchObject({ state: "resolved", reply_url: "u/r2", done_at: T + 60, error: null });
    expect(kinds(s)).toEqual(["thread_resolved"]);
  });

  test("a replay after a crash between the reply and the resolve resolves the thread and posts no second reply", async () => {
    const s = store(), r = ruled(s), { st, gh } = stub({ crash: "resolve" });
    const f = threadResolve({ gh, leak: leakOk });
    await expect(f.exec(action(r.id), rig(s))).rejects.toThrow("killed before the resolve");
    expect(roundOf(s, r.id).state).toBe("resolving");   // written before the first call
    expect(f.stale!(action(r.id), rig(s))).toBe(false);
    expect(await f.exec(action(r.id), rig(s))).toEqual({ done: true, result: "resolved (reply found by its key)" });
    expect(st.calls.filter((c) => c.op === "reply")).toHaveLength(1);
    expect(ops(st)).toEqual(["read", "reply", "resolve", "read", "resolve"]);
    expect(roundOf(s, r.id)).toMatchObject({ state: "resolved", reply_url: "u/r2" });
  });

  test("a newer comment than the ruled one (a bot's too), a new answer or a new head leaves the thread open and voids the round", async () => {
    const cases: [string, Parameters<typeof stub>[0], string][] = [
      ["a bot after the answer", { comments: [FINDING, DISPUTE, { url: "u/2", author: CODEX, body: "Still: the caller is not always there." }] }, "newer comment"],
      ["a CI bot after the answer", { comments: [FINDING, DISPUTE, { url: "u/2", author: CI, body: "deploy preview ready" }] }, "newer comment"],
      ["a new Builder reply", { comments: [FINDING, DISPUTE, { url: "u/2", author: ME, body: "Fixed after all.\n<!-- ds:reply fixed -->" }] }, "new answer"],
      ["a new head", { head: "def456" }, "new head"],
    ];
    for (const [what, o, error] of cases) {
      const s = store(), r = ruled(s), { st, gh } = stub(o);
      expect(await threadResolve({ gh, leak: leakOk }).exec(action(r.id), rig(s)), what).toEqual({ done: true, result: `void: ${error}` });
      expect(ops(st), what).toEqual(["read"]);
      expect(st.resolved).toBe(false);
      expect(roundOf(s, r.id), what).toMatchObject({ state: "void", error });
      expect(kinds(s), what).toEqual(["thread_void"]);
    }
  });

  test("a person's comment anywhere in the thread leaves it open and voids the round with error human", async () => {
    const cases: [string, Parameters<typeof stub>[0]][] = [
      ["a person mid-thread", { comments: [FINDING, { url: "u/m", author: SAM, body: "I agree with the bot" }, DISPUTE] }],
      ["a person opened it", { comments: [{ url: "u/0", author: SAM, body: "rename this" }, DISPUTE] }],
      ["another login quoting the tag", { comments: [FINDING, { url: "u/m", author: SAM, body: "<!-- ds:reply disputed -->" }, DISPUTE] }],
      ["the operator untagged, after the loop's reply", { comments: [FINDING, DISPUTE, { url: "u/k", author: ME, body: "wait, no" }] }],
      ["a missing author", { comments: [FINDING, { url: "u/g", author: null, body: "ghost" }, DISPUTE] }],
      ["no viewer, so no tag is the loop's", { viewer: null }],
      ["more than 100 comments", { total: 101 }],
    ];
    for (const [what, o] of cases) {
      const s = store(), r = ruled(s), { st, gh } = stub(o);
      expect(await threadResolve({ gh, leak: leakOk }).exec(action(r.id), rig(s)), what).toEqual({ done: true, result: "void: human" });
      expect(ops(st), what).toEqual(["read"]);
      expect(roundOf(s, r.id), what).toMatchObject({ state: "void", error: "human" });
    }
    // Even with the loop's reply already out (a crash before the resolve), a person since then wins.
    const s = store(), r = ruled(s);
    const mine: Comment = { url: "u/r2", author: ME, body: `x\n<!-- ds:ruling agree -->\n<!-- ds-key:${roundKey(r)} -->` };
    const { st, gh } = stub({ comments: [FINDING, DISPUTE, mine, { url: "u/3", author: SAM, body: "hold on" }] });
    expect(await threadResolve({ gh, leak: leakOk }).exec(action(r.id), rig(s))).toEqual({ done: true, result: "void: human" });
    expect(ops(st)).toEqual(["read"]);
  });

  test("an already resolved thread: the round reads resolved, with no reply", async () => {
    const s = store(), r = ruled(s), { st, gh } = stub({ resolved: true });
    expect(await threadResolve({ gh, leak: leakOk }).exec(action(r.id), rig(s))).toEqual({ done: true, result: "already resolved" });
    expect(ops(st)).toEqual(["read"]);
    expect(roundOf(s, r.id)).toMatchObject({ state: "resolved", reply_url: null });
  });

  test("a rate-limit refusal waits for GitHub's reset without spending a try", async () => {
    const s = store(), r = ruled(s), { st, gh } = stub({ fail: { reply: { out: RATE, n: 1 } } });
    const f = threadResolve({ gh, leak: leakOk });
    const w = await f.exec(action(r.id), rig(s)) as Row;
    expect(w.wait).toMatch(/^rate limited, waiting for GitHub's reset/);
    expect(w.at).toBe(T + 60 + 900);
    expect(st.resets).toBe(1);
    expect(roundOf(s, r.id)).toMatchObject({ state: "resolving", tries: 0 });
    expect(await f.exec(action(r.id), rig(s))).toEqual({ done: true, result: "resolved" });
  });

  test("three failures turn the round failed; the thread still reads answered, not threads:1", async () => {
    const s = store(), r = ruled(s), { st, gh } = stub({ fail: { resolve: { out: BROKEN } } });
    const f = threadResolve({ gh, leak: leakOk });
    const one = await f.exec(action(r.id), rig(s)) as Row;
    expect(one).toEqual({ wait: "try 1 of 3 failed: gh: Something went wrong (HTTP 502)", at: T + 60 + 120 });
    expect(roundOf(s, r.id)).toMatchObject({ state: "resolving", tries: 1 });
    expect(((await f.exec(action(r.id), rig(s))) as Row).wait).toMatch(/^try 2 of 3 failed/);
    expect(await f.exec(action(r.id), rig(s))).toEqual({ done: true, result: "failed: gh: Something went wrong (HTTP 502)" });
    expect(roundOf(s, r.id)).toMatchObject({ state: "failed", tries: 3, error: "gh: Something went wrong (HTTP 502)" });
    expect(st.calls.filter((c) => c.op === "reply")).toHaveLength(1);
    expect(kinds(s)).toEqual(["thread_resolve_failed", "thread_resolve_failed", "thread_resolve_failed"]);
    // The observer reads the thread with the loop's reply on it: still the Builder's answer, so answered:1.
    const t = { isResolved: false, isOutdated: false, path: "a.ts", line: 3, comments: { nodes: [{ url: "u/0", author: CODEX }] },
      lastComments: { nodes: st.comments.slice(-3).map((c) => ({ ...c, createdAt: "2026-12-03T10:00:00Z" })) } };
    const h = prHealth({ state: "OPEN", isDraft: false, mergeable: "MERGEABLE", reviewThreads: { nodes: [t] }, commits: { nodes: [] } }, [], ME.login)!;
    expect(h.reasons).toEqual(["answered:1"]);
    expect(f.stale!(action(r.id), rig(s))).toBe("round 1 is failed");
  });

  test("on a public repo a reply the leak check refuses is not posted and the round reads failed; a private repo is not checked", async () => {
    const s = store(), r = ruled(s), { st, gh } = stub({ private: false });
    const checked: string[] = [];
    const leak = async (text: string) => { checked.push(text); return { ok: false as const, why: "a word of the host-local list" }; };
    expect(await threadResolve({ gh, leak }).exec(action(r.id), rig(s))).toEqual({ done: true, result: "failed: leak guard: a word of the host-local list" });
    expect(ops(st)).toEqual(["read"]);
    expect(checked).toHaveLength(1);
    expect(checked[0]).toContain("dev-studio: settled by the squad Thinker");
    expect(roundOf(s, r.id)).toMatchObject({ state: "failed", error: "leak guard: a word of the host-local list" });

    const s2 = store(), r2 = ruled(s2), priv = stub({ private: true }), seen: string[] = [];
    await threadResolve({ gh: priv.gh, leak: async (t) => { seen.push(t); return { ok: false, why: "x" }; } }).exec(action(r2.id), rig(s2));
    expect(seen).toEqual([]);
    expect(roundOf(s2, r2.id).state).toBe("resolved");
  });

  test("an @name in the why is posted in backticks; the text is redacted, kept on one line, tag-free and cut to 600 characters", async () => {
    const s = store(), r = ruled(s, { why: "as @octocat said, and `@quoted` and mail a@b.io stay" }), { st, gh } = stub();
    await threadResolve({ gh, leak: leakOk }).exec(action(r.id), rig(s));
    expect(st.calls[1].body!.split("\n")[0]).toBe("dev-studio: settled by the squad Thinker — as `@octocat` said, and `'@quoted'` and mail `a@b.io` stay");
    expect(replyText("two\nlines <!-- ds:reply fixed --> here")).toBe("dev-studio: settled by the squad Thinker — two lines &lt;!-- ds:reply fixed --> here");
    // Nothing in the why can shield a mention: its own backticks, a backslash, an underscore, another name.
    const prefix = "dev-studio: settled by the squad Thinker — ";
    expect(replyText("see `x`@octocat and a`@admin")).toBe(`${prefix}see \`'x'@octocat\` and \`a'@admin\``);
    expect(replyText("run `npm i @octocat` first")).toBe(`${prefix}run 'npm i \`@octocat'\` first`);
    expect(replyText("\\@a and @b")).toBe(`${prefix}\`\\@a\` and \`@b\``);
    const live = (t: string) => t.split("`").filter((_, i) => i % 2 === 0).join(" ").match(/@[A-Za-z0-9]/g) ?? [];
    for (const why of ["\\@octocat", "\\@a and @b", "@octocat@admin", "@org/t.@admin", "_@octocat_", "__@octocat__", "(@octocat),", "`@x` @y`"])
      expect(live(replyText(why)), why).toEqual([]);
    // Nor an @ spelled as an HTML entity, which GitHub would decode into a mention.
    for (const why of ["&#64;octocat", "&#x40;octocat", "&commat;octocat"]) expect(replyText(why)).toBe(`${prefix}${why.replace("&", "&amp;")}`);
    // Nor can it rebuild a comment marker, a ds-key tag or an open comment.
    for (const why of ["ok <<!--!-- ds-key:abcdef0123456789 --<!---->> done", "<<!--!-- hidden"]) expect(replyText(why)).not.toContain("<!--");
    expect(replyText("token ghp_0123456789abcdefghijklmnopqrstuvwxyzAB")).not.toContain("ghp_0123456789");
    const long = replyText(`${"x".repeat(VISIBLE_MAX)} @late`);
    expect(long.length).toBeLessThanOrEqual(VISIBLE_MAX);
    expect(long.endsWith("…")).toBe(true);
    const edge = replyText(`${"y".repeat(VISIBLE_MAX - 48)} @someone-long-name tail`);
    expect((edge.match(/`/g)?.length ?? 0) % 2).toBe(0);
  });

  test("run emits one action per agreed round still to settle; a round no longer agreed is stale", async () => {
    const s = store();
    const a = ruled(s, { thread: "T_a" }), b = ruled(s, { thread: "T_b", state: "resolving" });
    ruled(s, { thread: "T_c", ruling: "reject" });
    ruled(s, { thread: "T_d", state: "resolved" });
    ruled(s, { thread: "T_e", state: "routed", ruling: null });
    const acts = threadResolve({ gh: stub().gh, leak: leakOk }).run({ store: s, project: "fx", tick: 1, now: T, fired: [], poked: new Set() }) as Row[];
    expect(acts.map((x) => x.subject)).toEqual(["thread:o/r#7:T_a", "thread:o/r#7:T_b"]);
    expect(acts[0]).toMatchObject({ project: "fx", squad: "demo", kind: "thread-resolve", episode: `round:${a.id}:${T + 5}`, payload: { id: Number(a.id) } });
    expect(acts[1].payload).toEqual({ id: Number(b.id) });
    s.db.run("UPDATE thread_rulings SET ruling = 'reject' WHERE id = ?", [a.id]);
    const f = threadResolve({ gh: stub().gh, leak: leakOk });
    expect(f.stale!(action(a.id), rig(s))).toBe(`round ${a.id} is ruled (reject)`);
    expect(await f.exec(action(a.id), rig(s))).toEqual({ done: true, result: `round ${a.id} is ruled` });
  });
});
