// fulfil/close.ts — kind `member.close` (U155): the decider's close of a member wished
// stopped, archived or (through its squad) suspended, in Bun. Two phases, one act each:
//   stop    its agent is present: the driver's stop (worker-stop, worker-release, close its
//           terminals but the loop's pane). Worktree, branch and PR are kept; a stopped
//           member is never restarted.
//   remove  (archived/suspended only) no agent (decide.ts reality() reads none) and a worktree: close its terminals, remove
//           the worktree when clean and pushed, otherwise record a leftover in the squad
//           doc (close-role.sh's mechanics); then prune the roster (status gone).
//           ds-feedback-triage-plan U5: a unit Builder's tree kept for uncommitted or unpushed work also gets a
//           `work_left` card and a loop message to its Lead (workLeft). The PR is never touched. A cancelled Builder is cancel.ts's, never this fulfiller's.
//           Before any of that (lavish-docs-not-stored U3, io/rescue.ts) its review pages and working
//           notes are copied to state/<label>/pages/<topic>/rescued/<role[-suffix]>/, kept or removed
//           alike; a copy that fails keeps the worktree as a leftover (`rescue failed: <why>`).
//           orca-worktree-cleanup U1: the files under .scratch/ and .lavish/ the rescue holds a byte-for-byte copy
//           of count as ours in both probes (wt-probe.ts `secured`); the rescue runs again right before the
//           second probe (after the close-time tidy), and when secured files are all that is left the removal is
//           forced (`git worktree remove` refuses untracked files otherwise; the branch is kept either way).
//           A refused removal records the backend's own words (`rmRefusal`).
// Busy (U203, close-busy.ts, shared with decide.ts closeOK): worker state working/waiting, except a
// finished unit's member that is `working` only through background tasks (its turn has ended: no
// foreground tool call open): that one is closed. An unreadable transcript counts as busy.
import { existsSync } from "node:fs";
import { alert, memberOf, type Exec, type Fulfiller, type Result } from "../core/actuator.ts";
import { sendMessage } from "../messages/messages.ts";
import { effective } from "../pause/pause.ts";
import { isCancel, reality } from "../core/decide.ts";
import { view } from "../squad/member-state.ts";
import { closeBusy } from "../squad/close-busy.ts";
import { actionBlock, removalStep } from "../pause/pause.ts";
import { closeTidy, COMMITS_MAX, fetchTarget, leftoverCheck } from "../io/tidy.ts";
import { removalHold, squadEnd } from "../squad/exposed.ts";
import { probeOn, rescueOn } from "../../link/host-jobs.ts";
import type { Row, Store } from "../core/store.ts";
import type { Action } from "../core/plugins.ts";
import { payloadOf, type ActionPayload } from "../core/kinds.ts";
import { hostOf, onContract, onSide, stopOp } from "../squad/backend.ts";
import { byContract, contractCloseTerminals, contractRemoveTree } from "../squad/removal.ts";
import { worktreeAt } from "../io/worktrees.ts";
import { errOf } from "../io/orca.ts";

type P = ActionPayload<"member.close">;
const CLOSE_VIEWS = ["stopped", "archived", "suspended"];

function rowOf(x: Exec, a: Action): Row | null {
  const id = payloadOf<"member.close">(a)?.id;
  return id == null ? null : x.store.get("members", { id });
}
function presence(x: Exec, r: Row): string | null {
  return r.wt ? String(x.store.get("observed_workers", { project: r.project, wt: r.wt })?.presence ?? "none") : "none";
}
// `rescued` (U3): the folder its pages and notes were copied to, when anything is there.
type Rescue = { rescued?: string };
/** What a failed worktree-rm says, for the leftover reason: Orca's JSON error (`<code>: <message>`) when its
 *  output holds one, else its last line that is not the adapter's own `orca adapter: … failed …` line, else
 *  "no detail from backend"; at most 300 characters. */
export function rmRefusal(out: string, err: string): string {
  const lines = `${err}\n${out}`.split("\n").map((l) => l.trim()).filter(Boolean);
  for (const l of lines) {
    if (!l.startsWith("{")) continue;
    try {
      const e = (JSON.parse(l) as { error?: { code?: unknown; message?: unknown } }).error;
      const msg = typeof e?.message === "string" ? e.message : "", code = typeof e?.code === "string" ? e.code : "";
      if (msg || code) return (code && msg ? `${code}: ${msg}` : msg || code).slice(0, 300);
    } catch { /* not JSON */ }
  }
  const own = /^orca adapter: .* failed\b/;
  return (lines.filter((l) => !own.test(l)).at(-1) ?? "no detail from backend").slice(0, 300);
}

