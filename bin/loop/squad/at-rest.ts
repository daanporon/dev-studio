// at-rest.ts — a running feature squad that stopped with open units (stall-checks U1). Every member sits idle,
// no question is open, no PR is on its way, and no unit can move: a unit waits on a cancelled one, a Builder's
// start failed, a plan lost its approval. The loop pokes the Lead once per stop (lifecycle.ts, reason `at-rest`),
// and wake() raises the "Squad at rest" card when the Lead does not answer.
//
//   restUnits   the open units that make the squad rest, each with what it waits on; [] when the squad moves
//               or something else owns the case (an open PR, a held-only squad, a wait by design).
//   restKey     the episode key: the squad plus each open unit's slug, status and Builder head.
//   answered    the Lead turned working after the poke went out, so the same stop is not poked again.
import type { Row, Store } from "../core/store.ts";
import { mainSince, mainStale, mainState } from "./main-wait.ts";
import { parseExtRef, prRefState, ticketPending, ticketStatus } from "./ext-ref.ts";
import { approvedPlans } from "./plan-approved.ts";

export const AT_REST = "lifecycle:at-rest";
export type RestUnit = { slug: string; status: string; builder: string; why: string };

const list = (v: unknown): string[] => { try { const x = JSON.parse(String(v ?? "[]")); return Array.isArray(x) ? x.map(String) : []; } catch { return []; } };
const truthy = (v: unknown) => v === true || v === 1 || v === "1" || v === "true";

// Why a unit of the squad does not move, in words for the Lead. `planned` units only; a dispatched unit is
// described by its Builder.
function waitsOn(store: Store, s: Row, u: Row, units: Row[], t: number, live: boolean): { why: string[]; design: boolean } {
  const why: string[] = [];
  for (const d of list(u.deps)) {
    const x = units.find((y) => y.slug === d);
    if (!x) why.push(`dep ${d} (not in this squad)`);
    else if (x.status === "cancelled") why.push(`dep ${d} (cancelled${x.superseded_by ? `, superseded by ${x.superseded_by}` : ""})`);
    else if (x.status !== "done") why.push(`dep ${d} (${x.status}${truthy(x.hold) ? ", held" : ""})`);
  }
  let design = false;
  for (const r of list(u.ext_deps)) {
    const x = parseExtRef(r);
    if (x?.kind === "pr") {
      // An open PR, or one the loop has not read yet, is a wait by design; a closed or missing one has its card (ready.ts).
      const st = prRefState(store, String(u.project), x.ref);
      if (st === "merged") continue;
      if (st === "open" || st === "not read yet") design = true;
      why.push(`ext dep ${r} (PR ${st === "closed" ? "closed without merging" : st === "missing" ? "not found" : st})`);
      continue;
    }
    if (x?.kind === "ticket") {
      // As with a PR: an open ticket, or one whose first answer is on its way, is a wait by design; the rest has its card.
      const st = ticketStatus(store, x.text);
      if (st === "completed") continue;
      if (st === "open" || ticketPending(store, x.text)) design = true;
      why.push(`ext dep ${r} (ticket ${st === "missing" ? "not found" : st})`);
      continue;
    }
    if (x?.kind === "main") {
      // The loop reads main by itself, so this ends by itself too; one it cannot read has its card.
      const since = mainSince(u, x.text), st = mainState(store, x.repo, since);
      if (st === "green") continue;
      if (!mainStale(store, x.repo, since, t)) design = true;
      why.push(`ext dep ${r} (${st === "red" ? "main is red" : "main not read yet"})`);
      continue;
    }
    const row = x ? store.get("units", { project: String(u.project), squad: x.squad, slug: x.slug }) : null;
    if (row?.status === "done") continue;
    const other = x ? store.get("squads", { project: String(u.project), topic: x.squad }) : null;
    const running = !!other && !["done", "closed", "suspended"].includes(String(other.status ?? "")) && row?.status !== "cancelled";
    if (running) design = true;
    why.push(`ext dep ${r} (${row ? String(row.status) : "not found"}${running ? ", its squad still runs" : ""})`);
  }
  let doc: Row = {};
  try { doc = JSON.parse(String(u.doc ?? "{}")); } catch { /* a torn doc: no wait recorded */ }
  if (doc.waiting_on) why.push(`wait_on ${typeof doc.waiting_on === "string" ? doc.waiting_on : JSON.stringify(doc.waiting_on)}`);
  // The column is cleared by the loop's capacity retirement; the unit's own record keeps the wait.
  const until = u.wait_until ?? doc.wait_until;
  if (until != null && Number.isFinite(Number(until))) {
    if (Number(until) > t) design = true;
    why.push(`wait_until ${new Date(Number(until) * 1000).toISOString().slice(0, 16)}Z${Number(until) > t ? "" : " (passed)"}`);
  }
  if (u.plan) {
    let sd: { approved_plans?: unknown } = {};
    try { sd = JSON.parse(String(s.doc ?? "{}")); } catch { /* torn */ }
    if (!approvedPlans(store.root, sd.approved_plans, String(u.plan))) why.push("its plan is not approved");
  }
  return { why, design };
}

