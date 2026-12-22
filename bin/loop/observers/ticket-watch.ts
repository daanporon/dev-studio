// ticket-watch.ts — the ticket watch (watch-ticket-mentions U3; it replaces linear-watch U1's Linear watch): one
// read per provider that some project's `ticket_watch` names (squad/ticket-watch-config.ts), through that provider's
// source (tracker/source.ts). Host scope: a read covers the union of the watching projects' scopes, and `want` is
// the union of their `ticket_watch_events`.
//
//   assigned   the open tickets assigned to the key's user, into observed_tickets (migration 0078) with who
//              assigned each one; squad/ticket-proposals.ts turns them into proposals
//   comments   new comments on the tickets live squads cover (squad/ticket-coverage.ts), and
//   mentions   new mentions of the key's user, both into observed_ticket_events (migration 0077) for the router
//
// A read runs every DS_LOOP_TICKET_S (600) seconds at most and never blocks a tick for more than a moment: a slow
// answer is applied on the tick it lands (the github.ts pattern). The schedule (next_at) and the failure streak live
// on one `episodes` row (project '', subject and kind `ticket-watch`), so both survive a loop restart.
//
// Assigned rows: one per ticket of a source, kept only for the teams of projects whose events have `assigned`. A
// ticket missing from the next complete answer (reassigned, closed, its team no longer watched) gets gone_at; it is
// cleared when the ticket comes back, and first_seen_at is kept through both. A read that fails, a later page
// included, changes no row. With nobody watching a source for `assigned`, every open row of it gets gone_at (so
// ticket-proposals withdraws its card); with nobody watching at all, no read runs and the key file is never opened.
//
// Who assigned it: the actor of the newest history entry that set the assignee to the viewer; with no such entry
// in a history read to its end, the ticket's creator (assigned at creation). When the history page holds no such
// entry and more history exists, the assigner is unknown: by_other 0, so no card and no withdraw. An entry with
// no actor (an automation) counts as someone else.
//
// Events: only what can be routed is stored. A comment, when its ticket is covered by a live squad of a project
// whose events have `comments`; a mention, when its ticket is covered by a squad of a project with `comments` or
// `mentions`, or its team is in the scope of a project with `mentions`. The key is the source's own id, so a re-read,
// the read overlap or a restart never adds a second row. Bodies are cut to 2 KB. Routed rows older than 30 days go.
//
// Cursor: its own `episodes` row (project '', subject `ticket-watch`, kind `ticket-watch-cursor`), `result.since` per
// source in epoch seconds, apart from the streak row whose `result` the failure path rewrites. The first read that
// wants events sets `since` to its start (no backfill), before it asks; each good read moves it to its start minus
// 120 s of overlap, never back. A failed read keeps it. A source no project wants events from loses its cursor (the
// row goes when none is left), so turning events on later starts at that moment again.
//
// Failures: the third failed read in a row raises a "Ticket watch failed" card on every project watching a source
// that failed; the next good read resolves those cards and closes the episode (the shape of github.ts's
// reportReadFailures). The key never reaches a row, an event or a card (linear.ts's readKey errors name only the
// file). The old Linear watch's `linear-watch` episodes row is retired on the first run: an open "Linear watch
// failed" card it raised is resolved, then the row is deleted.
import { alert, resolveAlert } from "../core/actuator.ts";
import { errOf, type Out } from "../io/orca.ts";
import type { Observer, TickCtx } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";
import { envInt } from "../core/tick.ts";
import { watchConfig, type WatchEvent } from "../squad/ticket-watch-config.ts";
import { coveredTickets } from "../squad/ticket-coverage.ts";
import type { LinearOpts } from "../../tracker/linear.ts";
import { sourceFor, type AssignedTicket, type ReadResult, type TicketEvent, type TicketSource } from "../../tracker/source.ts";

