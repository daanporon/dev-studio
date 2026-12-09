// fulfil/squad-rename.ts — kind `squad-rename`: the board's Rename… and `ds rename` (rename-squads-option U1). Payload {name}
// ("" takes the name back). It runs `squad-state.sh <state> set-name "<name>"` as the operator and logs `squad_renamed`
// {from, to}. The command is the only writer of `name`; it refuses a bad name and a squad that closed or went since the
// request was filed, and that ends the request `failed` with its message (never retried, so it never blocks the next rename).
import { join } from "node:path";
import { failRequest, finishRequest, requestActions, type Exec, type Fulfiller } from "../core/actuator.ts";
import type { Action } from "../core/plugins.ts";
import { spawn } from "../io/orca.ts";
import { ROOT } from "../core/store.ts";
import { payloadOf } from "../core/kinds.ts";
import { squadName } from "../squad/display-name.ts";

const nameOf = (x: Exec, project: string, squad: string): string => {
  try { const r = x.store.db.query("SELECT doc FROM squads WHERE project = ? AND topic = ?").get(project, squad) as { doc: string | null } | null; const n = r?.doc ? JSON.parse(r.doc).name : ""; return typeof n === "string" ? n : ""; } catch { return ""; }
};

const squadRename: Fulfiller = {
  name: "squad-rename",
  scope: "host",
  kinds: ["squad-rename"],
  run: (ctx) => requestActions(ctx, ["squad-rename"]),
  async exec(a: Action, x: Exec) {
    const p = payloadOf<"squad-rename">(a);
    const project = a.project, squad = a.squad ?? "";
    if (!project || !squad) return { failed: "a squad rename needs a project and a squad" };
    const n = squadName(p.name);
    if (!n.ok) return { failed: n.error };
    const from = nameOf(x, project, squad);
    const r = await spawn([join(ROOT, "bin", "role", "squad-state.sh"), join(x.store.root, project, "squads", `${squad}.json`), "set-name", n.name],
      { DS_STATE_ROOT: x.store.root, DS_WHO: "operator" }, 60_000);
    if (r.code !== 0) return { failed: (r.err || r.out).trim().split("\n").pop() || "set-name refused" };
    x.store.event("squad_renamed", { project, squad, payload: { from, to: n.name } });
    finishRequest(x.store, a, { ok: true, from, to: n.name }, x.now);
    return { done: true, result: n.name ? `renamed ${squad} to "${n.name}"` : `${squad} goes by its slug again` };
  },
  giveUp: failRequest,
};
export default squadRename;
