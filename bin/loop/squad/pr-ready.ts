// pr-ready.ts — is a PR ready for a human to look at (U70)? Shared by the lifecycle reconciler and by
// `ask-operator.sh --pr` (CLI below, Bun). A PR is ready for a review ask when nothing but a human
// gate stands in the way: a required review, `signoff`, a proof hold that waits for a review. A
// conflict, a draft, a red or missing (non-human) check, an open review thread or requested changes
// is the Builder's to fix first. A check that is still running is not red or missing.
//
// Human gates (the loop asks the PR questions): a required context, or a failing or pending check,
// whose name matches HUMAN_GATE or a per-project list in config (file `github`, key `human_checks`,
// a comma-separated list of check names). Nothing here learns what a gate means, only that a human
// clears it. A PR is ready for the loop to ask about only when every other (non-gate) check has
// finished, no review thread is open, no changes are requested, it is not a draft or conflicting,
// and at least one human gate is left.
//
// review-comment-escalation-gap U2: an open review thread the Builder answered (the observer's
// `answered:<m>`, a tagged reply as its newest comment) waits for whoever may close it, never for the
// Builder: it is a human gate, `review threads answered (<m>)`. Only an unanswered thread (`threads:<n>`)
// is the Builder's.
//
//   bun pr-ready.ts <state-file> <pr>   exit 0 ready (prints "ready"), 1 not ready (prints the reasons),
//                                       4 no observed row (prints "fetch <owner/name>"), 2 bad arguments
//   bun pr-ready.ts --judge "<reasons csv>" [--closed]   the same verdict over a reasons list
import { basename, dirname } from "node:path";
import { limit, limitInt } from "../settings/limits.ts";
import { openReadOnly, type Row, type Store } from "../core/store.ts";
import { replacedAsPending } from "./replaced-runs.ts";

// The project's expected checks, as the GitHub observer reads them: unset (or `-`) is none.
export function expectedChecks(store: Store, project: string): string[] {
  return (limit(store, project, "expected_checks") ?? "").split(",").map((x) => x.trim()).filter((x) => x && x !== "-");
}

export const HUMAN_GATE = /(^|[^a-z])(review|signoff|sign-off|approval|proof)([^a-z]|$)/i;
const OK = new Set(["checks-running", "mergeable-unknown", "behind"]);

export const isHumanGate = (name: string, extra: string[] = []): boolean => {
  if (HUMAN_GATE.test(name)) return true;
  const lower = name.toLowerCase(), tokens = lower.split(/[^a-z]+/).filter(Boolean);
  return extra.some((x) => { const xl = x.trim().toLowerCase(); return xl && (xl === lower || tokens.includes(xl)); });
};

// The project's extra human-gate check names (config file `github`, key `human_checks`).
export function humanCheckNames(store: Store, project: string): string[] {
  for (const p of [project, ""]) {
    const v = store.get("config", { project: p, file: "github", key: "human_checks" })?.value;
    if (typeof v === "string" && v.trim()) return v.split(",").map((x) => x.trim()).filter(Boolean);
  }
  return [];
}

// The answered review threads a reasons list counts (`answered:<m>`), and the human gate they make.
export const answeredOf = (reasons: string[]): number => {
  const x = reasons.find((r) => r.startsWith("answered:"));
  return x ? Number(x.slice(9)) || 0 : 0;
};
export const answeredGate = (m: number): string => `review threads answered (${m})`;

// feedback-fixes-plan U1: the gate of a unit whose PR waits on a person's approval (squad/approval.ts).
export const APPROVAL_GATE = "a person's approval";

// The Done options of the loop's PR question; a bare "done" counts too.
export const DONE_GATES = "Done — I cleared the gates";
export const DONE_THREADS = "Done — I resolved the threads / cleared the gates";
export const isDoneAnswer = (ans: string): boolean => {
  const a = ans.trim();
  return /^done\W*$/i.test(a) || a === DONE_GATES || a === DONE_THREADS;
};

