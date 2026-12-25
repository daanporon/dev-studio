// squad/chat-reopen.ts — a `done` squad the operator chats is running again, so the loop treats it
// like any other (account switching included), and is set `done` again by the loop once it is quiet.
// The mark is one episodes row per squad (subject the squad, kind `squad:chat-reopen`): `started_at` is
// the last chat, `episode_key` the units and plans the squad had when it was reopened. It tells step 10
// of lifecycle.ts this squad apart from one its Lead is still wrapping up: only a marked squad is ever
// set `done` by the loop. A new unit or plan ends the mark; the Lead then closes the squad as usual.
import { appendJournal, journalFile } from "../../commands/journal-ts.ts";
import { squadDoc } from "../db/export-json.ts";
import { waiting } from "../messages/questions.ts";
import { UNREAD } from "../messages/messages.ts";
import { limitInt } from "../settings/limits.ts";
import type { Row, Store } from "../core/store.ts";
import { idleSince } from "./member-state.ts";
import { writeSquadDoc } from "./proposals.ts";

export const REOPEN_KIND = "squad:chat-reopen";
const HUBS = ["lead", "thinker"];

const markOf = (store: Store, project: string, topic: string): Row | null =>
  store.get("episodes", { project, subject: topic, kind: REOPEN_KIND });
const end = (store: Store, row: Row): void => { store.db.run("DELETE FROM episodes WHERE id = ?", [Number(row.id)]); };
const squadRow = (store: Store, project: string, topic: string): Row | null =>
  store.db.query("SELECT * FROM squads WHERE project = ? AND topic = ? AND doc IS NOT NULL").get(project, topic) as Row | null;

const unitsOf = (store: Store, project: string, topic: string): Row[] =>
  store.db.query("SELECT slug, status, plan, hold FROM units WHERE project = ? AND squad = ? ORDER BY slug").all(project, topic) as Row[];
// A held planned unit is not open: it leaves a done squad done (reopenDone, squad-state.ts).
const isOpen = (u: Row): boolean => u.status !== "done" && u.status !== "cancelled" && !((u.status ?? "planned") === "planned" && u.hold);
const testerUp = (store: Store, project: string, topic: string): boolean =>
  !!store.db.query("SELECT 1 FROM members WHERE project = ? AND squad = ? AND role = 'tester' AND COALESCE(status, '') != 'gone' AND COALESCE(want, '') != 'gone'").get(project, topic);

function fingerprint(store: Store, project: string, topic: string): string {
  const approved = squadDoc(store, project, topic)?.approved_plans;
  return JSON.stringify({
    units: unitsOf(store, project, topic).map((u) => [u.slug, u.plan ?? null]),
    plans: (Array.isArray(approved) ? approved.map(String) : []).sort(),
  });
}

function setStatus(store: Store, project: string, topic: string, status: string, what: string, why: string): void {
  writeSquadDoc(store, project, topic, (d) => { d.status = status; }, { cmd: "set-status", args: [status] });
  try { appendJournal(journalFile(store.root, project, topic, "lead"), "decision", what, why); }
  catch (e) { store.event("plugin_error", { project, payload: { plugin: "chat-reopen", error: `journal: ${e instanceof Error ? e.message : String(e)}` } }); }
}

// The operator's chat to `role` of this squad. A Lead or Thinker of a `done` squad that is not being closed
// reopens it; a later chat to a squad reopened this way starts its idle time again.
export function reopenOnChat(store: Store, project: string, topic: string, role: string, now: number): void {
  if (!HUBS.includes(role)) return;
  store.tx(() => {
    const s = squadRow(store, project, topic);
    if (!s || s.want === "gone") return;
    const mark = markOf(store, project, topic);
    const k = { project, subject: topic, kind: REOPEN_KIND };
    if (s.status === "done") {
      setStatus(store, project, topic, "running", "squad set back to running", "the operator chatted this done squad; the loop sets it done again once it is quiet");
      store.upsert("episodes", k, { squad: topic, started_at: now, episode_key: fingerprint(store, project, topic), state: "open", source: "loop", observed_at: now });
    } else if (mark) store.upsert("episodes", k, { started_at: now, observed_at: now });
  });
}

// The Lead and every Thinker that is still a member sits idle for `idleS`.
function hubsIdle(store: Store, project: string, topic: string, now: number, idleS: number): boolean {
  const hubs = store.db.query(`SELECT role, wt, placed_at, started, host FROM members WHERE project = ? AND squad = ? AND role IN ('lead', 'thinker')
    AND COALESCE(status, '') != 'gone' AND COALESCE(want, '') != 'gone'`).all(project, topic) as Row[];
  if (!hubs.some((m) => m.role === "lead")) return false;
  return hubs.every((m) => {
    const w = store.db.query("SELECT state, since, walk, walk_none_at FROM observed_workers WHERE project = ? AND wt = ? AND gone_at IS NULL").get(project, String(m.wt)) as Row | null;
    if (!w || w.state === "working" || w.state === "waiting") return false;
    const since = idleSince(m, w);
    return since != null && now - since >= idleS;
  });
}

// The squad is still the one a chat reopened: not set `done` since, not being closed (a squad spawned under
// the same topic later must not inherit the mark), no unit open, the same units and plans.
// The board shows it as `thinking` while this holds.
export function reopened(store: Store, project: string, topic: string): boolean {
  const mark = markOf(store, project, topic);
  if (!mark) return false;
  const s = squadRow(store, project, topic);
  return !!s && s.status !== "done" && s.want !== "gone" && !unitsOf(store, project, topic).some(isOpen) && fingerprint(store, project, topic) === mark.episode_key;
}

// Step 10 for one squad: true while it is reopened on a chat, so no wrap-up poke goes to it. Sets it `done`
// again once no unit is open and no Tester is up, no question is open, nothing waits for the Lead or a Thinker, and
// both have been idle for reopen_idle_min.
export function chatReopened(store: Store, project: string, topic: string, now: number): boolean {
  const mark = markOf(store, project, topic);
  if (!mark) return false;
  if (!reopened(store, project, topic)) { end(store, mark); return false; }
  const s = squadRow(store, project, topic)!;
  const idleS = limitInt(store, project, "reopen_idle_min", 60) * 60;
  if (s.status !== "running" || now - Number(mark.started_at) < idleS) return true;
  if (testerUp(store, project, topic) || waiting(store, project, topic).length || !hubsIdle(store, project, topic, now, idleS)) return true;
  if (store.db.query(`SELECT 1 FROM messages m WHERE m.project = ? AND m.squad = ? AND m.to_role IN ('lead', 'thinker') AND ${UNREAD} LIMIT 1`).get(project, topic)
    || store.db.query("SELECT 1 FROM requests r JOIN members m ON m.project = r.project AND m.wt = r.member WHERE r.project = ? AND r.squad = ? AND r.kind = 'chat' AND r.done_at IS NULL AND m.role IN ('lead', 'thinker') LIMIT 1").get(project, topic)) return true;
  store.tx(() => {
    setStatus(store, project, topic, "done", "squad set to done", "reopened on an operator chat and quiet since: no unit or question open (the loop did this)");
    end(store, mark);
  });
  return true;
}
