// dependency-waits — a dependency pause lasts while its prerequisites do, and (U220) a started unit
// that waits on another gets one placed:
//   - a `dispatched` unit with an unmet dep (the units' `deps`/`ext_deps` that `wait-on` and
//     `register-plan` write, a GitHub PR or a ticket included; "met" is the squad-state rule `ready-units` uses) whose Builder has no
//     pause of any kind gets a dependency pause on the unmet deps (`by: wait-on`), so its slot frees;
//   - a pause `wait-on` placed follows the unit's deps: still unmet -> the prerequisites are kept
//     current, none left (`wait-off`, or the dep merged) -> released;
//   - any other dependency pause is released once its prerequisites resolve, as before; a revoked
//     plan's wait (squad-state revoke-plan, prerequisite kind `plan`) resolves when the plan is approved again.
//   - a `dispatched` unit on a Lead's hold without `--pr` (squad/running-hold.ts) gives up its seat the same way,
//     but only while a waiting Builder of the project would get it (slot.ts seatTakers) and its own Builder sits
//     idle: the pause waits on the hold itself (prerequisite kind `hold`), so lifting the hold (or that of another
//     unit the same Builder builds) releases it and the unit asks for a seat again as a started one. Once paused it stays paused until then.
//   - a wait on a red main (`main:<owner>/<repo>`, squad/main-wait.ts) ends for good at the first green reading after it
//     began: it is taken off the unit in the transaction that releases the pause, so a later break pauses nobody by itself.
// A Builder with a manual pause is left alone; a planned unit's dep places nothing (it is not started).
import { clearDependency, intents, pause, type Prerequisite, type Target } from "../pause/pause.ts";
import { dependencyReasons } from "../pause/pause-conditions.ts";
import { seats, seatTakers } from "../capacity/slot.ts";
import { seatHold } from "../squad/running-hold.ts";
import { parseExtRef, prRefState, ticketPending, ticketStatus } from "../squad/ext-ref.ts";
import { endMetMainWaits, mainRepo, mainSince, mainState } from "../squad/main-wait.ts";
import type { Reconciler } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";

const WAIT_ON = "wait-on";
const list = (v: unknown): string[] => { try { const x = JSON.parse(String(v ?? "[]")); return Array.isArray(x) ? x.map(String) : []; } catch { return []; } };

// squad-state's `satisfied`, over the units table: done, or cancelled with its work folded into a done
// unit / a merged PR / the dependent itself.
function satisfied(store: Store, project: string, squad: string, slug: string, self: string): boolean {
  let cur = slug;
  for (let n = 0; n <= 10; n++) {
    const hit = store.get("units", { project, squad, slug: cur });
    if (!hit) return false;
    if (hit.status === "done") return true;
    if (hit.status !== "cancelled") return false;
    const into = String(hit.superseded_by ?? "");
    if (!into) return false;
    if (into === self) return true;
    if (into.startsWith("PR#")) return !!hit.into_merged;
    cur = into;
  }
  return false;
}

// The unmet deps of a started unit, as prerequisites.
function unmet(store: Store, u: Row): Prerequisite[] {
  const project = String(u.project), squad = String(u.squad), slug = String(u.slug);
  const own = list(u.deps).filter((d) => !satisfied(store, project, squad, d, slug)).map((d) => ({ kind: "unit", project, squad, slug: d }) as Prerequisite);
  const ext = list(u.ext_deps).flatMap((r) => {
    const x = parseExtRef(r);
    if (!x) return [];
    if (x.kind === "pr") return prRefState(store, project, x.ref) === "merged" ? [] : [{ kind: "pr", project, ref: x.ref } as Prerequisite];
    if (x.kind === "ticket") return ticketStatus(store, x.text) === "completed" ? [] : [{ kind: "ticket", project, ref: x.text } as Prerequisite];
    if (x.kind === "main") {
      const since = mainSince(u, x.text);
      return mainState(store, x.repo, since) === "green" ? [] : [{ kind: "main", project, ref: x.text, since } as Prerequisite];
    }
    const row = store.get("units", { project, squad: x.squad, slug: x.slug });
    return row && row.status !== "done" ? [{ kind: "unit", project, squad: x.squad, slug: x.slug } as Prerequisite] : [];
  });
  return [...own, ...ext].filter((p) => p.kind !== "unit" || store.get("units", { project: p.project, squad: p.squad, slug: p.slug }));
}

// The Lead's hold that keeps this started unit's Builder off its seat, as a prerequisite.
function heldBy(u: Row): Prerequisite[] {
  const h = seatHold(u as { status?: unknown; doc?: unknown });
  return h ? [{ kind: "hold", project: String(u.project), squad: String(u.squad), slug: String(u.slug), why: h.why }] : [];
}

// Does this unit's Builder also build a started unit that is not held? Then it has work, and keeps or takes back its seat.
function hasOtherWork(store: Store, u: Row): boolean {
  const project = String(u.project), squad = String(u.squad), slug = String(u.slug);
  const wt = String(store.get("members", { project, squad, role: "builder", suffix: slug })?.wt ?? "");
  const shares = store.db.query("SELECT * FROM units WHERE project = ? AND builder_wt = ? AND status = 'dispatched' AND NOT (squad = ? AND slug = ?)").all(project, wt, squad, slug) as Row[];
  return shares.some((x) => !heldBy(x).length);
}

