// ticket-proposals.ts — a project proposal for each Linear ticket someone else assigned you that nothing covers yet
// (linear-watch U2; renamed from linear-proposals.ts by watch-ticket-mentions U3), read from the `linear` rows
// observers/ticket-watch.ts keeps in observed_tickets. The reconciler (reconcilers/ticket-proposals.ts) turns these
// into actions; the fulfiller (fulfil/ticket-proposals.ts) checks them again when it acts and files or withdraws the
// proposal (squad/project-proposals.ts, `from` = `linear`). The action kinds and events keep their linear names.
//   watchers(store)                    the Linear teams each project watches for `assigned` (ticket-watch-config.ts)
//   watches(watching, project, team)   whether the project's `ticket_watch` names the Linear team
//   coverage(store) · covered(...)     what already covers a ticket
//   linearBrief(row)                   the proposal's briefing
//   linearActions(store, project)      the `linear.propose` and `linear.withdraw` actions the rows ask for now
//   proposeLinear · withdrawLinear     the fulfiller's two halves
//
// A ticket gets a proposal when its row has by_other 1, no gone_at, assigned_at at most 14 days before first_seen_at
// (switching the watch on does not flood the board; a ticket held back by the cap or seen again later stays
// eligible), and a Linear team this project's `ticket_watch` names while its `ticket_watch_events` has `assigned` (every
// project that names it gets its own proposal); and
// when nothing covers it for that project. Covered: it is the ticketOf of a unit of any project; a squad of that name
// exists; a squad's framing names it; a squad doc's proposed_squads entry (any status) has the slug as topic or names it
// in its framing; a project proposal of any project (any status but withdrawn; never one by
// "Watched folders", which reviews what others merged for a ticket) has the slug or names it. Two kinds of
// proposal do not count: the open `linear` proposal for this same ticket in this project, and another project's `linear`
// proposal for it while that one is proposed or dismissed. So Dismiss is per board (it covers the ticket in its own
// project for good), and a Start (`spawned`, or its squad) covers the ticket everywhere. "Names it" is a whole token,
// case ignored: no letter or digit before the id and no digit after it, so OPS-123 does not cover OPS-12.
//
// An open `linear` proposal whose row is gone, no longer by_other, not watched by its project now, or covered by
// something else is withdrawn, so its card leaves; when the ticket comes back, a new proposal is filed. The open-
// proposal cap (PROJECT_PROPOSALS_OPEN_MAX) holds: past it, the rest wait. The loop only reads Linear.
import type { Action } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";
import { ticketOf } from "../../tracker/tracker.ts";
import { watching as watchingFor } from "./ticket-watch-config.ts";
import {
  LINEAR_FROM, WATCH_FROM, PROJECT_PROPOSALS_OPEN_MAX, fileProjectProposal, projectProposal, proposalPending, withdrawProjectProposal, type ProjectProposal,
} from "./project-proposals.ts";

export const FRESH_DAYS = 14;
const PRIORITY = ["no priority", "urgent", "high", "medium", "low"];
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

export type Observed = {
  ticket: string; team: string; title: string; url: string | null; description: string | null; priority: number | null;
  state: string | null; state_type: string | null; assigned_by: string | null; assigned_at: number | null; by_other: number;
  first_seen_at: number; seen_at: number; gone_at: number | null;
};

/** The Linear teams of each project whose `ticket_watch_events` has `assigned`, by label. */
export const watchers = (store: Store): Map<string, string[]> => watchingFor(store, "linear", "assigned");

/** True when the project's `ticket_watch` names the Linear team. */
export function watches(watching: Map<string, string[]>, project: string, team: string): boolean {
  return watching.get(project)?.includes(team.toUpperCase()) ?? false;
}

