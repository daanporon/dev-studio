// unit-dash.ts — "-" in a unit's worktree or dep slot means empty, as in its plan slot (squad-state.ts add-unit).
// add-unit used to store it: a dep on a unit named "-" is never done, so the unit never started, and a worktree "-"
// reads as a Builder's home. A stored one is repaired where a unit is read: `undash` for squad-state.ts and the
// state file's export, `repairDashes` on the loop's own rows (ready.ts).
import type { Row, Store } from "../core/store.ts";

export const depSlot = (text: string): string[] => text.split(",").filter((x) => x !== "" && x !== "-");

export function undash(u: Row): Row {
  const deps = Array.isArray(u?.deps) && u.deps.includes("-");
  if (u?.builder_wt !== "-" && !deps) return u;
  return { ...u, ...(u.builder_wt === "-" ? { builder_wt: "" } : {}), ...(deps ? { deps: (u.deps as unknown[]).filter((d) => d !== "-") } : {}) };
}

export function repairDashes(store: Store, project: string): void {
  store.db.run("UPDATE units SET builder_wt = '' WHERE project = ? AND builder_wt = '-'", [project]);
  store.db.run("UPDATE units SET deps = (SELECT json_group_array(value) FROM json_each(units.deps) WHERE value != '-') WHERE project = ? AND deps LIKE '%\"-\"%'", [project]);
}
