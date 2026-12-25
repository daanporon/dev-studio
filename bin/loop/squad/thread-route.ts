// thread-route.ts — review-thread-gate-routing U3: the lifecycle's steps on a unit PR's answered review threads,
// over the groups `threadGates` (pr-ready.ts) splits them into:
//   - a round whose binding no longer matches its thread (a new Builder reply, any newer comment) turns `void`
//     (`thread_void`); its thread is pending again;
//   - a reject ruling goes back to the Builder (KTD9) through wake(), its Lead gets a copy as a message, and the
//     round turns `returned` (`thread_returned`); a second reject is the operator's (threadGates) and pokes no one;
//   - when the PR has no blocker and its Builder has finished (KTD7), the pending threads get a `routed` round
//     each and the Thinker one message for the batch (KTD6), in one transaction under episode
//     `lifecycle:thread-route` keyed by the batch key (`thread_routed`).
import type { Action, TickCtx } from "../core/plugins.ts";
import type { Ctx, Row } from "../core/store.ts";
import { wake } from "../pause/wake.ts";
import { sendMessage } from "../messages/messages.ts";
import { limitInt } from "../settings/limits.ts";
import { HOLD_MAX_S, liveThinker, type GateThread, type ThreadGates } from "./pr-ready.ts";

export type ThreadStep = { topic: string; slug: string; u: Row; pr: Row; bwt: string; lead: string | null | undefined; threads: ThreadGates; route: boolean; ev: (u: Row, payload: Row) => Ctx };

const RULE_OF_THUMB = "Rule of thumb: agree when the dispute is sound or the fix is in the head; reject, with the reason, when the Builder is wrong; "
  + "operator, with --recommend, when it is a product call the approved plan does not settle (cite the plan line when it does). Read each finding yourself on GitHub (gh-axi). "
  + "Agreed threads the loop answers and resolves on GitHub; a reject goes back to the Builder; an operator ruling goes on the operator's PR question. No reply to this message is needed: the rulings are the answer.";

const HOLD_RULE = "A HOLD only says: do not merge until a review passed. Rule agree on it only after that review passed on the PR's current head, and name the review and the head in the why. "
  + `It takes no reject. Until then leave it unruled: whoever opened it replies when the review passed and the loop messages you again. Still unruled after ${HOLD_MAX_S / 3600} hours, it goes on the operator's PR question.`;

// The Thinker's message for a batch: each thread, the previous ruling of a thread routed again, the commands.
export function batchBody(pr: Row, topic: string, slug: string, batch: { th: GateThread; round: number }[], ruleMin: number): string {
  const lines = [`PR #${pr.pr} (${topic}/${slug})${pr.url ? ` ${pr.url}` : ""}: ${batch.length} answered review thread${batch.length === 1 ? "" : "s"} from review bots or our own agents. Rule on each one:`];
  batch.forEach(({ th, round }, i) => {
    const prev = [...th.rounds].reverse().find((r) => r.ruling);
    const said = th.hold ? "Latest reply" : `Builder ${th.tag === "disputed" ? "disputes" : "says fixed"}`;
    lines.push("", `${i + 1}. ${th.hold ? "HOLD " : ""}${th.id} — ${th.who} on ${th.at}${th.url ? ` ${th.url}` : ""}`,
      `   ${said}${th.excerpt ? `: "${th.excerpt}"` : ""}`,
      ...(prev ? [`   Round ${round}; your previous ruling (round ${prev.round}): ${prev.ruling} — ${String(prev.why ?? "").replace(/\s+/g, " ").trim()}`] : []),
      `   ~/.dev-studio/bin/ds thread rule ${pr.pr} ${th.id} ${th.hold ? "agree|operator" : "agree|reject|operator"} "<why>" [--recommend agree|reject]`);
  });
  lines.push("", RULE_OF_THUMB);
  const holds = batch.some((b) => b.th.hold);
  if (holds) lines.push(HOLD_RULE);
  if (batch.some((b) => !b.th.hold)) lines.push(`Rule within ${ruleMin} minutes (thinker_rule_min): after that, every thread you have not ruled on${holds ? ", holds aside," : ""} goes on the operator's PR question.`);
  return lines.join("\n");
}