// Is this held unit's Builder at its prompt, with no other work, on a seat a waiting Builder would get?
function freesSeat(store: Store, u: Row, now: number): boolean {
  const project = String(u.project), squad = String(u.squad), slug = String(u.slug);
  if (!seats(store, project, now).holders.some((h) => h.squad === squad && h.suffix === slug && h.why === "idle")) return false;
  const wt = String(store.get("members", { project, squad, role: "builder", suffix: slug })?.wt ?? "");
  if (!["idle", "done"].includes(String(store.get("observed_workers", { project, wt })?.state))) return false;
  return !hasOtherWork(store, u) && seatTakers(store, project, now, squad, slug).length > 0;
}

// Follows one open dependency pause: a met wait on main leaves the units its Builder has, the prerequisites are kept
// current, and with none left the pause is released.
function follow(store: Store, project: string, row: Row, now: number, placed: Set<string>): void {
  const wt = String(store.get("members", { project, squad: row.squad, role: row.role, suffix: row.suffix })?.wt ?? "");
  for (const x of store.db.query("SELECT * FROM units WHERE project = ? AND squad = ? AND status = 'dispatched' AND (slug = ? OR (? != '' AND builder_wt = ?))").all(project, String(row.squad), String(row.suffix), wt, wt) as Row[])
    endMetMainWaits(store, x, now);
  const refs = JSON.parse(String(row.prerequisites ?? "[]")) as Prerequisite[];
  const keep = (next: Prerequisite[]) => {
    if (JSON.stringify(next) !== JSON.stringify(refs)) store.upsert("pause_intents", { scope: row.scope, project, squad: row.squad, role: row.role, suffix: row.suffix, source: "dependency" }, { prerequisites: next });
  };
  if (row.requested_by === WAIT_ON && row.scope === "member") {
    const u = store.get("units", { project, squad: String(row.squad), slug: String(row.suffix) });
    // A revoked plan's wait merged into this pause (squad-state revoke-plan) stays until approval.
    const now_ = u ? [...unmet(store, u), ...(hasOtherWork(store, u) ? [] : heldBy(u)), ...refs.filter((p) => p.kind === "plan")] : refs;
    placed.add(`${row.squad}\0${row.suffix}`);
    if (u && u.status === "dispatched") {
      if (!now_.length) return clearDependency(store, row, now);
      keep(now_);
      if (!dependencyReasons(store, row as Target, now_).length) clearDependency(store, row, now);
      return;
    }
  }
  if (!refs.length) return;
  if (!dependencyReasons(store, row as Target, refs).length) return clearDependency(store, row, now);
  const left = refs.filter((p) => p.kind !== "main" || mainState(store, mainRepo(p.ref) ?? "", p.since) !== "green");
  if (left.length) keep(left);
}

const dependencyWaits: Reconciler = {
  name: "dependency-waits",
  run({ store, project, now }) {
    const placed = new Set<string>();
    for (const row of store.db.query("SELECT * FROM pause_intents WHERE project = ? AND source = 'dependency' AND cleared_at IS NULL").all(project) as Row[])
      store.tx(() => follow(store, project, row, now, placed));
    // A wait on main that ended with no pause of it: main was green before one was placed, or the unit had not started.
    for (const u of store.db.query("SELECT * FROM units WHERE project = ? AND status IN ('planned', 'dispatched') AND ext_deps LIKE '%\"main:%'").all(project) as Row[]) endMetMainWaits(store, u, now);
    for (const u of store.db.query("SELECT * FROM units WHERE project = ? AND status = 'dispatched'").all(project) as Row[]) {
      const squad = String(u.squad), slug = String(u.slug);
      if (placed.has(`${squad}\0${slug}`)) continue;
      // A PR, ticket or main the loop has not read yet may be done already, so it does not stop the Builder by itself; a wait
      // on something else takes it along from the next tick.
      const prereqs = unmet(store, u).filter((p) => (p.kind !== "pr" || prRefState(store, project, p.ref) !== "not read yet") && (p.kind !== "ticket" || !ticketPending(store, p.ref))
        && (p.kind !== "main" || mainState(store, mainRepo(p.ref) ?? "", p.since) === "red"));
      const held = heldBy(u);
      if (!prereqs.length && !(held.length && freesSeat(store, u, now))) continue;
      const m = store.db.query("SELECT * FROM members WHERE project = ? AND squad = ? AND role = 'builder' AND (suffix = ? OR (? != '' AND wt = ?)) AND COALESCE(want, '') != 'gone' ORDER BY id DESC LIMIT 1")
        .get(project, squad, slug, String(u.builder_wt ?? ""), String(u.builder_wt ?? "")) as Row | null;
      if (!m) continue;
      const t: Target = { project, squad, role: "builder", suffix: String(m.suffix ?? "") };
      if (intents(store, t).length) continue;
      try { pause(store, { scope: "member", project, squad, role: "builder", suffix: String(m.suffix ?? "") }, { source: "dependency", prerequisites: [...prereqs, ...held], by: WAIT_ON }, now); } catch { /* already met, untracked: nothing to wait for */ }
    }
    return [];
  },
};
export default dependencyWaits;
