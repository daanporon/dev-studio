// fulfil/proposal-dismiss.ts — kind `proposal-dismiss`: the board's Dismiss button on a squad's proposed fix
// (dismiss-proposed-fixes U2). Payload {id, why}: `id` is the proposal's id in the squad's proposed_squads. It runs
// `bin/commands/dismiss-fix.sh <project> <topic> <id> --why "<why> (board)"` and finishes the request with the
// lines it printed. The command does the work (status, question, the proposing Lead told); the board never writes
// state. Running it again is safe: an already dismissed proposal prints one line and exits 0.
import { join } from "node:path";
import { failRequest, finishRequest, requestActions, type Exec, type Fulfiller } from "../core/actuator.ts";
import type { Action } from "../core/plugins.ts";
import { spawn } from "../io/orca.ts";
import { ROOT } from "../core/store.ts";
import { payloadOf } from "../core/kinds.ts";

const proposalDismiss: Fulfiller = {
  name: "proposal-dismiss",
  scope: "host",
  kinds: ["proposal-dismiss"],
  run: (ctx) => requestActions(ctx, ["proposal-dismiss"]),
  async exec(a: Action, x: Exec) {
    const p = payloadOf<"proposal-dismiss">(a);
    const project = a.project, squad = a.squad ?? "";
    const why = String(p.why ?? "").trim() || "not now";
    if (!project || !squad || !p.id) return { failed: "a proposal dismiss needs a project, a squad and a proposal id" };
    const r = await spawn([join(ROOT, "bin", "commands", "dismiss-fix.sh"), project, squad, p.id, "--why", `${why} (board)`],
      { DS_STATE_ROOT: x.store.root, DS_WHO: "operator" }, 60_000);
    if (r.code !== 0) return { retry: `dismiss-fix ${p.id}: ${(r.err || r.out).trim().split("\n").pop()}` };
    const lines = r.out.trim().split("\n").filter(Boolean);
    finishRequest(x.store, a, { ok: true, id: p.id, lines }, x.now);
    return { done: true, result: lines[0] ?? `dismissed ${p.id}` };
  },
  giveUp: failRequest,
};
export default proposalDismiss;