// The units that rest, or [] when the squad does not (a unit with an open PR, or one waiting by design).
export function restUnits(store: Store, s: Row, units: Row[], t: number, prOpen: (u: Row) => boolean): RestUnit[] {
  const out: RestUnit[] = [];
  for (const u of units) {
    const slug = String(u.slug), status = String(u.status ?? "planned");
    if (status === "done" || status === "cancelled") { if (status === "done" && prOpen(u)) return []; continue; }
    if (status === "planned") {
      if (truthy(u.hold)) continue; // held work is parked's, not at rest
      const w = waitsOn(store, s, u, units, t, false);
      // Nothing it waits on: the loop's ready line owns it (it starts it when a slot is free), so the squad is not at rest.
      if (w.design || !w.why.length) return [];
      out.push({ slug, status, builder: "", why: w.why.join("; ") });
    } else if (status === "dispatched") {
      if (u.pr && prOpen(u)) return [];
      const m = u.builder_wt ? store.db.query("SELECT status, want, want_result FROM members WHERE project = ? AND squad = ? AND wt = ? ORDER BY id DESC").get(String(u.project), String(s.topic), String(u.builder_wt)) as Row | null : null;
      const w = waitsOn(store, s, u, units, t, true);
      const alive = !!m && m.status !== "gone";
      const why = [...(alive ? [] : [m ? `its Builder was closed or withdrawn${m.want_result ? ` (${String(m.want_result).slice(0, 80)})` : ""}` : "no Builder started or its start failed"]), ...w.why];
      // A live Builder with nothing recorded is the idle-Builder ladder's (liveness.ts).
      if (w.design || !why.length) return [];
      out.push({ slug, status, builder: String(u.builder_wt ?? ""), why: why.join("; ") });
    } else out.push({ slug, status, builder: String(u.builder_wt ?? ""), why: `status ${status}` });
  }
  return out;
}

export const restKey = (topic: string, us: RestUnit[]): string => `rest|${topic}|${[...us].sort((a, b) => a.slug.localeCompare(b.slug)).map((u) => `${u.slug}:${u.status}:${u.builder}`).join(",")}`;

export const restText = (topic: string, us: RestUnit[]): string =>
  `dev-studio loop: your squad ${topic} is at rest: every member has been idle for a while, no question is open and no PR is on its way, yet ${us.length} unit${us.length === 1 ? " is" : "s are"} still open and none can move:\n`
  + us.map((u) => `- ${u.slug} (${u.status}): ${u.why}`).join("\n")
  + `\nMove one (dispatch it, release it, fix what it waits on), hold it, cancel it, ask the operator (ask-operator.sh), or reply that the wait is fine (then stop at your prompt; the loop does not ask again for this same stop).`;

// True once the Lead has been through a turn after the poke went out (its idle spell began later).
export function answered(store: Store, project: string, topic: string, lead: string, sentAt: number): boolean {
  const w = store.db.query("SELECT state, since FROM observed_workers WHERE project = ? AND wt = ? AND gone_at IS NULL").get(project, lead) as Row | null;
  if (!w) return false;
  return w.state === "working" || w.state === "waiting" || (w.since != null && Number(w.since) > sentAt);
}
