// display-name.ts — a squad's display name (rename-squads-option U1): one rule that `squad-state.sh set-name`, the board's
// `api/squad-name` and `ds rename` all use, so no front accepts what another refuses. The name is a label over the
// topic slug, which stays the squad's key everywhere; empty or absent means "show the slug".
import type { Row, Store } from "../core/store.ts";

export const SQUAD_NAME_MAX = 60;

// The name as it is stored ("" clears it), or why it is refused. A name is trimmed; it is one line with no control
// characters, at most SQUAD_NAME_MAX characters.
export function squadName(raw: unknown): { ok: true; name: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "the name is text" };
  const name = raw.trim();
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(name)) return { ok: false, error: "a squad name is one line with no control characters" };
  if ([...name].length > SQUAD_NAME_MAX) return { ok: false, error: `a squad name is at most ${SQUAD_NAME_MAX} characters` };
  return { ok: true, name };
}

// Why a squad cannot be renamed now, or null: it has a live row (a doc, not closed), is not the Studio's pseudo-squad and
// has no close in flight. The loop's `want` on the squad row is the close wish.
export function renameRefusal(s: Store, project: string, topic: string): string | null {
  if (topic === "_studio") return "the Studio has no name to change";
  const q = s.db.query("SELECT doc, status, want FROM squads WHERE project = ? AND topic = ?").get(project, topic) as Row | null;
  if (!q || q.doc == null) return `no squad ${project}/${topic}`;
  if (String(q.status ?? "") === "closed") return `squad ${project}/${topic} is closed`;
  if (String(q.want ?? "") === "gone") return `squad ${project}/${topic} is being closed`;
  return null;
}

// One open `squad-rename` request per squad: the id of the one waiting, or null.
export function openRename(s: Store, project: string, topic: string): number | null {
  const r = s.db.query("SELECT id FROM requests WHERE kind = 'squad-rename' AND project = ? AND squad IS ? AND done_at IS NULL").get(project, topic) as Row | null;
  return r ? Number(r.id) : null;
}
