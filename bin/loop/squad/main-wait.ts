// main-wait.ts — a unit that waits on a red main (`main:<owner>/<repo>` in its `ext_deps`): what counts as red and
// green for it, and how the wait ends. squad/ext-ref.ts parses the reference, reconcilers/dependency-waits.ts pauses
// and resumes the Builder.
//
// It reads the runs observers/main-health.ts kept, never the card: main is red for a wait from the first failed run of
// a workflow that counts, and green once the newest finished run of every one passed. A workflow that never passed, or
// that the operator ignores until it does, does not count. Who has the fix changes nothing.
// Main can break again, so a met wait is taken off the unit. `main_since` on the unit says when its wait began: a green
// reading from before that is older than the break the Lead saw, and ends nothing.
//
// Light on purpose (types only from main-health.ts): ext-ref.ts imports it, and github.ts imports ext-ref.ts.
import type { Row, Store } from "../core/store.ts";
import type { Health } from "./main-health.ts";

export const HEALTH_KIND = "main-health", READ_KIND = "main-read";
export type MainState = "red" | "green" | "not read yet";
const REF = /^main:([A-Za-z0-9_-][A-Za-z0-9._-]*\/[A-Za-z0-9_-][A-Za-z0-9._-]*)$/;
/** The `<owner>/<repo>` of a stored `main:<owner>/<repo>`, or null when it is another kind of reference. */
export const mainRepo = (ref: string): string | null => REF.exec(ref)?.[1] ?? null;

/** Seconds between two reads of a repo's runs. */
export function mainInterval(): number {
  const v = Number(process.env.DS_LOOP_MAIN_S);
  return Number.isInteger(v) && v > 0 ? v : 300;
}
/** When the loop last read the repo's runs (0: it never could). */
export const mainRead = (store: Store, repo: string): number => Number(store.get("episodes", { project: "", subject: repo, kind: READ_KIND })?.observed_at ?? 0);

/** The workflows that hold a wait on the repo's main now, by name: green once, newest run failed, not ignored. */
export function redWorkflows(store: Store, repo: string): string[] {
  const rows = store.db.query("SELECT subject, result FROM episodes WHERE project = '' AND kind = ? ORDER BY subject").all(HEALTH_KIND) as Row[];
  return rows.flatMap((r) => {
    if (String(r.subject).split("|")[0] !== repo) return [];
    let h: Health | null = null;
    try { h = JSON.parse(String(r.result)); } catch { /* a torn row says nothing */ }
    return h?.seen && !h.last.ok && h.spell?.stage !== "ignore" ? [h.name] : [];
  });
}

/** How main stands for a wait that began at `since`; green only by a reading from after it. */
export function mainState(store: Store, repo: string, since = 0): MainState {
  const read = mainRead(store, repo);
  if (!read) return "not read yet";
  if (redWorkflows(store, repo).length) return "red";
  return read > since ? "green" : "not read yet";
}

/** A main that holds a unit, as the board and the cards name it. */
export const mainWords = (repo: string, state: MainState): string => (state === "red" ? `a red main (${repo})` : `main of ${repo} (${state})`);

/** The loop has not read this main for three intervals, so nothing here ends the wait. */
export const mainStale = (store: Store, repo: string, since: number, now: number): boolean =>
  mainState(store, repo, since) !== "green" && now - (mainRead(store, repo) || since) > 3 * mainInterval();

const docOf = (u: { doc?: unknown }): Row => { try { return JSON.parse(String(u.doc ?? "{}")) ?? {}; } catch { return {}; } };
/** When the unit's wait on this main began (0: not recorded). `u` is a `units` row with its `doc`. */
export const mainSince = (u: { doc?: unknown }, ref: string): number => Number((docOf(u).main_since as Row | undefined)?.[ref] ?? 0) || 0;

/** Stamps `main_since` on every unit of a squad's document: added for a new wait on a main, dropped with the wait. */
export function stampMainWaits(units: Row[], now: number): void {
  for (const u of units) {
    const was = (u?.main_since ?? {}) as Row, refs = Array.isArray(u?.ext_deps) ? u.ext_deps.map(String).filter(mainRepo) : [];
    if (refs.length) u.main_since = Object.fromEntries(refs.map((r) => [r, was[r] ?? now]));
    else if (u && "main_since" in u) delete u.main_since;
  }
}

/** Takes every met wait on a main off the unit, and returns the references it took off. */
export function endMetMainWaits(store: Store, u: Row, now: number): string[] {
  let refs: string[] = [];
  try { refs = (JSON.parse(String(u.ext_deps ?? "[]")) as unknown[]).map(String); } catch { return []; }
  const met = refs.filter((r) => { const repo = mainRepo(r); return repo !== null && mainState(store, repo, mainSince(u, r)) === "green"; });
  if (!met.length) return [];
  const doc = docOf(u), left = refs.filter((r) => !met.includes(r));
  const without = (key: string) => {
    const map = Object.fromEntries(Object.entries((doc[key] ?? {}) as Row).filter(([k]) => !met.includes(k)));
    if (Object.keys(map).length) doc[key] = map; else delete doc[key];
  };
  without("wait_on"); without("main_since");
  if (left.length) doc.ext_deps = left; else delete doc.ext_deps;
  store.fact("main_wait_met", [{ table: "units", key: { id: u.id }, set: { doc: JSON.stringify(doc), ext_deps: left.length ? JSON.stringify(left) : null, updated_at: now } }],
    { project: String(u.project), squad: String(u.squad), payload: { unit: String(u.slug), refs: met } });
  return met;
}