export const KIND = "ticket-watch";
export const EPISODE = { project: "", subject: KIND, kind: KIND };
export const CURSOR = { project: "", subject: KIND, kind: "ticket-watch-cursor" };
// The Linear watch's row and card kind (linear-watch U1), retired on the first run.
export const OLD = { project: "", subject: "linear-watch", kind: "linear-watch" };
const FAILS_TO_ALERT = 3;
const DESCRIPTION_MAX = 8192;
export const BODY_MAX = 2048;
export const OVERLAP_S = 120;
const KEEP_ROUTED_S = 30 * 86400;
const interval = () => envInt("DS_LOOP_TICKET_S", 600);

export type Assigner = { by: string | null; at: number | null; byOther: boolean };

/** Who assigned the ticket to the viewer, and when (see the header). */
export function assignerOf(i: AssignedTicket, viewer: string): Assigner {
  const set = i.history.find((h) => h.to === viewer);
  if (set) return { by: set.actor?.name || null, at: set.at, byOther: set.actor?.id !== viewer };
  if (!i.historyComplete) return { by: null, at: null, byOther: false };
  return { by: i.creator?.name || null, at: i.createdAt, byOther: i.creator?.id !== viewer };
}

/** At most `max` bytes of UTF-8, never a broken character. */
export function cutBytes(s: string, max = DESCRIPTION_MAX): string {
  const b = Buffer.from(s, "utf8");
  if (b.length <= max) return s;
  return new TextDecoder().decode(b.subarray(0, max)).replace(/�+$/, "");
}

/** What one source's read asks for and which projects it serves, from every project's settings. */
export type Plan = {
  source: string;
  projects: string[];                    // every project watching this source (their cards on a failure)
  want: Set<WatchEvent>;
  scope: string[];                       // the union of the watching projects' scopes
  assignedScope: Set<string>;            // the scope items of projects whose events have `assigned`
  mentionScope: Set<string>;             // the scope items of projects whose events have `mentions`
  commentProjects: string[];             // the projects whose events have `comments`
  mentionProjects: string[];             // the projects whose events have `comments` or `mentions`
  commentTickets: Set<string>;           // tickets covered by live squads of commentProjects (filled by cover())
  mentionTickets: Set<string>;           // tickets covered by live squads of mentionProjects (filled by cover())
};

/** One plan per source some project watches, by source name, sorted; coverage is left empty (cover() fills it, only
 *  when a read starts: it reads every squad and unit). */
export function plans(store: Store): Plan[] {
  const by = new Map<string, { projects: string[]; want: Set<WatchEvent>; scope: Set<string>; assigned: Set<string>; mentions: Set<string>;
    comment: string[]; mention: string[] }>();
  for (const [project, c] of watchConfig(store)) {
    for (const [source, scope] of c.sources) {
      const p = by.get(source) ?? { projects: [], want: new Set<WatchEvent>(), scope: new Set<string>(), assigned: new Set<string>(),
        mentions: new Set<string>(), comment: [], mention: [] };
      by.set(source, p);
      p.projects.push(project);
      for (const e of c.events) p.want.add(e);
      for (const s of scope) p.scope.add(s);
      if (c.events.has("assigned")) for (const s of scope) p.assigned.add(s);
      if (c.events.has("mentions")) for (const s of scope) p.mentions.add(s);
      if (c.events.has("comments")) p.comment.push(project);
      if (c.events.has("comments") || c.events.has("mentions")) p.mention.push(project);
    }
  }
  return [...by.keys()].sort().map((source) => {
    const p = by.get(source)!;
    return { source, projects: p.projects, want: p.want, scope: [...p.scope].sort(), assignedScope: p.assigned, mentionScope: p.mentions,
      commentProjects: p.comment, mentionProjects: p.mention, commentTickets: new Set<string>(), mentionTickets: new Set<string>() };
  });
}

/** The plan with the tickets live squads cover now. */
export function cover(store: Store, p: Plan): Plan {
  return { ...p, commentTickets: new Set(coveredTickets(store, p.commentProjects)), mentionTickets: new Set(coveredTickets(store, p.mentionProjects)) };
}

const wantsEvents = (p: Plan) => p.want.has("comments") || p.want.has("mentions");

// --- the cursor ---------------------------------------------------------------------------------------------------

