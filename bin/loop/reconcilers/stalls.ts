// stalls.ts — a Studio card for a stall that reached nobody (each limit is a fixed value, not a setting):
//   - a pause still `pausing` PAUSE_STUCK_S (30 min) after it was asked, for the members the pause flow works on
//     (fulfil/pause.ts skips the same rows). Kind `pause_stuck`; the card says the reason on the row.
//   - a new agent (no worktree, never started) that has waited ACCOUNT_WAIT_S (2 h) for an account, by its `picks`
//     row. Kind `account_wait`. The wait's start is an episode of its own (kind KIND), because pending.ts deletes the
//     `park` and `acctwait` ones each tick. A tick that did not get as far as asking for an account (`queued: …`, a
//     start retry, a slot wait) neither ends the wait nor raises the card; GAP_S (10 min) of them ends it.
// Neither blocks anyone. alerts.ts (alertGone) clears each once openPauses or waitOpen no longer lists it.
import type { Action, Reconciler, TickCtx } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";
import { spellOpen } from "../core/step-alarm.ts";
import { roleName } from "../messages/messages.ts";
import { alertAction } from "./alerts.ts";

export const PAUSE_STUCK_S = 1800, ACCOUNT_WAIT_S = 7200, GAP_S = 600;
export const KIND = "account_wait";
const who = (m: Row) => `${m.role}${m.suffix ? ` ${m.suffix}` : ""}`;
const key = (m: Row) => `${m.squad}.${roleName(String(m.role), String(m.suffix ?? ""))}`;

/** The members whose pause is not finished yet, each with its pause_members row's generation, reason and requested_at. */
export function openPauses(store: Store, project: string): Row[] {
  return store.db.query(`SELECT m.id, m.squad, m.role, m.suffix, p.generation, p.reason, p.requested_at FROM pause_members p
    JOIN members m ON m.id = (SELECT MAX(id) FROM members WHERE project = p.project AND squad = p.squad AND role = p.role AND suffix = p.suffix)
    JOIN squads s ON s.project = p.project AND s.topic = p.squad
    WHERE p.project = ? AND p.state = 'pausing' AND COALESCE(m.want, '') != 'gone'
    AND COALESCE(s.status, '') NOT IN ('closed', 'gone', 'archived', 'cancelled') AND COALESCE(s.want, '') != 'gone' ORDER BY m.id`).all(project) as Row[];
}

/** Is the wait for an account that began at `since` still on for this member? */
export const waitOpen = (store: Store, project: string, member: number, since: number) => spellOpen(store, project, `member:${member}`, KIND, since);

function pauses({ store, project, now }: TickCtx): Action[] {
  return openPauses(store, project).filter((p) => p.requested_at != null && now - Number(p.requested_at) >= PAUSE_STUCK_S).flatMap((p) => alertAction(store, {
    project, squad: null, key: `pause-stuck.${key(p)}`, episode: String(p.generation), title: "Pause not finished", card: "pause_stuck",
    text: `The pause of the ${who(p)} of ${p.squad} is still open after ${PAUSE_STUCK_S / 60} minutes: ${p.reason ?? "no reason recorded"}. The card goes away once the pause finishes or you resume it.`,
    option: "Resume it, or stop its agent by hand so the pause can finish", why: "a pause normally finishes within minutes",
    fields: { squad: p.squad, generation: p.generation } }));
}

function waits({ store, project, now }: TickCtx): Action[] {
  const last = Number(store.get("health", { id: 1 })?.tick_at ?? 0);   // a pick older than the last tick is a leftover
  const rows = store.db.query(`SELECT m.id, m.squad, m.role, m.suffix, p.account, p.reason, p.wait_until, p.wait_known FROM picks p JOIN members m ON m.id = p.member
    WHERE m.project = ? AND p.picked_at >= ? AND COALESCE(m.wt, '') = '' AND m.placed_at IS NULL AND m.started IS NULL
    AND COALESCE(m.want, '') = 'running' AND COALESCE(m.status, '') NOT IN ('gone', 'closed')`).all(project, last) as Row[];
  const byId = new Map(rows.map((r) => [`member:${r.id}`, r]));
  const open = new Map((store.db.query("SELECT * FROM episodes WHERE project = ? AND kind = ? AND ended_at IS NULL").all(project, KIND) as Row[]).map((e) => [String(e.subject), e]));
  for (const [subject, e] of open) {
    const r = byId.get(subject);
    if (r && r.account == null && (r.wait_until != null || now - Number(e.observed_at) <= GAP_S)) continue;
    store.upsert("episodes", { project, subject, kind: KIND }, { state: "over", ended_at: now, observed_at: now });
  }
  return rows.filter((r) => r.wait_until != null).flatMap((r) => {
    const subject = `member:${r.id}`, since = Number(open.get(subject)?.started_at ?? now);
    store.upsert("episodes", { project, subject, kind: KIND }, { squad: r.squad, started_at: since, ended_at: null, episode_key: String(since), state: "waiting", source: "loop", observed_at: now });
    if (now - since < ACCOUNT_WAIT_S) return [];
    const until = r.wait_known === 1 ? `The next account has room at ${new Date(Number(r.wait_until) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC.` : "No account says when it has room again.";
    return alertAction(store, { project, squad: null, key: `account-wait.${key(r)}`, episode: `${r.id}|${since}`, title: "Waiting for an account", card: "account_wait",
      text: `The ${who(r)} of ${r.squad} has waited ${ACCOUNT_WAIT_S / 3600} hours for an account and has not started. ${until} It starts by itself then, and this card goes away.`,
      option: "Wait, or add an account or a fallback model for this role", why: "every account its models can use is at its limit",
      fields: { squad: r.squad, member_id: r.id, waits_since: since } });
  });
}

export default {
  name: "stalls",
  run(ctx: TickCtx) { return [...pauses(ctx), ...waits(ctx)]; },
} satisfies Reconciler;