// The reasons a PR is not ready for a human; empty = ready. `strict` (the ask-time check) also counts a
// `required:<check>` that is not a human gate; the loop's close path is not strict, because a check that
// has not reported yet right after a push also reads required:<check> (it is waiting, not wrong).
// Answered threads (`answered:<m>`) are a human gate, let through as a human-gate required:<check> is. A run on the
// branch still going (`run:<name>`, or `runs-unread`, feedback-fixes-plan U2) is let through as checks-running is.
export function notReady(reasons: string[], closed = false, strict = true, extra: string[] = []): string[] {
  const out = reasons.filter((r) => r && !OK.has(r) && !r.startsWith("answered:") && !r.startsWith("run:") && r !== "runs-unread" && !(r.startsWith("required:") && (!strict || isHumanGate(r.slice(9), extra))));
  return closed ? ["closed", ...out] : out;
}

// An observed_prs row's verdict for this: null when it is merged (nothing left to ask).
export function rowNotReady(r: Row, strict = true, extra: string[] = []): string[] | null {
  if (r.state === "MERGED") return null;
  const reasons = r.reasons ? String(JSON.parse(String(r.reasons))).split(",") : [];
  return notReady(reasons, r.state === "CLOSED", strict, extra);
}

type Check = { name: string; failed: boolean; pending: boolean; required: boolean; kind: "run" | "status" };
// The checks on a full PR node (its observed doc), judged as the GitHub observer judges them.
export function checksOf(r: Row, expected: string[] = []): Check[] {
  let doc: Row = {};
  try { doc = JSON.parse(String(r.doc ?? "{}")) as Row; } catch { return []; }
  const commits = doc.commits as Row | undefined;
  const nodes = (commits?.nodes ?? []) as Row[];
  const commit = nodes[0]?.commit as Row | undefined;
  const rollup = commit?.statusCheckRollup as Row | undefined;
  const contexts = rollup?.contexts as Row | undefined;
  let ctx: unknown[] = (contexts?.nodes ?? []) as unknown[];
  // A head keeps every run of a check (a retarget may cancel the older): only the newest
  // non-skipped run of an expected check is judged, as the observer judges them.
  const runs = ctx.filter((c) => { const x = c as Row; return x.__typename === "CheckRun" && x.databaseId != null && expected.includes(String(x.name ?? "")) && !["SKIPPED", "NEUTRAL"].includes(String(x.conclusion ?? "")); });
  // A check a newer unfinished run of its workflow replaces is pending, as the observer reads it.
  ctx = replacedAsPending(ctx.filter((c) => !runs.some((r) => (r as Row).name === (c as Row)?.name && Number((r as Row).databaseId) > Number((c as Row)?.databaseId ?? 0))), ctx);
  // Judged as the observer judges them: the required checks plus the expected ones, when any
  // check is required; otherwise all of them.
  const anyRequired = ctx.some((c) => (c as Row).isRequired === true);
  const judged = anyRequired ? ctx.filter((c) => (c as Row).isRequired === true || expected.includes(String((c as Row).name ?? (c as Row).context ?? ""))) : ctx;
  return (Array.isArray(judged) ? judged : []).map((c) => {
    const x = c as Row, name = String(x.name ?? x.context ?? "");
    const failed = x.__typename === "CheckRun"
      ? x.status === "COMPLETED" && ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(String(x.conclusion ?? ""))
      : ["FAILURE", "ERROR"].includes(String(x.state ?? ""));
    const pending = x.__typename === "CheckRun" ? String(x.status ?? "") !== "COMPLETED" : ["EXPECTED", "PENDING"].includes(String(x.state ?? ""));
    return { name, failed, pending, required: x.isRequired === true, kind: x.__typename === "CheckRun" ? "run" as const : "status" as const };
  }).filter((c) => c.name);
}

const reasonsOf = (r: Row): string[] => (r.reasons ? String(JSON.parse(String(r.reasons))) : "").split(",").filter(Boolean);