function cursors(store: Store): Record<string, number> {
  try {
    const j = JSON.parse(String(store.get("episodes", CURSOR)?.result ?? "")).since;
    return j && typeof j === "object" ? Object.fromEntries(Object.entries(j).filter(([, v]) => Number.isFinite(v)).map(([k, v]) => [k, Number(v)])) : {};
  } catch { return {}; }
}
function setCursors(store: Store, since: Record<string, number>, at: number): void {
  if (!Object.keys(since).length) {
    store.db.run("DELETE FROM episodes WHERE project = ? AND subject = ? AND kind = ?", [CURSOR.project, CURSOR.subject, CURSOR.kind]);
    return;
  }
  store.upsert("episodes", CURSOR, { state: "open", result: JSON.stringify({ since }), source: "loop", observed_at: at });
}
/** The cursor of each source that wants events, the ones that do not dropped (the row goes when none is left). */
function keepCursors(store: Store, wanting: Set<string>, at: number): Record<string, number> {
  const all = cursors(store), kept = Object.fromEntries(Object.entries(all).filter(([s]) => wanting.has(s)));
  if (Object.keys(kept).length !== Object.keys(all).length || (!Object.keys(kept).length && store.get("episodes", CURSOR)))
    setCursors(store, kept, at);
  return kept;
}

// --- applying a good read -----------------------------------------------------------------------------------------

/** A complete assigned answer into observed_tickets: every ticket upserted, every open row of the source it lacks
 *  marked gone. Only the teams of projects that want `assigned` are kept. */
function applyAssigned(store: Store, source: string, viewer: string, issues: AssignedTicket[], scope: Set<string>, at: number): void {
  store.tx(() => {
    const seen = new Set<string>();
    for (const i of issues) {
      if (!i.ticket || seen.has(i.ticket) || !scope.has(i.team.toUpperCase())) continue;
      seen.add(i.ticket);
      const a = assignerOf(i, viewer), old = store.get("observed_tickets", { source, ticket: i.ticket });
      store.upsert("observed_tickets", { source, ticket: i.ticket }, { team: i.team, title: i.title, url: i.url || null,
        description: cutBytes(i.description), priority: i.priority == null ? null : Math.round(i.priority), state: i.state,
        state_type: i.stateType, assigned_by: a.by, assigned_at: a.at, by_other: a.byOther ? 1 : 0,
        first_seen_at: old?.first_seen_at ?? at, seen_at: at, gone_at: null, observed_at: at });
    }
    for (const { ticket } of store.db.query("SELECT ticket FROM observed_tickets WHERE source = ? AND gone_at IS NULL").all(source) as { ticket: string }[])
      if (!seen.has(ticket)) store.db.run("UPDATE observed_tickets SET gone_at = ?, observed_at = ? WHERE source = ? AND ticket = ?", [at, at, source, ticket]);
  });
}

/** True when the event can reach someone (see the header). */
export function routable(p: Plan, e: TicketEvent): boolean {
  const t = e.ticket.toUpperCase();
  if (e.kind === "comment") return p.commentTickets.has(t);
  return p.mentionTickets.has(t) || p.mentionScope.has(e.team.toUpperCase());
}

