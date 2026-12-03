// fulfil/thread-resolve.ts — kind `thread-resolve` (review-thread-gate-routing U4, KTD4/KTD5): the loop resolves a
// review thread its squad's Thinker agreed to settle (`ds thread rule … agree`, squad/thread-rulings.ts), with one reply
// on the thread that names the ruling. One action per round whose ruling is `agree` and whose state is `ruled` (or
// `resolving`, after a crash), its episode the round and the time it was ruled (a ruling replaced while `ruled` is a
// new episode). The flow, on GitHub through `gh` as the host's login (the operator's, like every loop GitHub call):
//
//   1. the round turns `resolving` before the first call (write-ahead; `ds thread rule` refuses from then on);
//   2. a fresh read of the thread by node id (THREAD_READ: up to 100 comments, the PR head, whether the repo is private);
//   3. already resolved: the round is `resolved`, with no reply;
//   4. a person's comment anywhere (observers/github.ts `partiesOf`, the viewer-login rule of KTD1), or more than
//      100 comments: `void` with `error: human`, and the thread stays the operator's for good;
//   5. a comment of the viewer's carries this round's `<!-- ds-key:<key> -->`: the reply went out before a crash, so
//      straight to the resolve (step 8);
//   6. the answer, the newest comment (a bot's too) or the PR head differs from the round's binding: `void`;
//   7. the reply (replyText: redacted, `@names` in backticks, cut to 600 characters, then the `ds:ruling` and `ds-key`
//      tags), leak-checked first on a public repo (a refusal turns the round `failed`, `error: leak guard: …`);
//   8. resolveReviewThread, and the round is `resolved`.
//
// A rate-limit refusal waits for GitHub's reset and spends no try. Any other failure waits RETRY_S on this fulfiller's
// own clock, counted in the round's `tries`; the third turns the round `failed`, and its thread is the operator's gate
// again (still answered: the observer skips the viewer's `ds:ruling` reply). Events: thread_resolved, thread_void,
// thread_resolve_failed (each try, `final` on the last). `gh` and the leak check are injected (`threadResolve(opts)`),
// so tests never call GitHub.
import { createHash } from "node:crypto";
import type { Exec, Fulfiller, Result } from "../core/actuator.ts";
import { payloadOf } from "../core/kinds.ts";
import type { Action, TickCtx } from "../core/plugins.ts";
import { redact } from "../core/redact.ts";
import type { Row, Store } from "../core/store.ts";
import { errOf, spawn, type Out } from "../io/orca.ts";
import { isRateLimit, rateLimitedBody, resetWaitAt } from "../io/github-budget.ts";
import { answerOf, partiesOf } from "../observers/github.ts";
import { leakCheck as realLeak, type Leak } from "../feedback/leak.ts";

export const KIND = "thread-resolve";
export const TRIES = 3;
export const VISIBLE_MAX = 600;
const RETRY_S = 120;
const CALL_MS = 30_000;

export type Comment = { url: string | null; author: { login?: string; __typename?: string } | null; body: string };
// The thread as the fresh read saw it; null: no such thread (deleted, or not a review thread).
export type Fresh = { resolved: boolean; head: string | null; private: boolean | null; total: number; comments: Comment[]; viewer: string | null };
export type ThreadGh = {
  read(thread: string): Promise<Fresh | null | Out>;
  reply(thread: string, body: string): Promise<{ url: string | null } | Out>;
  resolve(thread: string): Promise<true | Out>;
  /** When to ask again after a rate-limit refusal. */
  resetAt(store: Store, now: number): Promise<number>;
};
export type LeakFn = (text: string) => Promise<Leak>;

const isOut = (v: unknown): v is Out => !!v && typeof v === "object" && "code" in v && "err" in v;

// --- the text --------------------------------------------------------------------------------------------------

// A word (a run of non-space) with an `@name` anywhere in it: the whole word goes in one code span, so no character
// before or after a name (a backslash, an underscore, another name) can leave it a live mention.
const MENTION = /\S*@[A-Za-z0-9]\S*/g;

/** The reply's visible text: `dev-studio: settled by the squad Thinker — <why>`, the why redacted and on one line. The why
 *  cannot open an HTML comment (every `<` is `&lt;`: only the loop writes tags), spell an `@` as an entity (every `&`
 *  is `&amp;`), nor open a code span (every backtick is a plain
 *  quote, so each backtick left is the loop's), and each word holding an `@name` is in backticks (it notifies no one and
 *  wakes no bot); cut to VISIBLE_MAX characters without leaving a code span open. */
export function replyText(why: string): string {
  const one = redact(why).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/`/g, "'").replace(/\s+/g, " ").trim();
  let t = `dev-studio: settled by the squad Thinker — ${one.replace(MENTION, "`$&`")}`;
  if (t.length > VISIBLE_MAX) {
    t = t.slice(0, VISIBLE_MAX - 1);
    if ((t.match(/`/g)?.length ?? 0) % 2) t = t.slice(0, t.lastIndexOf("`"));
    t = `${t.trimEnd()}…`;
  }
  return t;
}