// A Lead whose worktree goes lets go of squads.lead_wt, when it still names that worktree: the squad's later closes
// would open their sender terminal in it (messages/coordinator.ts sender()); with none it opens in the Studio's.
function releaseLead(store: Store, r: Row): void {
  if (r.role === "lead") store.db.run("UPDATE squads SET lead_wt = NULL WHERE project = ? AND topic = ? AND lead_wt = ?", [String(r.project), String(r.squad), String(r.wt)]);
}

function prune(store: Store, r: Row, at: number, result: string, extra: Rescue = {}): void {
  store.fact("wish_done", [{ table: "members", key: { id: r.id }, set: { status: "gone", doc: null, want_result: `done: ${result}`, updated_at: at } }],
    { project: String(r.project), squad: String(r.squad), member: (r.wt as string | null) ?? null, payload: { want: "gone", result, ...extra } });
  releaseLead(store, r);
}

// A suspended member keeps its row, journal and branch: only the worktree goes, and its wt
// clears so the resume's standing wish starts it fresh in a new worktree (U158).
function suspendPrune(store: Store, r: Row, at: number, result: string, extra: Rescue = {}): void {
  store.fact("member_suspended", [{ table: "members", key: { id: r.id }, set: { status: "suspended", wt: null, updated_at: at } }],
    { project: String(r.project), squad: String(r.squad), member: (r.wt as string | null) ?? null, payload: { id: r.id, result, ...extra } });
  releaseLead(store, r);
}

// Do the unpushed commits hold nothing: no file changed, or only files already equal to main? A failed or
// incomplete check says no, so the card is raised.
async function commitsHoldNothing(path: string, unpushed: number): Promise<boolean> {
  if (unpushed > COMMITS_MAX) return false;
  await fetchTarget(path);
  const left = await leftoverCheck(path);
  return left != null && left.commits.length === 0;
}

// Record a leftover the way close-role.sh did: an entry in the squad doc's leftovers, so
// lifecycle step 1d keeps trying to remove it once provably safe.
function recordLeftover(store: Store, r: Row, wt: string, path: string, branch: string, reason: string, files: string[], n: number, unpushed: number, extra: Rescue = {}): void {
  const squad = store.get("squads", { project: r.project, topic: r.squad });
  if (!squad?.doc) { store.event("leftover_recorded", { project: String(r.project), squad: String(r.squad), member: wt, payload: { wt, path, branch, reason, ...extra } }); return; }
  const doc = JSON.parse(String(squad.doc)) as Row;
  const left = (Array.isArray(doc.leftovers) ? doc.leftovers as Row[] : []).filter((l) => l.wt !== wt);
  const unit = r.role === "builder" && r.suffix ? store.get("units", { project: r.project, squad: r.squad, slug: r.suffix }) : null;
  doc.leftovers = [...left, { wt, path, branch, reason, waits_on: null, files: files.slice(0, 20), n_files: n, unpushed, ...(unit ? { unit: String(unit.slug) } : {}) }];
  store.db.run("UPDATE squads SET doc = ? WHERE project = ? AND topic = ?", [JSON.stringify(doc), String(r.project), String(r.squad)]);
  store.event("leftover_recorded", { project: String(r.project), squad: String(r.squad), member: wt, payload: { wt, path, branch, reason, waits_on: null, ...extra } });
}