// review-thread-gate-routing U3 (KTD3): the answered threads of a PR, split by where each one waits. A round
// is a `thread_rulings` row (migration 0073); a thread's live round is its newest, and it is bound to the
// thread while its `answer_url` and `last_url` still match the stored thread's answer and `last`.
//   pending   eligible for the Thinker (KTD7), no live round for its current binding: routed this tick
//   routed    a `routed` round within thinker_rule_min of routed_at
//   settling  an agree ruling the loop has not resolved yet (`ruled` or `resolving`)
//   returned  a reject on its way back to the Builder (`ruled`) or sent (`returned`), within thinker_rule_min
//   operator  the operator's: an operator ruling, a human thread, a timeout, a second reject, a failed round,
//             or routing off or absent (`why` says which)
//   settled   resolved by the loop and not changed since
// `stale` are rounds whose binding no longer matches (the lifecycle voids them; their thread is pending).
// `unread` counts answered threads the reasons name but the doc does not carry: they are operator gates.
export type ThreadCtx = { now: number; thinker: boolean; on: boolean; ruleMin: number };
export type GateWhy = "human" | "off" | "no-thinker" | "no-id" | "operator" | "timeout" | "returned-timeout" | "second-reject" | "failed";
export type GateThread = AnsweredThread & { id: string; last: string | null; answerUrl: string | null; round: Row | null; rounds: Row[]; why?: GateWhy };
export type ThreadGates = { pending: GateThread[]; routed: GateThread[]; settling: GateThread[]; returned: GateThread[]; operator: GateThread[]; settled: GateThread[]; stale: Row[]; unread: number };
// The groups the question waits for. Settling is not one (U3 Done): an agreed thread is no gate, and the loop's
// resolve (U4) needs no operator, so the question names the operator's threads without waiting for it.
export const THREAD_WAITS = ["pending", "routed", "returned"] as const;

const threadNodes = (r: Row): Row[] => {
  try {
    const nodes = ((JSON.parse(String(r.doc ?? "{}")) as Row).reviewThreads as Row | undefined)?.nodes;
    return Array.isArray(nodes) ? (nodes as Row[]).filter(Boolean) : [];
  } catch { return []; }
};

export function threadGates(r: Row, rounds: Row[], c: ThreadCtx): ThreadGates {
  const g: ThreadGates = { pending: [], routed: [], settling: [], returned: [], operator: [], settled: [], stale: [], unread: 0 };
  const limitS = c.ruleMin * 60;
  let seen = 0;
  for (const n of threadNodes(r)) {
    const a = n.answer as Row | undefined;
    if (n.isResolved === true || !a || (a.tag !== "fixed" && a.tag !== "disputed")) continue;
    seen++;
    const o = threadOrigin(n), id = n.id ? String(n.id) : "";
    const mine = rounds.filter((x) => String(x.thread) === id).sort((x, y) => Number(x.round) - Number(y.round));
    const round = mine[mine.length - 1] ?? null;
    const th: GateThread = { tag: a.tag, who: o.who, at: o.at, url: a.url ? String(a.url) : o.url, excerpt: String(a.excerpt ?? "").replace(/\s+/g, " ").trim(),
      id, last: n.last == null ? null : String(n.last), answerUrl: a.url == null ? null : String(a.url), round, rounds: mine };
    const op = (why: GateWhy) => { th.why = why; g.operator.push(th); };
    const human = n.human !== false || mine.some((x) => x.state === "void" && x.error === "human");
    if (!c.on) { op("off"); continue; }
    if (!id) { op("no-id"); continue; }
    if (human) { op("human"); continue; }
    if (mine.filter((x) => x.ruling === "reject").length >= 2) { op("second-reject"); continue; }
    const bound = !!round && (round.answer_url ?? null) === th.answerUrl && (round.last_url ?? null) === th.last;
    const st = String(round?.state ?? "");
    const since = (x: unknown) => c.now - Number(x ?? c.now);
    if (round && bound && st === "ruled" && round.ruling === "operator") op("operator");
    else if (round && bound && ((st === "ruled" && round.ruling === "agree") || st === "resolving")) g.settling.push(th);
    else if (round && st === "resolving") g.settling.push(th);   // the resolver owns it now; it voids it itself
    else if (round && bound && st === "resolved") g.settled.push(th);
    else if (round && st === "failed") op("failed");
    else if (!c.thinker) op("no-thinker");
    else if (round && bound && st === "routed") { if (since(round.routed_at) >= limitS) op("timeout"); else g.routed.push(th); }
    else if (round && bound && ((st === "ruled" && round.ruling === "reject") || st === "returned")) {
      if (since(round.done_at ?? round.ruled_at) >= limitS) op("returned-timeout"); else g.returned.push(th);
    } else {
      if (round && !bound && ["routed", "ruled", "returned"].includes(st)) g.stale.push(round);
      g.pending.push(th);
    }
  }
  g.unread = Math.max(0, answeredOf(reasonsOf(r)) - seen);
  return g;
}