/** The hidden key of a round: the same round always has the same key, another round never. */
export const roundKey = (r: Row): string =>
  createHash("sha256").update(`${r.project}|${r.repo}|${r.pr}|${r.thread}|${r.round}|${r.id}`).digest("hex").slice(0, 16);

export const replyBody = (r: Row): string => `${replyText(String(r.why ?? ""))}\n\n<!-- ds:ruling agree -->\n<!-- ds-key:${roundKey(r)} -->\n`;

// --- gh ----------------------------------------------------------------------------------------------------------

export const THREAD_READ = "query($id: ID!) { viewer { login } node(id: $id) { ... on PullRequestReviewThread { isResolved "
  + "pullRequest { headRefOid repository { isPrivate } } comments(first: 100) { totalCount nodes { url author { login __typename } body } } } } }";
const REPLY = "mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { url } } }";
const RESOLVE = "mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }";

const ghArgv = () => (process.env.DS_GH || "gh").split(/\s+/).filter(Boolean);

// `gh api graphql`; a 200 whose errors say RATE_LIMITED comes back as a refusal isRateLimit knows.
async function graphql(query: string, vars: Record<string, string>): Promise<{ data: any } | Out> {
  const r = await spawn([...ghArgv(), "api", "graphql", "-f", `query=${query}`, ...Object.entries(vars).flatMap(([k, v]) => ["-f", `${k}=${v}`])], {}, CALL_MS);
  let body: any = null;
  try { body = JSON.parse(r.out); } catch { /* below */ }
  if (body && rateLimitedBody(body)) return { code: r.code || 1, out: r.out, err: `GitHub rate limit: ${r.err.trim()}`.trim() };
  if (r.code !== 0) return r;
  if (!body || typeof body.data !== "object" || body.data === null) return { code: 1, out: r.out, err: `gh api graphql: no data in the answer${body?.errors ? `: ${JSON.stringify(body.errors).slice(0, 200)}` : ""}` };
  return { data: body.data };
}

export const gh: ThreadGh = {
  async read(thread) {
    const r = await graphql(THREAD_READ, { id: thread });
    if (isOut(r)) return /could not resolve to a node/i.test(`${r.err}\n${r.out}`) ? null : r;
    const n = r.data.node;
    if (!n || typeof n.isResolved !== "boolean") return null;
    const nodes = Array.isArray(n.comments?.nodes) ? n.comments.nodes : [];
    return {
      resolved: n.isResolved, head: n.pullRequest?.headRefOid ?? null, private: typeof n.pullRequest?.repository?.isPrivate === "boolean" ? n.pullRequest.repository.isPrivate : null,
      total: Number.isInteger(n.comments?.totalCount) ? n.comments.totalCount : nodes.length,
      comments: nodes.map((c: any) => ({ url: c?.url ?? null, author: c?.author ?? null, body: typeof c?.body === "string" ? c.body : "" })),
      viewer: typeof r.data.viewer?.login === "string" ? r.data.viewer.login : null,
    };
  },
  async reply(thread, body) {
    const r = await graphql(REPLY, { id: thread, body });
    return isOut(r) ? r : { url: r.data.addPullRequestReviewThreadReply?.comment?.url ?? null };
  },
  async resolve(thread) {
    const r = await graphql(RESOLVE, { id: thread });
    if (isOut(r)) return r;
    return r.data.resolveReviewThread?.thread?.isResolved === true ? true : { code: 1, out: JSON.stringify(r.data), err: "resolveReviewThread: the thread is not resolved in the answer" };
  },
  resetAt: (store, now) => resetWaitAt(store, now, RETRY_S),
};

// --- the fulfiller -----------------------------------------------------------------------------------------------

const LIVE = ["ruled", "resolving"];
const roundOf = (s: Store, id: unknown): Row | null => (Number.isInteger(id) ? s.get("thread_rulings", { id: Number(id) }) : null);
const live = (r: Row | null): boolean => !!r && r.ruling === "agree" && LIVE.includes(String(r.state));

/** The agreed rounds the loop still has to settle, oldest first. */
export function agreed(s: Store, project: string): Row[] {
  return s.db.query(`SELECT * FROM thread_rulings WHERE project = ? AND ruling = 'agree' AND state IN ('ruled', 'resolving') ORDER BY id`).all(project) as Row[];
}

