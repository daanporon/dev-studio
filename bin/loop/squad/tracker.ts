// squad/tracker.ts — a unit's ticket in the project's issue tracker (linear-tracker U4; the adapter is bin/tracker/).
//   trackerStart   fulfil/member.ts, right before a unit's Builder is started or resumed: assign the ticket and move
//                  it to started, once per start episode. A failed call raises one card (tracker:<squad>/<slug>,
//                  episode tracker-start) and the Builder starts anyway; a later success resolves the card.
//   trackerStops   reconcilers/tracker.ts: one `tracker.comment` action per stop of a unit whose ticket the loop
//                  started (a pause generation, the cancel, a failed finish), each its own subject, so each stop
//                  gets exactly one comment. A stop from before the loop first started the ticket gets none.
//   stopComment    fulfil/tracker.ts: the comment's text (why it stopped, what is left, branch and PR), from the
//                  pause's journal checkpoint, the cancel reason or the finish record.
// `tracker none` or a unit with no ticket ([ID] in its title, or a Link: naming /issue/<ID>) makes no call.
import { readFileSync } from "node:fs";
import type { Action } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";
import { alert, resolveAlert } from "../core/actuator.ts";
import { assigneeOf, ticketOf, trackerName, type Tracker } from "../../tracker/tracker.ts";
import { journalPath } from "../pause/pause.ts";

export const START = "tracker-start";
export const subjectOf = (squad: string, slug: string) => `tracker:${squad}/${slug}`;
const unitOf = (store: Store, project: string, squad: string, slug: string) => store.get("units", { project, squad, slug });
const docOf = (u: Row): Row => { try { return JSON.parse(String(u.doc ?? "{}")) ?? {}; } catch { return {}; } };

type Who = { project: string; squad: string; role: string; suffix?: string | null };

/** Before a Builder starts: its unit's ticket assigned and started, once per start `key`. Never throws. */
export async function trackerStart(store: Store, tracker: Tracker | null, m: Who, key: string, at: number): Promise<void> {
  if (!tracker || m.role !== "builder" || !m.suffix) return;
  const slug = String(m.suffix), ticket = ticketOf(unitOf(store, m.project, m.squad, slug));
  if (!ticket) return;
  const ep = { project: m.project, subject: subjectOf(m.squad, slug), kind: START }, prior = store.get("episodes", ep);
  if (prior?.episode_key === key) return;
  const r = await tracker.start(ticket, assigneeOf(store, m.project));
  // started_at stays the first start's time: trackerStops comments only on stops after it.
  store.upsert("episodes", ep, { squad: m.squad, started_at: prior?.started_at ?? at, ended_at: at, state: r.ok ? "done" : "failed",
    episode_key: key, result: r.ok ? (r.note ?? null) : r.error, source: "loop", observed_at: at });
  store.event(r.ok ? "tracker_started" : "tracker_start_failed", { project: m.project, squad: m.squad, unit: slug,
    payload: { ticket, tracker: tracker.name, ...(r.ok ? { note: r.note ?? null } : { error: r.error }) } });
  try {
    if (r.ok) { if (prior?.state === "failed") await resolveAlert(store, m.project, ep.subject, START); }
    else await alert(store, m.project, ep.subject, START,
      `The loop could not move ticket ${ticket} to started in ${tracker.name} before starting the Builder of ${slug}: ${r.error}. The Builder started anyway; set the ticket by hand, or fix the tracker setup (docs/USAGE.md, "Tickets in Linear").`,
      { title: "Tracker update failed", fields: { kind: "tracker", squad: m.squad, unit: slug, ticket }, who: { squad: m.squad, unit: slug } });
  } catch { /* a card that could not be written: the event says it */ }
}

