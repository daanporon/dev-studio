// ticket-coverage.ts — which live squads work on a ticket (watch-ticket-mentions U2), for the ticket watch: the
// observer reads comments only on covered tickets, and the router sends a comment to each covering squad.
//   coveringSquads(store, ticket)     every live squad covering the ticket, across projects
//   coveredTickets(store, projects)   the union of tickets the live squads of those projects cover
//
// A squad is live unless its status is gone, closed or archived (a suspended squad still counts: its messages
// wait). It covers a ticket when one of its units' ticketOf is the ticket, its topic is the ticket's lower-case
// id, or its framing names it as a whole token (namesTicket: PRD-1 is not named by PRD-12). Unlike the proposals'
// coverage(), proposals and closed squads do not count: this is who should hear about the ticket now.
// Framing tokens shaped like a ticket that are none (APPROVE-409) are covered too; the source drops what it
// does not know. Both functions read the same per-squad set, so they always agree.
import type { Row, Store } from "../core/store.ts";
import { ticketOf } from "../../tracker/tracker.ts";
import { namesTicket } from "./ticket-proposals.ts";

export type Covering = { project: string; squad: string };

// A ticket id as a team key (letters, then letters or digits) and a number, no letter or digit before it.
const TOKEN = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]*-[0-9]+)(?![0-9])/g;
const TOPIC = /^[a-z][a-z0-9]*-[0-9]+$/;
const ENDED = "('gone', 'closed', 'archived')";

/** The tickets one squad covers, upper case. */
function squadTickets(squad: Row, units: Row[]): Set<string> {
  const out = new Set<string>();
  for (const u of units) { const t = ticketOf(u); if (t) out.add(t); }
  const topic = String(squad.topic ?? "");
  if (TOPIC.test(topic)) out.add(topic.toUpperCase());
  const framing = typeof squad.framing === "string" ? squad.framing : "";
  for (const m of framing.matchAll(TOKEN)) if (namesTicket(framing, m[1])) out.add(m[1].toUpperCase());
  return out;
}

/** Each live squad (of `projects`, or of every project) with the tickets it covers. */
function liveSquads(store: Store, projects?: string[]): { project: string; squad: string; tickets: Set<string> }[] {
  const only = projects ? ` AND s.project IN (${projects.map(() => "?").join(", ") || "NULL"})` : "";
  const args = projects ?? [];
  const squads = store.db.query(`SELECT s.project, s.topic, s.framing FROM squads s WHERE COALESCE(s.status, '') NOT IN ${ENDED}${only} ORDER BY s.project, s.topic`)
    .all(...args) as Row[];
  const units = new Map<string, Row[]>();
  for (const u of store.db.query(`SELECT u.project, u.squad, u.doc FROM units u JOIN squads s ON s.project = u.project AND s.topic = u.squad
      WHERE u.doc IS NOT NULL AND COALESCE(s.status, '') NOT IN ${ENDED}${only}`).all(...args) as Row[]) {
    const k = `${u.project}\0${u.squad}`;
    units.set(k, [...(units.get(k) ?? []), u]);
  }
  return squads.map((s) => ({ project: String(s.project), squad: String(s.topic), tickets: squadTickets(s, units.get(`${s.project}\0${s.topic}`) ?? []) }));
}

/** Every live squad covering `ticket`, across all projects, by project then topic. */
export function coveringSquads(store: Store, ticket: string): Covering[] {
  const id = ticket.trim().toUpperCase();
  return liveSquads(store).filter((s) => s.tickets.has(id)).map(({ project, squad }) => ({ project, squad }));
}

/** The tickets the live squads of `projects` cover, upper case and sorted. */
export function coveredTickets(store: Store, projects: Iterable<string>): string[] {
  const list = [...new Set(projects)];
  if (!list.length) return [];
  const out = new Set<string>();
  for (const s of liveSquads(store, list)) for (const t of s.tickets) out.add(t);
  return [...out].sort();
}