// The thread gates for a PR row, its rounds read from loop.db: thinker_threads (default on), thinker_rule_min
// (default 60) and whether the squad has a Thinker that is not closed or suspended (a restart still counts).
export function threadGatesFor(store: Store, project: string, squad: string, r: Row, now: number): ThreadGates {
  return gatesOver(store, project, squad, r, roundsFor(store, project, r), now);
}

const roundsFor = (store: Store, project: string, r: Row): Row[] => (r.repo && r.pr != null
  ? store.db.query("SELECT * FROM thread_rulings WHERE project = ? AND repo = ? AND pr = ? ORDER BY thread, round").all(project, String(r.repo), Number(r.pr)) as Row[]
  : []);

const gatesOver = (store: Store, project: string, squad: string, r: Row, rounds: Row[], now: number): ThreadGates =>
  threadGates(r, rounds, { now, thinker: !!liveThinker(store, project, squad), on: (limit(store, project, "thinker_threads") ?? "on") !== "off", ruleMin: limitInt(store, project, "thinker_rule_min", 60) });

// review-thread-gate-routing U5: what the board's PR card lists. `settled` is each thread whose newest round the
// loop resolved (read from the rounds: a thread GitHub reads resolved is in no gate group), unless the gates have
// it waiting on someone again; `rejected` is the `returned` group. Null when there is neither.
export type CardThread = { url: string | null; why: string };
export function threadCard(store: Store, project: string, squad: string, r: Row, now: number): { settled: CardThread[]; rejected: CardThread[] } | null {
  const rounds = roundsFor(store, project, r);
  if (!rounds.length) return null;
  const g = gatesOver(store, project, squad, r, rounds, now);
  const open = new Set([...g.pending, ...g.routed, ...g.returned, ...g.operator].map((t) => t.id));
  const newest = new Map(rounds.map((x) => [String(x.thread), x]));
  const line = (url: unknown, why: unknown): CardThread => ({ url: url ? String(url) : null, why: String(why ?? "").replace(/\s+/g, " ").trim() });
  const settled = [...newest.values()].filter((x) => x.state === "resolved" && !open.has(String(x.thread))).sort((x, y) => Number(x.id) - Number(y.id))
    .map((x) => line(x.reply_url ?? x.answer_url, x.why));
  const rejected = g.returned.map((t) => line(t.url, t.round?.why));
  return settled.length || rejected.length ? { settled, rejected } : null;
}

// The squad's newest Thinker member that is not gone, closed or suspended (the routing target), or null.
export function liveThinker(store: Store, project: string, squad: string): Row | null {
  const sq = store.get("squads", { project, topic: squad });
  if (!sq || ["gone", "closed", "archived", "suspended"].includes(String(sq.status ?? "")) || ["gone", "suspended"].includes(String(sq.want ?? ""))) return null;
  return store.db.query("SELECT suffix FROM members WHERE project = ? AND squad = ? AND role = 'thinker' AND COALESCE(status, '') NOT IN ('gone', 'closed', 'suspended') AND COALESCE(want, '') NOT IN ('gone', 'stopped') ORDER BY id DESC").get(project, squad) as Row | null;
}

