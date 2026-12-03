// tracker/tracker.ts — the issue-tracker adapter (linear-tracker U4), like bin/backend/ for terminals: the
// loop moves a unit's ticket through one small interface, and the project's `tracker` setting (none|linear,
// default none) picks the implementation. `none`, or a unit with no ticket, makes no call at all.
//   start(ticket, assignee)  assign the ticket and move it to its team's started state (a no-op when it already is)
//   comment(ticket, body)    post one comment
// A call never throws: it answers ok, or an error the loop shows on one board card. The API key never
// leaves the adapter (linear.ts reads it from a host file outside the repo and loop.db).
import type { Row, Store } from "../loop/core/store.ts";
import { limit } from "../loop/settings/limits.ts";
import { linear } from "./linear.ts";

export type TrackerResult = { ok: true; note?: string } | { ok: false; error: string };
export type Tracker = {
  name: string;
  start(ticket: string, assignee: string | null): Promise<TrackerResult>;
  comment(ticket: string, body: string): Promise<TrackerResult>;
};
/** The project's tracker, or null for `tracker none`. A test hands the actuator its own (LoopActuator opts.tracker). */
export type TrackerFor = (store: Store, project: string) => Tracker | null;

export const TRACKERS = ["none", "linear"] as const;

/** The project's `tracker` setting: linear, else none. */
export function trackerName(store: Store, project: string): string {
  return limit(store, project, "tracker") === "linear" ? "linear" : "none";
}
export const trackerFor: TrackerFor = (store, project) => (trackerName(store, project) === "linear" ? linear() : null);

/** `tracker_assignee`: who a started ticket is assigned to (a Linear email or display name); null = the API key's own user. */
export function assigneeOf(store: Store, project: string): string | null {
  const v = limit(store, project, "tracker_assignee");
  return v && v !== "-" ? v : null;
}

// A tracker key: letters, then digits after a dash (PRD-12). A bare number is a GitHub-style id no adapter here reads.
const KEY = "[A-Za-z][A-Za-z0-9_]*-[0-9]+";
const LEADING = new RegExp(`^\\s*\\[(${KEY})\\]`);
const TRAILING = new RegExp(`\\[(${KEY})\\]\\s*$`);
const LINK = new RegExp(`/issue/(${KEY})(?:/|$)`);

/** The unit's ticket: its title's leading or trailing [ID], else the first Link: URL that names one (/issue/<ID>). */
export function ticketOf(u: Row | null): string | null {
  if (!u) return null;
  let doc: { title?: unknown; links?: unknown } = {};
  try { doc = JSON.parse(String(u.doc ?? "{}")) ?? {}; } catch { /* no doc: no ticket */ }
  const title = typeof doc.title === "string" ? doc.title : "";
  const fromTitle = (LEADING.exec(title) ?? TRAILING.exec(title))?.[1];
  if (fromTitle) return fromTitle.toUpperCase();
  for (const l of Array.isArray(doc.links) ? doc.links : []) {
    let path = "";
    try { path = new URL(String(l)).pathname; } catch { continue; }
    const id = LINK.exec(path)?.[1];
    if (id) return id.toUpperCase();
  }
  return null;
}
