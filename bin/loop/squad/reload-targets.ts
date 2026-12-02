// reload-targets.ts — who a project reload reaches: the one selection `ds notify-squads` (/ds-reload) and
// the board's Reload share. Open squads come from the `squads` table, whatever their backend, and members
// from the loop's own rows. A closed or gone squad is history and is not listed; a suspended one and one
// with no live member are listed with why they are skipped. The Studio's own row is the caller's business.
import type { Row, Store } from "../core/store.ts";

export const newestPerRole = (rows: Row[]) => {
  const seen = new Map<string, Row>();
  for (const m of rows) { const k = `${m.squad}/${m.role}/${m.suffix ?? ""}`; if (!seen.has(k) || Number(m.id) > Number(seen.get(k)!.id)) seen.set(k, m); }
  return [...seen.values()];
};

export type ReloadSquad = { topic: string; members: Row[]; skipped?: string };

export function reloadTargets(store: Store, project: string): ReloadSquad[] {
  const squads = store.db.query(`SELECT topic, status FROM squads WHERE project = ? AND topic != '_studio'
    AND COALESCE(status, '') NOT IN ('closed', 'gone', 'archived') ORDER BY topic`).all(project) as Row[];
  return squads.map((q) => {
    const topic = String(q.topic);
    if (q.status === "suspended") return { topic, members: [], skipped: "suspended" };
    const rows = store.db.query("SELECT * FROM members WHERE project = ? AND squad = ? ORDER BY id").all(project, topic) as Row[];
    const members = newestPerRole(rows.filter((m) => m.want !== "gone" && m.status !== "gone"));
    if (members.length) return { topic, members };
    return { topic, members, skipped: rows.length ? "no live member" : "not started yet" };
  });
}