// The answered threads that are the operator's to clear: all of them without thread gates (today's gate).
const operatorThreads = (reasons: string[], threads?: ThreadGates): number => (threads ? threads.operator.length + threads.unread : answeredOf(reasons));

// The human gates still standing on a PR: required contexts and failing or pending checks whose
// name is a human gate, in the order they were read, then the answered review threads (their count is
// in the gate, so the ask key changes when one more is answered). With thread gates (U3) only the
// operator's threads count. `approval`: the unit waits on a person's approval of the head (squad/approval.ts), last.
export function humanGates(r: Row, extra: string[] = [], expected: string[] = [], threads?: ThreadGates, approval = false): string[] {
  const out: string[] = [];
  const add = (n: string) => { if (n && !out.includes(n)) out.push(n); };
  const reasons = reasonsOf(r);
  for (const x of reasons) if (x.startsWith("required:") && isHumanGate(x.slice(9), extra)) add(x.slice(9));
  for (const c of checksOf(r, expected)) if ((c.failed || c.pending) && isHumanGate(c.name, extra)) add(c.name);
  const m = operatorThreads(reasons, threads);
  if (m > 0) add(answeredGate(m));
  if (approval) add(APPROVAL_GATE);
  return out;
}

// Ready for the loop to ask the operator about, or why not. Null when the PR is merged or closed
// (nothing left to ask). `blockers` empty and `gates` non-empty is ready to ask. `waits` names the thread
// groups still with the Thinker or the Builder (U3): the question waits for them too, though the Builder
// has nothing to fix for them.
export function askState(r: Row, extra: string[] = [], expected: string[] = [], threads?: ThreadGates, approval = false): { gates: string[]; blockers: string[]; waits: string[] } | null {
  if (r.state === "MERGED" || r.state === "CLOSED" || r.gone_at != null) return null;
  const reasons = reasonsOf(r), gates = humanGates(r, extra, expected, threads, approval), checks = checksOf(r, expected), blockers: string[] = [];
  const waits = threads ? THREAD_WAITS.filter((k) => threads[k].length).map((k) => `${k}:${threads[k].length}`) : [];
  const add = (b: string) => { if (!blockers.includes(b)) blockers.push(b); };
  if (Number(r.draft ?? 0)) add("draft");
  for (const x of reasons) {
    if (x === "conflicting" || x === "changes-requested" || x.startsWith("threads:")) add(x);
    else if (x.startsWith("required:") && !isHumanGate(x.slice(9), extra)) add(x);
  }
  if (String(r.review ?? "") === "changes") add("changes-requested");
  // The `threads` column counts every unresolved thread; the answered ones are a gate, not a blocker.
  const unanswered = Number(r.threads ?? 0) - answeredOf(reasons);
  if (unanswered > 0 && !blockers.some((b) => b.startsWith("threads:"))) add(`threads:${unanswered}`);
  for (const c of checks) {
    if (c.failed && !isHumanGate(c.name, extra)) add("checks-failing");
    // A running check holds the ask (a review bot can still add threads), unless it is itself a
    // human gate waiting on the human: a pending status-context gate, or a required gate.
    if (c.pending && !((c.kind === "status" || c.required) && isHumanGate(c.name, extra))) add("checks-running");
  }
  // feedback-fixes-plan U2: a run on the branch the checks do not list holds the ask as a check does.
  if (reasons.some((x) => x.startsWith("run-failed:"))) add("checks-failing");
  if (reasons.some((x) => x.startsWith("run:") || x === "runs-unread")) add("checks-running");
  // With no check detail on the row, the reasons alone judge the checks.
  if (!checks.length) {
    if (reasons.includes("checks-failing")) add("checks-failing");
    if (reasons.includes("checks-running")) add("checks-running");
  }
  return { gates, blockers, waits };
}

