// ticket-watch-config.ts — the ticket watch's two project settings (ticket-watch U1), read the same way by
// every part of the watch:
//
//   ticket_watch          where to read: space-separated `<provider>:<scope>` entries (`linear:PRD,OPS`), or - (off)
//   ticket_watch_events   what reaches agents: a comma list of assigned, comments, mentions (unset: assigned)
//
//   watchConfig(store)                 per watching project (test projects skipped): { sources, events }
//   watching(store, provider, event)   the scopes of `provider` per project whose events have `event`
//   parseWatch(v) / parseEvents(v)     one value, lenient (a bad entry is skipped)
//   ticketWatchProblem(v) / ticketWatchEventsProblem(v)   why a value is refused, for limitValueProblem
//   retireLinearWatch(rows)            an old export's `linear_watch` row as migration 0076 rewrites it
//   WATCH_HINT / EVENTS_HINT           the hints of the two values (the board draws events as checkboxes)
//
// A provider names its scope's shape here; adding one (GitHub) is one PROVIDERS entry plus its source adapter.
import type { FactRow, Store } from "../core/store.ts";
import { limitLine } from "../settings/limits.ts";
import { isTestProject } from "../settings/projects.ts";

export const WATCH_EVENTS = ["assigned", "comments", "mentions"] as const;
export type WatchEvent = (typeof WATCH_EVENTS)[number];
export type WatchConfig = { sources: Map<string, string[]>; events: Set<WatchEvent> };

// A Linear team key: letters first, then letters and digits (PRD, OPS2).
const TEAM_KEY = /^[A-Za-z][A-Za-z0-9]*$/;

// Each provider's scope: its items, normalised, or null when the scope is not of its shape.
const PROVIDERS: Record<string, { items: (scope: string) => string[] | null; shape: string }> = {
  linear: {
    items: (s) => { const t = s.split(","); return t.every((k) => TEAM_KEY.test(k)) ? t.map((k) => k.toUpperCase()) : null; },
    shape: "comma-separated Linear team keys such as PRD or PRD,OPS",
  },
};
export const WATCH_PROVIDERS = Object.keys(PROVIDERS);

// The hints in `limits.sh show --json` and, for ticket_watch, on the board's text field (no allowed values: a list).
export const WATCH_HINT = "linear:PRD,OPS, space-separated per provider, or -";
export const EVENTS_HINT = "assigned, comments, mentions, comma-separated";

const entries = (v: string): string[] => v.trim().split(/\s+/).filter(Boolean);
// An entry's provider name, its PROVIDERS entry (an own key only, so `constructor:X` is unknown), and its scope.
function split(e: string): { name: string; p: (typeof PROVIDERS)[string] | undefined; scope: string } {
  const at = e.indexOf(":"), name = at < 0 ? "" : e.slice(0, at);
  return { name, p: at < 0 || !Object.hasOwn(PROVIDERS, name) ? undefined : PROVIDERS[name], scope: e.slice(at + 1) };
}
const isEvent = (e: string): e is WatchEvent => (WATCH_EVENTS as readonly string[]).includes(e);

/** Why a `ticket_watch` value is refused; "" when it is valid. */
export function ticketWatchProblem(v: string): string {
  if (v.trim() === "-") return "";
  const all = entries(v);
  if (!all.length) return "ticket_watch must be space-separated <provider>:<scope> entries such as linear:PRD,OPS, or -";
  for (const e of all) {
    const { name, p, scope } = split(e);
    if (!e.includes(":")) return `ticket_watch entries are <provider>:<scope>, such as linear:${e} (got '${e}')`;
    if (!p) return `ticket_watch: unknown provider '${name}' in '${e}' (one of: ${WATCH_PROVIDERS.join(", ")}; an entry is <provider>:<scope>, such as linear:PRD,OPS)`;
    if (!p.items(scope)) return `ticket_watch: the ${name} scope must be ${p.shape} (got '${e}')`;
  }
  return "";
}

/** Why a `ticket_watch_events` value is refused; "" when it is valid. */
export function ticketWatchEventsProblem(v: string): string {
  const all = v.trim().split(",");
  if (!v.trim() || all.some((e) => !isEvent(e)))
    return `ticket_watch_events must be comma-separated events from ${WATCH_EVENTS.join(", ")} (got '${v}')`;
  return "";
}

/** One `ticket_watch` value as provider → scope items (merged per provider, in order, no repeats); none for `-`,
 *  unset, or an entry of an unknown provider or a bad scope. */
export function parseWatch(v: string | null): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!v || v.trim() === "-") return out;
  for (const e of entries(v)) {
    const { name, p, scope } = split(e), items = p?.items(scope);
    if (items) out.set(name, [...new Set([...(out.get(name) ?? []), ...items])]);
  }
  return out;
}

/** One `ticket_watch_events` value as a set of events; unknown words are skipped, and unset (or nothing known) is
 *  `assigned`, so a project that never set it keeps the assignment watch it had. */
export function parseEvents(v: string | null): Set<WatchEvent> {
  const out = new Set((v ?? "").split(",").map((e) => e.trim()).filter(isEvent));
  return out.size ? out : new Set<WatchEvent>(["assigned"]);
}

/** Every project that watches a source, with what it watches, by label (test projects are skipped). */
export function watchConfig(store: Store): Map<string, WatchConfig> {
  const out = new Map<string, WatchConfig>();
  for (const { label } of store.db.query("SELECT label FROM projects ORDER BY label").all() as { label: string }[]) {
    if (isTestProject(label)) continue;
    const sources = parseWatch(limitLine(store, label, "ticket_watch"));
    if (sources.size) out.set(label, { sources, events: parseEvents(limitLine(store, label, "ticket_watch_events")) });
  }
  return out;
}

/** The `provider` scope of each project that watches it for `event`, by label. */
export function watching(store: Store, provider: string, event: WatchEvent): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [label, c] of watchConfig(store)) {
    const scope = c.sources.get(provider);
    if (scope?.length && c.events.has(event)) out.set(label, scope);
  }
  return out;
}

/** A limits.conf text's rows with a retired `linear_watch <teams>` row rewritten as migration 0076 rewrites a
 *  stored one: `ticket_watch linear:<TEAMS>` in its place, unless the rows have a `ticket_watch` (kept) or the old
 *  value is `-` or empty (dropped). So an export made before the rename imports, previews and copies as today's. */
export function retireLinearWatch(rows: FactRow[]): FactRow[] {
  const has = rows.some((r) => r.key.key === "ticket_watch");
  return rows.flatMap((r) => {
    if (r.key.key !== "linear_watch") return [r];
    const v = String(r.set.value ?? "").replace(/\s+/g, "").toUpperCase();
    if (has || !v || v === "-") return [];
    return [{ ...r, key: { ...r.key, key: "ticket_watch" }, set: { ...r.set, value: `linear:${v}`, comment: null } }];
  });
}