export function threadSteps(ctx: TickCtx, x: ThreadStep): Action[] {
  const { store, project, now: t } = ctx, { topic, slug, u, pr, threads } = x, out: Action[] = [];
  const repo = String(pr.repo ?? ""), n = Number(pr.pr);
  if (!repo) return out;
  for (const r of threads.stale) {
    store.fact("thread_void", [{ table: "thread_rulings", key: { id: r.id }, set: { state: "void", error: "changed", done_at: t } }],
      x.ev(u, { id: Number(r.id), repo, pr: n, thread: String(r.thread), round: Number(r.round), error: "changed" }));
  }
  const member = (wt: string) => wt && store.db.query("SELECT 1 FROM members WHERE project = ? AND squad = ? AND wt = ? AND COALESCE(status, '') != 'gone'").get(project, topic, wt);
  for (const th of threads.returned) {
    const r = th.round!;
    if (r.state !== "ruled") continue;
    const target = member(x.bwt) ? x.bwt : (x.lead ?? "");
    if (!target) continue;
    const why = String(r.why ?? "").replace(/\s+/g, " ").trim(), link = th.url || th.at;
    // The Builder is gone: its Lead gets the reject to hand on (a Builder restarted on the unit replies).
    const text = target === x.bwt
      ? `dev-studio loop: the Thinker rejected your answer on ${link} (PR #${n}, ${topic}/${slug}): ${why} — reply on the thread again with a tagged reply (fix it, or dispute it with a better reason) and stop at your prompt; a second reject goes to the operator.`
      : `dev-studio loop: the Thinker rejected the Builder's answer on ${link} (PR #${n}, ${topic}/${slug}): ${why} — the unit's Builder is gone: restart it so it replies on the thread with a tagged reply; a second reject goes to the operator.`;
    const w = wake(ctx, target, text, "pr-thread-reject", `thread-reject:${r.id}`);
    out.push(...w.actions);
    if (w.status !== "sent") continue;
    store.tx(() => {
      store.fact("thread_returned", [{ table: "thread_rulings", key: { id: r.id }, set: { state: "returned", done_at: t } }],
        x.ev(u, { id: Number(r.id), repo, pr: n, thread: th.id, round: Number(r.round), to: target }));
      if (x.lead && target !== x.lead) sendMessage(store, { to: { project, squad: topic, role: "lead", suffix: "" }, from: { project, squad: topic, role: "loop", suffix: "", member: null },
        subject: `PR #${n}: the Thinker sent a thread back to the Builder`, body: `The Thinker rejected the Builder's answer on ${th.url || th.at} (PR #${n}, ${topic}/${slug}): ${why}. The loop told the Builder; nothing for you to do unless it stalls.`,
        kind: "message", key: `thread-reject:${r.id}` }, t);
    });
  }
  if (!x.route || !threads.pending.length) return out;
  const thinker = liveThinker(store, project, topic);
  if (!thinker) return out;
  const batch = threads.pending.map((th) => ({ th, round: Math.max(0, ...th.rounds.map((r) => Number(r.round))) + 1 }));
  const key = `threads:${repo}#${n}:${batch.map((b) => `${b.th.id}@${b.round}`).sort().join(",")}`;
  const ek = { project, subject: `${topic}/${slug}`, kind: "lifecycle:thread-route" };
  if (store.get("episodes", ek)?.episode_key === key) return out;
  store.tx(() => {
    store.fact("thread_routed", batch.map(({ th, round }) => ({ table: "thread_rulings", key: { project, repo, pr: n, thread: th.id, round },
      set: { squad: topic, unit: slug, answer_url: th.answerUrl, last_url: th.last, state: "routed", routed_at: t, tries: 0 } })),
      x.ev(u, { repo, pr: n, threads: batch.map((b) => b.th.id), rounds: batch.map((b) => b.round), key }));
    sendMessage(store, { to: { project, squad: topic, role: "thinker", suffix: String(thinker.suffix ?? "") }, from: { project, squad: topic, role: "loop", suffix: "", member: null },
      subject: `PR #${n}: rule on ${batch.length} answered review thread${batch.length === 1 ? "" : "s"}`, body: batchBody(pr, topic, slug, batch, limitInt(store, project, "thinker_rule_min", 60)), kind: "threads", key }, t);
    store.upsert("episodes", ek, { squad: topic, episode_key: key, state: "routed", source: "loop", started_at: t, observed_at: t });
  });
  return out;
}