// review-comment-escalation-gap U2: the open threads the Builder answered, as the observer's stored doc
// keeps them (`answer`: tag, reply url, excerpt), with who opened each and where: disputed ones first.
export type AnsweredThread = { tag: "fixed" | "disputed"; who: string; at: string; url: string; excerpt: string };
// Who opened a review thread and where (`<path>:<line>`, else "the PR"), with its first comment's url.
export function threadOrigin(n: Row): { who: string; at: string; url: string } {
  const c = ((n.comments as Row | undefined)?.nodes as Row[] | undefined)?.[0];
  return { who: String((c?.author as Row | undefined)?.login ?? "someone"), at: n.path ? `${n.path}${n.line != null ? `:${n.line}` : ""}` : "the PR", url: String(c?.url ?? "") };
}
export function answeredThreads(r: Row): AnsweredThread[] {
  let doc: Row = {};
  try { doc = JSON.parse(String(r.doc ?? "{}")) as Row; } catch { return []; }
  const nodes = ((doc.reviewThreads as Row | undefined)?.nodes ?? []) as Row[];
  const out: AnsweredThread[] = [];
  for (const n of Array.isArray(nodes) ? nodes : []) {
    const a = n?.answer as Row | undefined;
    if (!n || n.isResolved === true || !a || (a.tag !== "fixed" && a.tag !== "disputed")) continue;
    const o = threadOrigin(n);
    out.push({ tag: a.tag, who: o.who, at: o.at, url: a.url ? String(a.url) : o.url, excerpt: String(a.excerpt ?? "").replace(/\s+/g, " ").trim() });
  }
  return [...out.filter((x) => x.tag === "disputed"), ...out.filter((x) => x.tag === "fixed")];
}

// Why a thread reached the operator, as the question says it under the thread (U3); "" for today's reasons.
function gateNote(x: GateThread): string {
  const why = String(x.round?.why ?? "").replace(/\s+/g, " ").trim();
  if (x.why === "timeout") return "the Thinker did not rule in time";
  if (x.why === "returned-timeout") return "the Builder did not answer the Thinker's reject";
  if (x.why === "second-reject") return `the Thinker rejected the Builder's answer twice${why ? `: ${why}` : ""}`;
  if (x.why === "failed") return `the loop could not resolve it${x.round?.error ? ` (${String(x.round.error)})` : ""}`;
  return "";
}

// The answered threads as the loop's PR question lists them, under "Builder disputes" and then
// "Builder says fixed"; "" when none. With thread gates (U3) only the operator's threads are listed, and the
// ones the Thinker gave the operator come first, under "The Thinker asks you" (KTD8).
export function answeredText(r: Row, threads?: ThreadGates): string {
  const line = (x: AnsweredThread) => `\n- ${x.who} on ${x.at}${x.url ? ` ${x.url}` : ""}`;
  const asks = threads ? threads.operator.filter((x) => x.why === "operator") : [];
  const all: (AnsweredThread & { note?: string })[] = threads ? threads.operator.filter((x) => x.why !== "operator").map((x) => ({ ...x, note: gateNote(x) }))
    : answeredThreads(r);
  const part = (tag: string, head: string): string => {
    const xs = all.filter((x) => x.tag === tag);
    return xs.length ? `\n${head}:${xs.map((x) => `${line(x)}${x.excerpt ? `\n  "${x.excerpt}"` : ""}${x.note ? `\n  (${x.note})` : ""}`).join("")}` : "";
  };
  const ask = asks.length ? `\nThe Thinker asks you:${asks.map((x) => `${line(x)}\n  The Thinker recommends ${String(x.round?.recommend ?? "?")}: ${String(x.round?.why ?? "").replace(/\s+/g, " ").trim()}${x.excerpt ? `\n  Builder ${x.tag === "disputed" ? "disputes" : "says fixed"}: "${x.excerpt}"` : ""}`).join("")}` : "";
  return ask + part("disputed", "Builder disputes") + part("fixed", "Builder says fixed");
}