export function threadResolve(opts: { gh?: ThreadGh; leak?: LeakFn } = {}): Fulfiller {
  const g = opts.gh ?? gh, leak = opts.leak ?? realLeak;

  // The round's row change with its event, which names the round.
  function record(x: Exec, a: Action, r: Row, kind: "thread_resolved" | "thread_void" | "thread_resolve_failed", set: Row, payload: Row): void {
    x.store.fact(kind, [{ table: "thread_rulings", key: { id: r.id }, set }], {
      project: a.project, squad: String(r.squad ?? "") || null, unit: r.unit == null ? null : String(r.unit),
      payload: { id: Number(r.id), repo: String(r.repo), pr: Number(r.pr), thread: String(r.thread), round: Number(r.round), ...payload },
    });
  }
  // A terminal state: `set` is written with done_at.
  const end = (x: Exec, a: Action, r: Row, kind: Parameters<typeof record>[3], set: Row, payload: Row): void =>
    record(x, a, r, kind, { ...set, done_at: x.now }, payload);
  const voided = (x: Exec, a: Action, r: Row, error: string): Result => {
    end(x, a, r, "thread_void", { state: "void", error }, { error });
    return { done: true, result: `void: ${error}` };
  };
  const failed = (x: Exec, a: Action, r: Row, error: string, tries: number): Result => {
    end(x, a, r, "thread_resolve_failed", { state: "failed", error, tries }, { error, tries, final: true });
    return { done: true, result: `failed: ${error}` };
  };
  // A call that did not work: GitHub's rate limit waits for the reset, uncounted; anything else is a try.
  async function refused(x: Exec, a: Action, r: Row, o: Out, what: string): Promise<Result> {
    const why = errOf(o, what);
    if (isRateLimit(`${o.err}\n${o.out}`)) return { wait: `rate limited, waiting for GitHub's reset: ${why}`, at: await g.resetAt(x.store, x.now) };
    const tries = Number(r.tries ?? 0) + 1;
    if (tries >= TRIES) return failed(x, a, r, why, tries);
    record(x, a, r, "thread_resolve_failed", { tries, error: why }, { error: why, tries, final: false });
    return { wait: `try ${tries} of ${TRIES} failed: ${why}`, at: x.now + RETRY_S };
  }

  return {
    name: "thread-resolve",
    kinds: [KIND],

    run(ctx: TickCtx) {
      if (!ctx.project) return [];
      return agreed(ctx.store, ctx.project).map((r) => ({
        project: ctx.project, squad: String(r.squad ?? "") || null, kind: KIND,
        subject: `thread:${r.repo}#${r.pr}:${r.thread}`, episode: `round:${r.id}:${r.ruled_at ?? ""}`, payload: { id: Number(r.id) },
      }));
    },

    // The round was voided, replaced by a reject or an operator ruling while still `ruled`, or settled already.
    stale(a: Action, x: Exec) {
      const r = roundOf(x.store, payloadOf<"thread-resolve">(a).id);
      return live(r) ? false : r ? `round ${r.id} is ${r.state}${r.ruling && r.ruling !== "agree" ? ` (${r.ruling})` : ""}` : "no such round";
    },

    async exec(a: Action, x: Exec): Promise<Result> {
      const s = x.store, id = payloadOf<"thread-resolve">(a).id;
      const gone = (r: Row | null): Result => ({ done: true, result: r ? `round ${r.id} is ${r.state}` : `no round ${id}` });
      let r = roundOf(s, id);
      if (!r || !live(r)) return gone(r);
      // Write-ahead: from here on `ds thread rule` refuses the round, and a crash replays into `resolving`.
      if (r.state === "ruled") s.setIf("thread_rulings", Number(r.id), "state", "resolving", "ruled");
      r = roundOf(s, id);
      if (!r || !live(r)) return gone(r);

      const t = await g.read(String(r.thread));
      if (isOut(t)) return refused(x, a, r, t, "gh api graphql (read the thread)");
      if (t === null) return voided(x, a, r, "thread gone");
      if (t.resolved) {
        end(x, a, r, "thread_resolved", { state: "resolved", error: null }, { already: true });
        return { done: true, result: "already resolved" };
      }
      const view = { comments: { nodes: t.comments.slice(0, 1) }, lastComments: { nodes: t.comments } };
      const parties = partiesOf(view, t.viewer);
      // A person in the thread always wins, even after the loop's own reply went out.
      if (t.total > t.comments.length || parties.human) return voided(x, a, r, "human");
      const key = roundKey(r);
      const mine = t.comments.find((c) => t.viewer !== null && c.author?.login === t.viewer && c.body.includes(`<!-- ds-key:${key} -->`));
      let reply = mine?.url ?? null;
      if (!mine) {
        if ((answerOf(view, t.viewer)?.url ?? null) !== (r.answer_url ?? null)) return voided(x, a, r, "new answer");
        if (parties.last !== (r.last_url ?? null)) return voided(x, a, r, "newer comment");
        if (!t.head || t.head !== (r.head ?? null)) return voided(x, a, r, "new head");
        const body = replyBody(r);
        if (t.private !== true) {
          const l = await leak(body);
          if (!l.ok) return failed(x, a, r, `leak guard: ${l.why}`, Number(r.tries ?? 0));
        }
        const p = await g.reply(String(r.thread), body);
        if (isOut(p)) return refused(x, a, r, p, "gh api graphql (reply on the thread)");
        reply = p.url;
      }
      const done = await g.resolve(String(r.thread));
      if (isOut(done)) return refused(x, a, r, done, "gh api graphql (resolve the thread)");
      end(x, a, r, "thread_resolved", { state: "resolved", reply_url: reply, error: null }, { ...(reply ? { reply } : {}), ...(mine ? { resumed: true } : {}) });
      return { done: true, result: mine ? "resolved (reply found by its key)" : "resolved" };
    },
  };
}

export default threadResolve();
