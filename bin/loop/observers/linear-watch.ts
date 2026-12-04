// linear-watch.ts — the Linear watch (linear-watch U1): the open Linear tickets assigned to the API key's user
// (Linear's `viewer`, not tracker_assignee) in the teams any project's `linear_watch` names, into observed_linear
// (migration 0074), with who assigned each one. Host scope: one read covers the union of every project's teams.
//
// A read runs every DS_LOOP_LINEAR_S (600) seconds at most, through tracker/linear.ts's assigned() (its key file,
// gql and timeout), and never blocks a tick for more than a moment: a slow answer is applied on the tick it lands
// (the github.ts pattern). The schedule (next_at) and the failure streak live on one `episodes` row (project '',
// subject and kind `linear-watch`), so both survive a loop restart.
//
// Rows: one per ticket. A ticket missing from the next complete answer (reassigned, closed, its team no longer
// watched) gets gone_at; it is cleared when the ticket comes back, and first_seen_at is kept through both. A read
// that fails, a later page included, changes no row. With no project watching, no read runs and the key file is
// never opened, and every row without gone_at gets one (so linear-proposals withdraws its card).
//
// Who assigned it: the actor of the newest history entry that set the assignee to the viewer; with no such entry
// in a history read to its end, the ticket's creator (assigned at creation). When the history page holds no such
// entry and more history exists, the assigner is unknown: by_other 0, so no card and no withdraw. An entry with
// no actor (a Linear automation) counts as someone else.
//
// Failures: the third failed read in a row raises a "Linear watch failed" card on every watching project; the next
// good read resolves those cards and closes the episode (the shape of github.ts's reportReadFailures). The key
// never reaches a row, an event or a card (linear.ts's readKey errors name only the file).
import { alert, resolveAlert } from "../core/actuator.ts";
import { errOf, type Out } from "../io/orca.ts";
import type { Observer, TickCtx } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";
import { envInt } from "../core/tick.ts";
import { limitLine } from "../settings/limits.ts";
import { isTestProject } from "../settings/projects.ts";
import { linear, type AssignedRead, type LinearOpts, type WatchedIssue } from "../../tracker/linear.ts";

export const KIND = "linear-watch";
export const EPISODE = { project: "", subject: KIND, kind: KIND };
export const FAILS_TO_ALERT = 3;
export const DESCRIPTION_MAX = 8192;
export const interval = () => envInt("DS_LOOP_LINEAR_S", 600);

// A Linear team key: letters first, then letters and digits (PRD, OPS2).
export const TEAM_KEY = /^[A-Za-z][A-Za-z0-9]*$/;

/** The team keys of one `linear_watch` value, upper case; none for `-` or unset. */
export function parseTeams(v: string | null): string[] {
  if (!v || v.trim() === "-") return [];
  return [...new Set(v.split(",").map((t) => t.trim().toUpperCase()).filter((t) => TEAM_KEY.test(t)))];
}

/** The projects that watch a Linear team, with their teams, by label. */
export function watchers(store: Store): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const { label } of store.db.query("SELECT label FROM projects ORDER BY label").all() as { label: string }[]) {
    if (isTestProject(label)) continue;
    const teams = parseTeams(limitLine(store, label, "linear_watch"));
    if (teams.length) out.set(label, teams);
  }
  return out;
}

export type Assigner = { by: string | null; at: number | null; byOther: boolean };