// ds-feedback-triage-plan U5: a unit's Builder retired with work its PR does not hold (uncommitted files or commits on
// no remote) gets a card and a message to the Lead, not only the board's leftover line: the Lead decides whether the
// work goes in a follow-up unit. The worktree stays (the leftover above); the card (kind `work_left`) clears once the
// leftover is gone from the squad doc (alerts.ts alertGone). Nothing is raised while the squad is being archived.
export const WORK_LEFT = "work_left";
async function workLeft(x: Exec, r: Row, wt: string, path: string, branch: string, files: string[], dirty: number, unpushed: number): Promise<void> {
  const { store, now: at } = x, project = String(r.project), squad = String(r.squad);
  const unit = r.role === "builder" && r.suffix ? store.get("units", { project, squad, slug: r.suffix }) : null;
  if (!unit) return;
  const slug = String(unit.slug), what = [dirty ? `${dirty} uncommitted file${dirty === 1 ? "" : "s"}` : "", unpushed ? `${unpushed} unpushed commit${unpushed === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
  const list = files.slice(0, 10).join(", ") + (files.length > 10 ? `, and ${files.length - 10} more` : "");
  const body = `The Builder of unit ${slug} (status ${unit.status ?? "?"}) was retired with ${what} its PR does not hold, in ${path}${branch ? ` (branch ${branch})` : ""}${list ? `: ${list}` : ""}. ` +
    `The loop kept the worktree. Look at the work and open a follow-up unit for what should land, or drop it; the board's leftover goes once the worktree is removed.`;
  sendMessage(store, { to: { project, squad, role: "lead", suffix: "" }, from: { project, squad, role: "loop", suffix: "", member: null },
    subject: `Work left after retire: ${slug}`, body, key: `work-left:${squad}/${slug}:${wt}` }, at);
  await alert(store, project, `work-left.${squad}.${slug}`, `work-left:${wt}`, body,
    { title: "Work left after retire", option: "Seen", why: "the work is in no PR; the worktree stays until it is dealt with",
      fields: { kind: WORK_LEFT, squad, unit: slug, wt }, who: { squad, member: wt, unit: slug } });
}

async function remove(a: Action, x: Exec, r: Row): Promise<Result> {
  const { store, now: at } = x, wt = String(r.wt ?? "");
  const suspended = view(store, r) === "suspended";
  let extra: Rescue = {};
  const finish = (result: string) => suspended ? suspendPrune(store, r, at, result, extra) : prune(store, r, at, result, extra);
  // Release its settled dispatch (close-role.sh always did): a member archived while its
  // agent was already gone goes straight here and would otherwise keep its long-poll slot.
  const runId = String(store.get("squads", { project: r.project, topic: r.squad })?.run_id ?? "");
  if (runId && wt && !onSide(r.host)) await x.act.orca.run("worker-release", [runId, wt], { env: x.act.childActivity(x.store, a) });
  const tree = store.get("observed_worktrees", { project: r.project, wt });
  const path = String(tree?.path ?? (wt.includes("::") ? wt.split("::").at(-1) : "") ?? "");
  // side-loop-host U10: a side member's tree is on its host: the rescue, the probe and the removal run there as host
  // jobs (bin/link/host-jobs.ts), and nothing here reads or stops anything at that path on main.
  const host = hostOf(r), side = onSide(host), sideTree = side && path ? store.get("worktrees", { host, path }) : null;
  // U11c: a squad on a contract backend has no Orca worktree row: its provider's row names the branch.
  const contract = byContract(store, { project: String(r.project), squad: String(r.squad), wt });
  const branch = String(tree?.branch ?? (contract && path ? (side ? sideTree : worktreeAt(store, path))?.branch : "") ?? "");
  const w = { project: String(r.project), squad: String(r.squad), wt, path };
  const gone = !path || (side ? sideTree?.gone_at != null : !existsSync(path));
  if (gone) { finish("archived: worktree already gone"); return { done: true, result: "removed: already gone" }; }
  // U3: copy its pages and notes out first, whatever the probe says next; a replay copies nothing twice.
  // orca-worktree-cleanup U1: run once more before the second probe; `pass` 2's event says so.
  const rescue = async (pass: number): Promise<Result | Set<string>> => {
    const saved = await rescueOn(store, host, String(r.project), String(r.squad), r.suffix ? `${r.role}-${r.suffix}` : String(r.role), path, x.act.hostJobs());
    if (saved.count + saved.same > 0) extra = { rescued: saved.dest };
    if (saved.count > 0) store.event("pages_rescued", { project: String(r.project), squad: String(r.squad), member: wt,
      payload: { wt, path, dest: saved.dest, count: saved.count, bytes: saved.bytes, same: saved.same, capped: saved.capped, listed: saved.listed, files: saved.files.slice(0, 20), ...(pass > 1 ? { pass } : {}) } });
    if (!saved.ok) {
      recordLeftover(store, r, wt, path, branch || "unknown", `rescue failed: ${saved.why}`, [], 0, 0, extra);
      finish("leftover kept (rescue failed)");
      return { done: true, result: "left: rescue-failed" };
    }
    return new Set(saved.secured);
  };
  const secured1 = await rescue(1);
  if (!(secured1 instanceof Set)) return secured1;
  // A dirty or unpushed tree is kept as a leftover, untouched; `tidied` says the close-time tidy ran.
  type Clean = { dirty: number; unpushed: number; secured: number; files: string[] };
  const check = async (tidied: boolean, secured: Set<string>): Promise<Result | Clean> => {
    let probe;
    try { probe = await probeOn(host, path, 60_000, { secured }, x.act.hostJobs()); } catch (e) { probe = { code: 1, out: "", err: (e as Error).message }; }
    if (probe.code !== 0) {
      recordLeftover(store, r, wt, path, branch || "unknown", "unknown (probe failed)", [], 0, 0, extra);
      finish("leftover kept (probe failed)");
      return { done: true, result: "left: probe-failed" };
    }
    const lines = probe.out.split("\n"), [d, u, k] = lines[0].split("\t");
    const dirty = Number(d || 0), unpushed = Number(u || 0), files = lines.slice(1).filter(Boolean);
    if (dirty > 0 || unpushed > 0) {
      const reason = `kept: ${dirty} uncommitted, ${unpushed} unpushed`;
      recordLeftover(store, r, wt, path, branch || "unknown", tidied ? `${reason} (after cleanup_on_close)` : reason, files, dirty, unpushed, extra);
      // A side host's folder cannot be compared with main from here: it keeps its card.
      const quiet = squadEnd(store, String(r.project), String(r.squad)) === "squad-closed" || (!side && !dirty && await commitsHoldNothing(path, unpushed));
      if (!quiet) await workLeft(x, r, wt, path, branch, files, dirty, unpushed);
      finish("leftover kept");
      return { done: true, result: dirty > 0 ? "left: dirty" : "left: unpushed" };
    }
    return { dirty, unpushed, secured: Number(k || 0), files };
  };
  const first = await check(false, secured1);
  if (!("files" in first)) return first;
  const block = actionBlock(store, a);
  if (block) return { wait: block };
  // exposed-cleanup U2: end what this worktree exposed and run its stop commands before the tree goes.
  const stops = removalHold(store, String(r.project), wt, suspended ? "worktree-removed" : "owner-gone", at);
  if (stops) return { wait: stops };
  if (contract) {
    // No backend drops a contract terminal with its tree (Orca's worktree-rm does): one left open keeps it.
    const c = await contractCloseTerminals(a, x, w);
    // The seat's pause/generation fence, as for the removal below: not a refusal.
    if (c.code !== 0) return c.err.startsWith("activity:") ? { wait: "activity changed before the terminal close" } : { retry: errOf(c, "terminal.close") };
  } else await x.act.orca.run("terminal-close-worktree", [`id:${wt}`], { env: x.act.childActivity(x.store, a) });
  // U1 (KTD10): the project's cleanup_on_close, then stop what is still running in the tree, then probe again.
  const tidy = side ? null : await closeTidy.before(a, x, path);
  const secured2 = await rescue(2);
  if (!(secured2 instanceof Set)) return secured2;
  const again = await check(true, secured2);
  if (!("files" in again)) return again;
  const { dirty, unpushed, files } = again;
  // Only the secured copies are left: git refuses untracked files without force (the branch stays either way).
  const force = again.secured > 0;
  const env = { env: x.act.childActivity(x.store, a) };
  const rm = contract ? await contractRemoveTree(a, x, w, force) : await x.act.orca.run("worktree-rm", [`id:${wt}`, ...(force ? ["force"] : [])], env);
  if (rm.code === 75) return { wait: "activity changed before removal" };   // the backend's pause/generation fence: not a refusal
  if (rm.code !== 0) {
    recordLeftover(store, r, wt, path, branch || "unknown", `worktree-rm refused: ${rmRefusal(rm.out, rm.err)}`, files, dirty, unpushed, extra);
    finish("leftover kept (worktree-rm refused)");
    return { done: true, result: "left: rm-refused" };
  }
  if (tidy) await closeTidy.after(a, x, path, tidy);
  finish("archived: worktree removed");
  return { done: true, result: "removed: clean, pushed" };
}

const close: Fulfiller = {
  name: "close",
  kinds: ["member.close"],
  run: () => [],

  // A remove refused before the fences let it past its own pause stands under the plain episode and payload
  // for good (the board's Dismiss leaves the row): this fact lapses it once, so the loop tries it again.
  fingerprint: (a) => ({ episode: a.episode, payload: a.payload ?? null, ...(removalStep(a) ? { fence: "removal" } : {}) }),

  stale(a, x) {
    const r = rowOf(x, a);
    if (!r || r.status === "gone" || isCancel(x.store, r)) return true;
    const v = view(x.store, r);
    if (!v || !CLOSE_VIEWS.includes(v)) return true;
    const phase = payloadOf<"member.close">(a)?.phase;
    if (phase === "stop") {
      if (v === "suspended") return true;   // the pause flow closes a suspended agent first
      if (presence(x, r) !== "running") return true;
      // A unit-derived archived view (its own wish still running) waits until the member is
      // not working or waiting, as lifecycle 1c's retire did; the decider re-emits it then.
      const squadArchived = effective(x.store, r).why === "squad";   // the decider's own test (pause.ts effective)
      return closeBusy(x.store, r) && !["stopped", "gone"].includes(String(r.want ?? "")) && !squadArchived;
    }
    // A remove names why it is stale (`stale: <reason>` in the drop); the decider retries it (close-drift removeRetry).
    // slow-archiving-investigation U1: the agent is gone by the decider's own answer (decide.ts reality(), which
    // sent this remove only on `none`), not raw presence: Orca's old dispatch can hold presence at running for
    // minutes after a walk read since the stop found no agent. Anything but `none` now (the walk found the
    // agent again, a start, an unreadable walk) is dropped and retried.
    if (phase === "remove") {
      if (v === "stopped") return "view stopped";
      if (!r.wt) return "no worktree";
      const real = reality(x.store, r, x.now);
      return real === "none" ? false : `agent ${real}`;
    }
    return true;
  },

  ready(a, x) {
    if (payloadOf<"member.close">(a)?.phase !== "stop") return true;
    const r = rowOf(x, a), m = r ? memberOf(x.store, { id: Number(r.id) }) : null;
    return !!m && (onContract(x.store, m.project, m.squad, m.host) || !!x.store.get("coordinators", { project: m.project, squad: m.squad })?.handle);
  },

  async exec(a, x): Promise<Result> {
    const r = rowOf(x, a);
    if (!r) return { dropped: "member gone" };
    const phase = payloadOf<"member.close">(a)?.phase;
    if (phase === "remove") return { background: remove(a, x, r) };
    const { store, now: at } = x, m = memberOf(store, { id: Number(r.id) });
    if (!m?.wt) return { dropped: "no worktree" };
    const keep = String(store.get("coordinators", { project: m.project, squad: m.squad })?.handle ?? "");
    // U11: a squad on a contract backend has no coordinator: its stop closes the member's terminals.
    if (!keep && !onContract(store, m.project, m.squad, m.host)) return { wait: "no coordinator pane" };
    const run = String(store.get("squads", { project: m.project, topic: m.squad })?.run_id ?? "");
    const makeSeat = (op: string) => x.act.seat(store, m.project, m.squad, `close:${a.episode}:${op}`, m.wt, at, null, undefined, m.host);
    const res = await x.act.driver(makeSeat("worker-stop"), m.agent).stop(makeSeat, m, run, keep);
    if (!res.ok) return { retry: res.error ?? "stop failed" };
    // slow-archiving-investigation U1: when the stop's call went out (its tick, as fulfil/member.ts records on
    // `member_stopped`), so the first walk read after it that finds no agent proves the agent gone
    // (lastStopSent, walkedGone) and the decider sends the remove then, not GONE_MIN later.
    const sentAt = Number((store.db.query("SELECT at FROM orca_calls WHERE key = ? ORDER BY id DESC LIMIT 1")
      .get(`close:${a.episode}:${stopOp(store, m.project, m.squad, m.host)}`) as Row | null)?.at ?? 0);
    const why = payloadOf<"member.close">(a)?.why ?? view(store, r) ?? "stopped";
    store.event("member_closed", { project: m.project, squad: m.squad, member: m.wt, payload: { id: m.id, why, phase: "stop", sent_at: sentAt } });
    if (why === "stopped") store.upsert("members", { id: m.id }, { want_result: "done: stopped", updated_at: at });
    return { done: true, result: { stopped: m.wt, why } };
  },
};
export default close;