/** True when `text` names `ticket` as a whole token, case ignored (as ticketOf parses keys). */
export function namesTicket(text: string | null | undefined, ticket: string): boolean {
  if (!text) return false;
  const id = ticket.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9])${id}(?![0-9])`, "i").test(text);
}

export type Coverage = {
  units: Set<string>;                    // every unit's ticket, upper case
  squads: Set<string>;                   // every squad topic (fileProjectProposal refuses a slug one has)
  topics: Set<string>;                   // every squad doc proposed_squads topic
  texts: string[];                       // squad framings and proposed_squads framings
  proposals: ProjectProposal[];          // every project proposal not withdrawn
};

/** What covers a ticket, read once for every ticket a pass looks at. */
export function coverage(store: Store): Coverage {
  const units = new Set<string>();
  for (const u of store.db.query("SELECT doc FROM units WHERE doc IS NOT NULL").all() as Row[]) {
    const t = ticketOf(u);
    if (t) units.add(t);
  }
  const squads = new Set<string>(), texts: string[] = [];
  // A squad started from a watched-folders proposal reviews merged changes: the tickets their titles name are not its work.
  const watched = `EXISTS (SELECT 1 FROM project_proposals p WHERE p.project = s.project AND p.spawned_as = s.topic AND p."from" = '${WATCH_FROM}')`;
  for (const s of store.db.query(`SELECT s.topic, CASE WHEN ${watched} THEN NULL ELSE s.framing END AS framing FROM squads s`).all() as { topic: string; framing: string | null }[]) {
    squads.add(s.topic);
    if (s.framing) texts.push(s.framing);
  }
  const topics = new Set<string>();
  const entries = store.db.query(`SELECT json_extract(p.value, '$.topic') AS topic, json_extract(p.value, '$.framing') AS framing
    FROM squads s, json_each(s.doc, '$.proposed_squads') p WHERE json_valid(s.doc) AND json_type(s.doc, '$.proposed_squads') = 'array'`).all() as { topic: unknown; framing: unknown }[];
  for (const e of entries) {
    if (typeof e.topic === "string") topics.add(e.topic);
    if (typeof e.framing === "string") texts.push(e.framing);
  }
  const proposals = store.db.query(`SELECT project, id, "from", slug, framing, status FROM project_proposals WHERE status != 'withdrawn' AND "from" != '${WATCH_FROM}'`).all() as ProjectProposal[];
  return { units, squads, topics, texts, proposals };
}

/** True when something covers the ticket for `at.project`; `at.id` is that project's open `linear` proposal for it,
 *  which does not count. Without `at`, every proposal counts. */
export function covered(c: Coverage, ticket: string, at?: { project: string; id?: string }): boolean {
  const id = ticket.toUpperCase(), slug = ticket.toLowerCase();
  if (c.units.has(id) || c.squads.has(slug) || c.topics.has(slug)) return true;
  if (c.texts.some((t) => namesTicket(t, id))) return true;
  return c.proposals.some((p) => {
    if (at && p.project === at.project && p.id === at.id) return false;
    // Another board's card for this ticket, open or dismissed there, says nothing about this board.
    if (at && p.project !== at.project && p.from === LINEAR_FROM && p.slug === slug && (p.status === "proposed" || p.status === "dismissed")) return false;
    return p.slug === slug || namesTicket(p.framing, id);
  });
}

/** by_other, open, fresh, and watched by this project (not yet asking whether something covers it). */
export function eligible(r: Observed | null, project: string, watching: Map<string, string[]>, o: { fresh?: boolean } = {}): boolean {
  if (!r || r.gone_at != null || Number(r.by_other) !== 1 || !watches(watching, project, r.team)) return false;
  if (o.fresh === false) return true;
  return r.assigned_at != null && Number(r.assigned_at) >= Number(r.first_seen_at) - FRESH_DAYS * 86400;
}

const day = (at: number | null) => (at == null ? null : new Date(at * 1000).toISOString().slice(0, 10));

/** The briefing the card shows and the Start box opens with. */
export function linearBrief(r: Observed): string {
  const by = r.assigned_by ? `by ${r.assigned_by}` : "by someone else (Linear names no one: an automation?)";
  const when = day(r.assigned_at);
  const facts = [`Assigned to you in Linear ${by}${when ? ` on ${when}` : ""}`,
    r.state ? `state: ${r.state}` : null, r.priority != null ? `priority: ${PRIORITY[r.priority] ?? r.priority}` : null].filter(Boolean).join(" · ");
  const body = (r.description ?? "").replace(/\r\n?/g, "\n").replace(CONTROL, "").trim();
  return [`Linear ticket ${r.ticket}: ${r.title.replace(CONTROL, "")}`, r.url, "", `${facts}.`, "", body || "(The ticket has no description.)"]
    .filter((l) => l !== null).join("\n");
}

// The source of the rows this file reads: the Linear tickets the watch keeps (observed_tickets.source).
const SOURCE = "linear";
const rowOf = (store: Store, ticket: string) => store.get("observed_tickets", { source: SOURCE, ticket }) as Observed | null;
const openLinear = (store: Store, project: string) =>
  store.db.query(`SELECT id, slug FROM project_proposals WHERE project = ? AND "from" = ? AND status = 'proposed' ORDER BY CAST(substr(id, 2) AS INTEGER)`)
    .all(project, LINEAR_FROM) as { id: string; slug: string | null }[];
// The newest `linear` proposal for the ticket in the project, any status: a propose action's episode starts after it,
// so a ticket that comes back after a withdraw is a new episode.
const lastLinear = (store: Store, project: string, slug: string) =>
  (store.db.query(`SELECT id FROM project_proposals WHERE project = ? AND "from" = ? AND slug = ? ORDER BY CAST(substr(id, 2) AS INTEGER) DESC LIMIT 1`)
    .get(project, LINEAR_FROM, slug) as { id: string } | null)?.id ?? null;
const subjectOf = (ticket: string) => `linear:${ticket}`;
// A `linear` proposal's slug is its ticket's id in lower case.
const ticketOfSlug = (slug: string | null) => (slug ? slug.toUpperCase() : null);

/** Why an open `linear` proposal should go, or null while it should stay. */
function withdrawReason(store: Store, project: string, p: { id: string; slug: string | null }, watching: Map<string, string[]>, c: () => Coverage): string | null {
  if (!p.slug) return "it names no ticket";
  const ticket = p.slug.toUpperCase(), r = rowOf(store, ticket);
  if (!r || r.gone_at != null) return `${ticket} is no longer assigned to you, or is done or cancelled`;
  if (Number(r.by_other) !== 1) return `${ticket} is no longer known to be assigned by someone else`;
  if (!eligible(r, project, watching, { fresh: false })) return `${ticket}'s team ${r.team} is not watched by ${project} now`;
  if (covered(c(), ticket, { project, id: p.id })) return `${ticket} is covered by a squad, a unit or another proposal now`;
  return null;
}