// The PR's head commit, when its observed doc carries one.
export const headOf = (r: Row): string => {
  try { return String((JSON.parse(String(r.doc ?? "{}")) as Row).headRefOid ?? ""); } catch { return ""; }
};

// A review body as plain text on one line, at most REVIEW_MAX characters plus "…": comments,
// `<details>` blocks, images (a bot's badge) and tags dropped, so a bot's markup never reaches the question.
const REVIEW_MAX = 300;
function plainReview(body: string): string {
  const text = body
    .replace(/<!--[\s\S]*?(-->|$)/g, " ")
    .replace(/<details\b[\s\S]*?(<\/details>|$)/gi, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/<\/?[a-z][^<>]*>/gi, " ")
    .replace(/\s+/g, " ").trim();
  return text.length > REVIEW_MAX ? `${text.slice(0, REVIEW_MAX).trimEnd()}…` : text;
}

// The latest review body on the PR, when its observed doc carries one: quoted (cleaned) under the
// loop's question so the operator sees the newest review without leaving the board.
export function latestReview(r: Row): string {
  let doc: Row = {};
  try { doc = JSON.parse(String(r.doc ?? "{}")) as Row; } catch { return ""; }
  const reviews = ((doc.reviews as Row)?.nodes ?? []) as Row[];
  for (let i = reviews.length - 1; i >= 0; i--) {
    const b = reviews[i].body ?? reviews[i].text;
    if (typeof b === "string" && b.trim()) return plainReview(b);
  }
  return "";
}

// The pr-question episode key for a PR row: one ask per head and gate set. The lifecycle files it and the
// board's Done path checks it, each passing the thread gates it computed the same way (threadGatesFor).
export const prQuestionKey = (n: number, r: Row, extra: string[] = [], expected: string[] = [], threads?: ThreadGates, approval = false): string =>
  `${n}|${headOf(r)}|${humanGates(r, extra, expected, threads, approval).join(",")}`;

export function main(args: string[]): number {
  const err = (m: string) => { console.error(`pr-ready: ${m}`); return 2; };
  if (args[0] === "--judge") {
    const bad = notReady((args[1] ?? "").split(","), args.includes("--closed"));
    console.log(bad.length ? bad.join(",") : "ready");
    return bad.length ? 1 : 0;
  }
  const [file, n] = args;
  if (!file || !/^\d+$/.test(n ?? "")) return err("usage: pr-ready.ts <state-file> <pr>");
  const squads = dirname(file), project = basename(dirname(squads)), topic = basename(file, ".json");
  if (basename(squads) !== "squads") return err(`${file} is not under <state>/<project>/squads/`);
  let store: Store;
  try { store = openReadOnly(dirname(dirname(squads))); } catch { console.log("fetch "); return 4; } // no loop.db yet: ask GitHub
  try {
    const sq = store.get("squads", { project, topic });
    const nwo = sq?.repo ? (store.get("config", { project, file: "github", key: `repo:${sq.repo}` })?.value as string) || "" : "";
    const row = nwo ? store.get("observed_prs", { project, ref: `${nwo}#${n}` })
      : (store.db.query("SELECT * FROM observed_prs WHERE project = ? AND pr = ? AND gone_at IS NULL ORDER BY observed_at DESC").get(project, Number(n)) as Row | null);
    if (!row) { console.log(`fetch ${nwo}`); return 4; }
    const extra = humanCheckNames(store, project);
    // With check detail on the row, judge as the loop's ask does (a failing human gate is the
    // gate itself, not a red check); without it, the reasons alone judge.
    const st = checksOf(row, expectedChecks(store, project)).length ? askState(row, extra, expectedChecks(store, project)) : null;
    const bad = st ? st.blockers : rowNotReady(row, true, extra);
    if (!bad || !bad.length) { console.log("ready"); return 0; }
    console.log(bad.join(","));
    return 1;
  } catch { return 3; }   // 1 means "not ready" and nothing else: a crash must not read as a verdict
  finally { store.close(); }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