/** Who assigned the ticket to the viewer, and when (see the header). */
export function assignerOf(i: WatchedIssue, viewer: string): Assigner {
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

/** A complete answer into observed_linear: every ticket upserted, every open row it lacks marked gone. */
export function applyRead(store: Store, read: Extract<AssignedRead, { ok: true }>, at: number): void {
  store.tx(() => {
    const seen = new Set<string>();
    for (const i of read.issues) {
      if (!i.ticket || seen.has(i.ticket)) continue;
      seen.add(i.ticket);
      const a = assignerOf(i, read.viewer.id), old = store.get("observed_linear", { ticket: i.ticket });
      store.upsert("observed_linear", { ticket: i.ticket }, { team: i.team, title: i.title, url: i.url || null,
        description: cutBytes(i.description), priority: i.priority == null ? null : Math.round(i.priority), state: i.state,
        state_type: i.stateType, assigned_by: a.by, assigned_at: a.at, by_other: a.byOther ? 1 : 0,
        first_seen_at: old?.first_seen_at ?? at, seen_at: at, gone_at: null, observed_at: at });
    }
    for (const { ticket } of store.db.query("SELECT ticket FROM observed_linear WHERE gone_at IS NULL").all() as { ticket: string }[])
      if (!seen.has(ticket)) store.db.run("UPDATE observed_linear SET gone_at = ?, observed_at = ? WHERE ticket = ?", [at, at, ticket]);
  });
}

/** Nobody watches: every open row gets gone_at. */
export function markAllGone(store: Store, at: number): void {
  store.db.run("UPDATE observed_linear SET gone_at = ?, observed_at = ? WHERE gone_at IS NULL", [at, at]);
}

const episode = (store: Store): Row | null => store.get("episodes", EPISODE);
const isOpen = (r: Row | null) => r?.state === "failing" || r?.state === "alerted";
type Streak = { error: string; projects: string[] };
const streakOf = (r: Row | null): Streak => {
  try { const j = JSON.parse(String(r?.result ?? "")); return { error: String(j.error ?? ""), projects: Array.isArray(j.projects) ? j.projects.map(String) : [] }; }
  catch { return { error: "", projects: [] }; }
};
const cardSubject = KIND;

function alertsFailed(store: Store, project: string, o: Out): boolean {
  if (o.code === 0) return false;
  store.event("plugin_error", { project, payload: { plugin: KIND, error: errOf(o, "alerts.sh") } });
  return true;
}

export function cardText(error: string, fails: number): string {
  const key = /Linear API key file/.test(error) ? ' Put the API key there, readable only by you (chmod 600): docs/USAGE.md, "Tickets in Linear".' : "";
  return `The Linear watch failed ${fails} reads in a row: ${error}.${key} Tickets assigned to you keep the state they last read, and a new one gets no card until a read works. This clears on the next good read.`;
}

/** A good read (or nobody watching): resolve the cards the streak raised and close the episode. */
async function recover(store: Store, at: number): Promise<void> {
  const r = episode(store);
  if (!isOpen(r)) return;
  const s = streakOf(r), started = String(r!.started_at);
  if (r!.state === "alerted") {
    let failed = false;
    for (const p of s.projects) failed = alertsFailed(store, p, await resolveAlert(store, p, cardSubject, started)) || failed;
    if (failed) return;   // tried again on the next good read
  }
  store.upsert("episodes", EPISODE, { state: "closed", ended_at: at, count: 0, observed_at: at });
  store.event("linear_watch_recovered", { payload: { fails: Number(r!.count ?? 0), failing_s: at - Number(r!.started_at ?? at) } });
}

async function failed(store: Store, error: string, projects: string[], at: number): Promise<void> {
  const r = episode(store), open = isOpen(r);
  const fails = (open ? Number(r!.count ?? 0) : 0) + 1, started = open ? Number(r!.started_at) : at;
  const prev = open ? streakOf(r) : { error: "", projects: [] };
  store.upsert("episodes", EPISODE, { started_at: started, ended_at: null, count: fails, state: open ? r!.state : "failing",
    result: JSON.stringify({ error, projects: prev.projects }), source: "loop", observed_at: at });
  store.event("linear_watch_failed", { payload: { error, fails } });
  if (fails < FAILS_TO_ALERT || r?.state === "alerted") return;
  const raised: string[] = [];
  for (const p of projects) {
    const o = await alert(store, p, cardSubject, String(started), cardText(error, fails), { title: "Linear watch failed" });
    if (!alertsFailed(store, p, o)) raised.push(p);
  }
  if (!raised.length) return;   // tried again on the next failed read
  store.upsert("episodes", EPISODE, { state: "alerted", result: JSON.stringify({ error, projects: raised }), observed_at: at });
  store.event("linear_watch_alerted", { payload: { error, fails, projects: raised } });
}

type Opts = { linear?: LinearOpts; budgetMs?: number };

export function linearWatchObserver(opts: Opts = {}): Observer {
  const budget = opts.budgetMs ?? 1500;
  type Flight = { teams: string[]; projects: string[]; done: boolean; read?: AssignedRead };
  let flight = null as Flight | null;

  const settle = async (store: Store, at: number) => {
    const f = flight!;
    flight = null;
    const read: AssignedRead = f.read ?? { ok: false, error: "the Linear read ended without an answer" };
    if (read.ok) {
      applyRead(store, read, at);
      await recover(store, at);
    } else await failed(store, read.error, f.projects, at);
  };

  return {
    name: KIND,
    scope: "host",
    async run(ctx: TickCtx) {
      const { store, now } = ctx;
      if (flight && !flight.done) return;
      if (flight) return settle(store, now);
      const w = watchers(store);
      if (!w.size) {
        markAllGone(store, now);
        await recover(store, now);
        return;
      }
      if (Number(episode(store)?.next_at ?? 0) > now) return;
      store.upsert("episodes", EPISODE, { next_at: now + interval(), source: "loop", observed_at: now });
      const teams = [...new Set([...w.values()].flat())].sort();
      const f: Flight = { teams, projects: [...w.keys()], done: false };
      flight = f;
      const p = linear(opts.linear).assigned(teams).then((r) => { f.read = r; }, (e) => { f.read = { ok: false, error: String((e as Error)?.message ?? e) }; })
        .finally(() => { f.done = true; });
      await Promise.race([p, Bun.sleep(budget)]);
      if (f.done) await settle(store, now);
    },
  };
}

export default linearWatchObserver();