/** The actions the rows ask for in this project: a withdraw per open proposal whose reason went, a propose per
 *  eligible uncovered ticket up to the cap (oldest seen first). */
export function linearActions(store: Store, project: string): Action[] {
  const watching = watchers(store), teams = watching.get(project) ?? [];
  const open = openLinear(store, project);
  if (!teams.length && !open.length) return [];
  let cov: Coverage | null = null;
  const c = () => (cov ??= coverage(store));
  const out: Action[] = [];
  for (const p of open) {
    const why = withdrawReason(store, project, p, watching, c);
    const ticket = ticketOfSlug(p.slug);
    if (why) out.push({ project, squad: null, member: null, subject: subjectOf(ticket ?? p.id), kind: "linear.withdraw",
      episode: p.id, payload: { ticket: ticket ?? "", id: p.id } });
  }
  if (!teams.length) return out;
  const marks = teams.map(() => "?").join(", ");
  const rows = store.db.query(`SELECT * FROM observed_tickets WHERE gone_at IS NULL AND source = ? AND by_other = 1 AND team IN (${marks}) ORDER BY first_seen_at, ticket`)
    .all(SOURCE, ...teams) as Observed[];
  const openSlugs = new Set(open.map((p) => p.slug));
  let room = PROJECT_PROPOSALS_OPEN_MAX - open.length;
  for (const r of rows) {
    if (room <= 0) break;
    const slug = r.ticket.toLowerCase();
    if (openSlugs.has(slug) || !eligible(r, project, watching) || covered(c(), r.ticket, { project })) continue;
    out.push({ project, squad: null, member: null, subject: subjectOf(r.ticket), kind: "linear.propose",
      episode: `after:${lastLinear(store, project, slug) ?? "none"}`, payload: { ticket: r.ticket } });
    room--;
  }
  return out;
}

export type Outcome = { done: string } | { dropped: string } | { wait: string };

/** File the ticket's proposal when it is still eligible, uncovered and under the cap (checked again now). */
export function proposeLinear(store: Store, project: string, ticket: string): Outcome {
  const r = rowOf(store, ticket), watching = watchers(store);
  if (!r || !eligible(r, project, watching)) return { dropped: `${ticket} is not a fresh ticket someone else assigned you in a team ${project} watches` };
  const slug = ticket.toLowerCase();
  const open = openLinear(store, project);
  if (open.some((p) => p.slug === slug)) return { dropped: `${ticket} has an open proposal` };
  if (covered(coverage(store), ticket, { project })) return { dropped: `${ticket} is covered` };
  if (open.length >= PROJECT_PROPOSALS_OPEN_MAX) return { wait: `${PROJECT_PROPOSALS_OPEN_MAX} Linear proposals already wait on the operator` };
  const f = fileProjectProposal(store, project, { framing: linearBrief(r), slug, type: "feature", autonomy: "checkpoints" }, LINEAR_FROM);
  if ("error" in f) return { dropped: f.error };
  store.event("linear_proposed", { project, payload: { ticket, id: f.id } });
  return { done: `proposed ${ticket} as ${f.id}` };
}

/** Withdraw the open proposal when its reason is still gone (checked again now). */
export function withdrawLinear(store: Store, project: string, id: string): Outcome {
  const p = projectProposal(store.db, project, id);
  if (!p || p.status !== "proposed" || p.from !== LINEAR_FROM) return { dropped: `proposal ${id} is not an open Linear proposal` };
  const why = withdrawReason(store, project, p, watchers(store), () => coverage(store));
  if (!why) return { dropped: `proposal ${id} still stands` };
  // The board is starting or dismissing it: try again later rather than drop the episode (the start may fail).
  const busy = proposalPending(store, project, id);
  if (busy) return { wait: `proposal ${id} is ${busy}` };
  const w = withdrawProjectProposal(store, project, id, why);
  if ("error" in w) return { dropped: w.error };
  store.event("linear_withdrawn", { project, payload: { ticket: ticketOfSlug(p.slug), id, why } });
  return { done: `withdrew ${id}: ${why}` };
}