/** The routable events of a good read into observed_ticket_events, each once (a row already there is kept). */
function applyEvents(store: Store, p: Plan, events: TicketEvent[], at: number): void {
  store.tx(() => {
    for (const e of events) {
      if (!e.id || !routable(p, e)) continue;
      store.db.run(`INSERT OR IGNORE INTO observed_ticket_events (source, id, ticket, team, title, url, kind, author, at, body, seen_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [p.source, e.id, e.ticket, e.team, e.title, e.url || null, e.kind, e.author, e.at,
        cutBytes(e.body, BODY_MAX), at]);
    }
  });
}

/** Nobody watches a source for `assigned` now: every open row of it gets gone_at. */
function markGone(store: Store, keep: string[], at: number): void {
  const marks = keep.map(() => "?").join(", ");
  store.db.run(`UPDATE observed_tickets SET gone_at = ?, observed_at = ? WHERE gone_at IS NULL${keep.length ? ` AND source NOT IN (${marks})` : ""}`, [at, at, ...keep]);
}

// --- failures -----------------------------------------------------------------------------------------------------

const episode = (store: Store): Row | null => store.get("episodes", EPISODE);
const isOpen = (r: Row | null) => r?.state === "failing" || r?.state === "alerted";
type Streak = { error: string; projects: string[] };
const streakOf = (r: Row | null): Streak => {
  try { const j = JSON.parse(String(r?.result ?? "")); return { error: String(j.error ?? ""), projects: Array.isArray(j.projects) ? j.projects.map(String) : [] }; }
  catch { return { error: "", projects: [] }; }
};

function alertsFailed(store: Store, project: string, o: Out): boolean {
  if (o.code === 0) return false;
  store.event("plugin_error", { project, payload: { plugin: KIND, error: errOf(o, "alerts.sh") } });
  return true;
}

function cardText(error: string, fails: number): string {
  const key = /Linear API key file/.test(error) ? ' Put the API key there, readable only by you (chmod 600): docs/USAGE.md, "Tickets in Linear".' : "";
  return `The ticket watch failed ${fails} reads in a row: ${error}.${key} Tickets assigned to you keep the state they last read, a new one gets no card, and new comments and mentions wait until a read works. This clears on the next good read.`;
}

/** A good read (or nobody watching): resolve the cards the streak raised and close the episode. */
async function recover(store: Store, at: number): Promise<void> {
  const r = episode(store);
  if (!isOpen(r)) return;
  const s = streakOf(r), started = String(r!.started_at);
  if (r!.state === "alerted") {
    let failed = false;
    for (const p of s.projects) failed = alertsFailed(store, p, await resolveAlert(store, p, KIND, started)) || failed;
    if (failed) return;   // tried again on the next good read
  }
  store.upsert("episodes", EPISODE, { state: "closed", ended_at: at, count: 0, observed_at: at });
  store.event("ticket_watch_recovered", { payload: { fails: Number(r!.count ?? 0), failing_s: at - Number(r!.started_at ?? at) } });
}

async function failed(store: Store, error: string, projects: string[], at: number): Promise<void> {
  const r = episode(store), open = isOpen(r);
  const fails = (open ? Number(r!.count ?? 0) : 0) + 1, started = open ? Number(r!.started_at) : at;
  const prev = open ? streakOf(r) : { error: "", projects: [] };
  store.upsert("episodes", EPISODE, { started_at: started, ended_at: null, count: fails, state: open ? r!.state : "failing",
    result: JSON.stringify({ error, projects: prev.projects }), source: "loop", observed_at: at });
  store.event("ticket_watch_failed", { payload: { error, fails } });
  if (fails < FAILS_TO_ALERT || r?.state === "alerted") return;
  const raised: string[] = [];
  for (const p of projects) {
    const o = await alert(store, p, KIND, String(started), cardText(error, fails), { title: "Ticket watch failed", fields: { kind: "ticket_watch_failed" } });
    if (!alertsFailed(store, p, o)) raised.push(p);
  }
  if (!raised.length) return;   // tried again on the next failed read
  store.upsert("episodes", EPISODE, { state: "alerted", result: JSON.stringify({ error, projects: raised }), observed_at: at });
  store.event("ticket_watch_alerted", { payload: { error, fails, projects: raised } });
}

/** The Linear watch's episodes row: an open card it raised is resolved (its own kind and started time), then the
 *  row goes. A card that cannot be resolved now keeps the row for the next tick. */
async function retireOld(store: Store): Promise<void> {
  const r = store.get("episodes", OLD);
  if (!r) return;
  if (r.state === "alerted") {
    let failed = false;
    for (const p of streakOf(r).projects) failed = alertsFailed(store, p, await resolveAlert(store, p, OLD.kind, String(r.started_at))) || failed;
    if (failed) return;
  }
  store.db.run("DELETE FROM episodes WHERE project = ? AND subject = ? AND kind = ?", [OLD.project, OLD.subject, OLD.kind]);
}

// --- the observer -------------------------------------------------------------------------------------------------

type Opts = { linear?: LinearOpts; source?: (provider: string) => TicketSource | null; budgetMs?: number };

export function ticketWatchObserver(opts: Opts = {}): Observer {
  const budget = opts.budgetMs ?? 1500;
  const source = opts.source ?? ((provider: string) => sourceFor(provider, opts.linear));
  type Read = { plan: Plan; since: number; read?: ReadResult };
  type Flight = { started: number; reads: Read[]; done: boolean };
  let flight = null as Flight | null;

  const settle = async (store: Store, at: number) => {
    const f = flight!;
    flight = null;
    const bad: Read[] = [];
    const since = cursors(store);
    for (const r of f.reads) {
      const read: ReadResult = r.read ?? { ok: false, error: `the ${r.plan.source} read ended without an answer` };
      if (!read.ok) { bad.push({ ...r, read }); continue; }
      if (r.plan.want.has("assigned") && read.assigned) applyAssigned(store, r.plan.source, read.viewer?.id ?? "", read.assigned, r.plan.assignedScope, at);
      if (wantsEvents(r.plan)) {
        applyEvents(store, r.plan, read.events.filter((e) => e.at > r.since), at);   // what a source sends past `since` too
        if (r.plan.source in since) since[r.plan.source] = Math.max(since[r.plan.source], f.started - OVERLAP_S);
      }
    }
    // A source whose events were turned off while the read was in flight has no cursor left: none is added back.
    if (f.reads.some((r) => r.read?.ok && wantsEvents(r.plan))) setCursors(store, since, at);
    store.db.run("DELETE FROM observed_ticket_events WHERE routed_at IS NOT NULL AND routed_at < ?", [at - KEEP_ROUTED_S]);
    if (!bad.length) return recover(store, at);
    const error = bad.map((r) => (f.reads.length > 1 ? `${r.plan.source}: ` : "") + (r.read as { error: string }).error).join("; ");
    await failed(store, error, [...new Set(bad.flatMap((r) => r.plan.projects))].sort(), at);
  };

  return {
    name: KIND,
    scope: "host",
    async run(ctx: TickCtx) {
      const { store, now } = ctx;
      if (flight && !flight.done) return;
      if (flight) return settle(store, now);
      await retireOld(store);
      const all = plans(store);
      markGone(store, all.filter((p) => p.want.has("assigned")).map((p) => p.source), now);
      const since = keepCursors(store, new Set(all.filter(wantsEvents).map((p) => p.source)), now);
      if (!all.length) return recover(store, now);
      if (Number(episode(store)?.next_at ?? 0) > now) return;
      store.upsert("episodes", EPISODE, { next_at: now + interval(), source: "loop", observed_at: now });
      // The first read that wants a source's events starts its cursor now, before it asks: no backfill, and a
      // failure keeps that start.
      const fresh = all.filter((p) => wantsEvents(p) && !(p.source in since));
      if (fresh.length) { for (const p of fresh) since[p.source] = now; setCursors(store, since, now); }
      const f: Flight = { started: now, reads: all.map((plan) => ({ plan: wantsEvents(plan) ? cover(store, plan) : plan, since: since[plan.source] ?? now })), done: false };
      flight = f;
      const p = Promise.all(f.reads.map(async (r) => {
        const src = source(r.plan.source);
        if (!src) { r.read = { ok: false, error: `no ticket source serves '${r.plan.source}'` }; return; }
        const tickets = r.plan.want.has("comments") ? [...r.plan.commentTickets].sort() : [];
        try { r.read = await src.read({ scope: r.plan.scope, tickets, since: r.since, want: r.plan.want }); }
        catch (e) { r.read = { ok: false, error: String((e as Error)?.message ?? e) }; }
      })).finally(() => { f.done = true; });
      await Promise.race([p, Bun.sleep(budget)]);
      if (f.done) await settle(store, now);
    },
  };
}

export default ticketWatchObserver();
