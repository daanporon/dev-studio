// fulfil/proposal-dismiss.ts — kind `proposal-dismiss`: the board's Dismiss button on a squad's proposed fix
// (dismiss-proposed-fixes U2). Payload {id, why}: `id` is the proposal's id in the squad's proposed_squads. It runs
// `bin/commands/dismiss-fix.sh <project> <topic> <id> --why "<why> (board)" --no-tell` (status, question; the board never
// writes state), then writes the proposing Lead's loop.db message itself: the loop's child has no Orca terminal to send
// from. The request finishes with the command's lines and `told`, or `told: false` with `told_why` (a dismissal from
// elsewhere, which told the Lead itself, or a row that could not be written). Running it again is safe: an already
// dismissed proposal prints one line and exits 0, and the message's key is the request's, so it is written once.
// The request's squad "" is a project-level proposal (squad-proposal-handoff U10, squad/project-proposals.ts): its row is
// read again in the transaction that finishes the request. Already dismissed finishes done, spawned fails the request,
// otherwise it is dismissed with the operator's reason (shown to the client that filed it). No command. A squad source
// (`squad:<project>/<topic>:<role>`, proposal-home U2) has its Lead told in the same transaction; an MCP client has none.
import { join } from "node:path";
import { failRequest, finishRequest, requestActions, type Exec, type Fulfiller } from "../core/actuator.ts";
import type { Action } from "../core/plugins.ts";
import { spawn } from "../io/orca.ts";
import { ROOT } from "../core/store.ts";
import { payloadOf } from "../core/kinds.ts";
import { redact } from "../core/redact.ts";
import { squadDoc } from "../db/export-json.ts";
import { dismissedTell, tellLead, type Told } from "../squad/proposals.ts";
import { dismissProjectProposal, projectProposal, squadSource } from "../squad/project-proposals.ts";
import type { Row, Store } from "../core/store.ts";

// Only the dismissal this request made is told: the stored reason is the one it passed. Another one (the terminal won
// the race) sent its own message.
function tell(s: Store, project: string, squad: string, id: string, why: string, request: number, at: number): Told {
  const p = (squadDoc(s, project, squad)?.proposed_squads as Row[] | undefined)?.find((e) => e?.id === id);
  if (p?.status !== "dismissed" || redact(String(p.why ?? "")) !== redact(why))
    return { told: false, told_why: "this request did not dismiss it (already dismissed elsewhere)" };
  return tellLead(s, project, squad, { ...dismissedTell(id, String(p.topic ?? ""), why), key: `proposal-dismissed:${project}/${squad}:${id}:${request}` }, at);
}

function dismissProject(a: Action, x: Exec, project: string, id: string, why: string, request: number) {
  return x.store.tx(() => {
    const r = dismissProjectProposal(x.store, project, id, why);
    if ("error" in r) { failRequest(a, x, r.error); return { done: true as const, result: `failed: ${r.error}` }; }
    const line = "already" in r ? `proposal ${id} is already dismissed` : `dismissed project proposal ${id}`;
    const p = projectProposal(x.store.db, project, id), src = squadSource(p?.from ?? "");
    const told: Told | null = !src ? null : "already" in r ? { told: false, told_why: "this request did not dismiss it (already dismissed elsewhere)" }
      : tellLead(x.store, src.project, src.topic, { ...dismissedTell(id, p?.slug ?? "", why, project),
        key: `proposal-dismissed:${project}/:${id}:${request}` }, x.now);
    finishRequest(x.store, a, { ok: true, id, lines: [line], ...(told ?? {}) }, x.now);
    return { done: true as const, result: line };
  });
}

const proposalDismiss: Fulfiller = {
  name: "proposal-dismiss",
  scope: "host",
  kinds: ["proposal-dismiss"],
  run: (ctx) => requestActions(ctx, ["proposal-dismiss"]),
  async exec(a: Action, x: Exec) {
    const p = payloadOf<"proposal-dismiss">(a);
    const project = a.project, squad = a.squad ?? "";
    if (project && a.squad === "" && p.id) return dismissProject(a, x, project, p.id, String(p.why ?? "").trim() || "not now", Number((p as { request?: number }).request));
    const why = `${String(p.why ?? "").trim() || "not now"} (board)`;
    if (!project || !squad || !p.id) return { failed: "a proposal dismiss needs a project, a squad and a proposal id" };
    const r = await spawn([join(ROOT, "bin", "commands", "dismiss-fix.sh"), project, squad, p.id, "--why", why, "--no-tell"],
      { DS_STATE_ROOT: x.store.root, DS_WHO: "operator" }, 60_000);
    if (r.code !== 0) return { retry: `dismiss-fix ${p.id}: ${(r.err || r.out).trim().split("\n").pop()}` };
    const lines = r.out.trim().split("\n").filter(Boolean);
    const told = tell(x.store, project, squad, p.id, why, Number((p as { request?: number }).request), x.now);
    finishRequest(x.store, a, { ok: true, id: p.id, lines, ...told }, x.now);
    return { done: true, result: `${lines[0] ?? `dismissed ${p.id}`}${told.told ? "" : ` (Lead not told: ${told.told_why})`}` };
  },
  giveUp: failRequest,
};
export default proposalDismiss;