// The stops of one project's started tickets, as actions: kind tracker.comment, subject tracker:<squad>/<slug>/<stop>,
// episode <stop>:<id>. Only units with a tracker-start episode (the loop started their ticket) and stops after it.
export function trackerStops(store: Store, project: string): Action[] {
  if (trackerName(store, project) === "none") return [];
  const started = store.db.query("SELECT squad, subject, started_at FROM episodes WHERE project = ? AND kind = ?").all(project, START) as Row[];
  const out: Action[] = [];
  for (const s of started) {
    const squad = String(s.squad ?? ""), slug = String(s.subject).slice(subjectOf(squad, "").length), since = Number(s.started_at ?? 0);
    const u = unitOf(store, project, squad, slug);
    if (!u || !ticketOf(u)) continue;
    const push = (stop: string, id: string) => out.push({ project, squad, member: null, subject: `${subjectOf(squad, slug)}/${stop}`,
      kind: "tracker.comment", episode: `${stop}:${id}`, payload: { unit: slug, stop, ref: id } });
    const p = store.get("pause_members", { project, squad, role: "builder", suffix: slug });
    if (p?.generation && (p.state === "paused" || p.acknowledged_at != null) && Number(p.requested_at ?? 0) >= since) push("pause", String(p.generation));
    const f = store.db.query("SELECT id FROM finishes WHERE project = ? AND squad = ? AND unit = ? AND outcome = 'failed' AND at >= ? ORDER BY id DESC LIMIT 1")
      .get(project, squad, slug, since) as Row | null;
    if (f) push("fail", String(f.id));
    if (u.status === "cancelled") {
      const at = Math.floor(Date.parse(String(docOf(u).cancelled_at ?? "")) / 1000);
      if (!(at < since)) push("cancel", String(Number.isFinite(at) ? at : "cancelled"));
    }
  }
  return out;
}

// The pause's journal checkpoint: the text after `checkpoint <generation>: ` (or `checkpoint failed <generation>: `).
function checkpointText(store: Store, project: string, squad: string, slug: string, generation: string): string | null {
  let text: string;
  try { text = readFileSync(journalPath(store, { project, squad, role: "builder", suffix: slug }), "utf8"); } catch { return null; }
  const line = text.split("\n").findLast((l) => l.includes(`checkpoint ${generation}: `) || l.includes(`checkpoint failed ${generation}: `));
  return line ? line.slice(line.indexOf(`${generation}: `) + generation.length + 2).trim() || null : null;
}

function branchOf(store: Store, u: Row): string | null {
  const wt = u.builder_wt ? store.get("observed_worktrees", { project: u.project, wt: u.builder_wt }) : null;
  if (wt?.branch) return String(wt.branch);
  const tree = u.builder_path ? store.db.query("SELECT branch FROM worktrees WHERE path = ? ORDER BY created_at DESC LIMIT 1").get(String(u.builder_path)) as Row | null : null;
  return tree?.branch ? String(tree.branch) : null;
}

/** The comment for one stop, or null when the stop's record is gone (nothing true to say). */
export function stopComment(store: Store, project: string, squad: string, slug: string, stop: string, ref: string): string | null {
  const u = unitOf(store, project, squad, slug);
  if (!u) return null;
  const doc = docOf(u), lines: string[] = [];
  if (stop === "pause") {
    lines.push(`dev-studio paused the Builder of ${slug}.`);
    const cp = checkpointText(store, project, squad, slug, ref);
    lines.push(cp ? `Where it stopped, from its checkpoint: ${cp}` : "It left no checkpoint; read the branch and the PR for where it stopped.");
  } else if (stop === "cancel") {
    lines.push(`dev-studio cancelled ${slug}${doc.cancel_reason ? `: ${doc.cancel_reason}` : "."}`);
    if (u.superseded_by) lines.push(`Its work goes on in ${u.superseded_by}.`);
  } else if (stop === "fail") {
    const f = store.get("finishes", { id: Number(ref) });
    if (!f) return null;
    lines.push(`The Builder of ${slug} stopped without finishing: ${String(f.body ?? "").trim() || "no reason given"}`);
  } else return null;
  if (stop !== "cancel" && typeof doc.done === "string" && doc.done.trim()) lines.push(`Still to reach (the plan's Done): ${doc.done.trim()}`);
  const branch = branchOf(store, u), pr = u.pr ?? u.retry_pr;
  lines.push(`Branch: ${branch ?? "none yet"}. PR: ${pr ? String(pr) : "none yet"}.`);
  return lines.join("\n\n");
}
