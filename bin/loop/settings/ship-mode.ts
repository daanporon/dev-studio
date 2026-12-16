// ship-mode.ts — a project's ship mode as the loop reads it from loop.db (config rows), in a module of its own so a
// squad helper (squad/host-requeue.ts startSpec) reads it without importing the picker. bin/lib/operator.ts shipMode
// is the same rule over the settings files, for the commands.
import type { Store } from "../core/store.ts";

// ds_ship_mode: the project's ship-mode, else the first projects.conf selector that is the label or
// part of the repo, else ce-pipeline.
export function shipMode(store: Store, project: string, repo: string | null): string {
  const own = store.get("config", { project, file: "ship-mode", key: "mode" })?.value;
  if (own) return String(own).trim();
  const rows = store.db.query("SELECT key, value FROM config WHERE project = '' AND file = 'projects.conf' ORDER BY rowid").all() as { key: string; value: string }[];
  for (const r of rows) {
    const mode = String(r.value ?? "").split(/\s+/)[0];
    if (mode && (r.key === project || (repo && repo.includes(r.key)))) return mode;
  }
  return "ce-pipeline";
}

/** Whether a role's new worktree in this project starts at origin's default branch (`fresh`, io/worktrees.ts
 *  freshBase): every ship mode but local-only, whose work is never pushed, so origin is not its newest. */
export const startsFresh = (store: Store, project: string, repo: string | null): boolean => shipMode(store, project, repo) !== "local-only";
