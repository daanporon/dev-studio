// ext-ref.ts — what a unit can wait on outside its own squad (`ext_deps`): one parser and one "is it done".
//
//   <squad>/<slug>     another squad's unit in this project: done when that unit is, live or archived.
//   owner/repo#12      a GitHub PR (its URL is taken too): done when the PR is merged. A unit slug never holds
//                      a `#`, so the two cannot be mistaken for each other.
//
// Whatever was typed is stored as `text`, so a PR's URL and its short form are one ref. The loop's GitHub
// observer looks the PRs up (observers/github.ts targets()) and `observed_prs` holds the answer: a PR with no
// answer yet is "not read yet", which is neither done nor missing.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Row, Store } from "../core/store.ts";
import { prRef } from "./running-hold.ts";

export type ExtRef = { kind: "unit"; squad: string; slug: string; text: string } | { kind: "pr"; ref: string; text: string };
export type PrState = "merged" | "open" | "closed" | "missing" | "not read yet";
export const EXT_REF_FORMS = "<squad>/<slug>, or a GitHub PR as <owner>/<repo>#<n> or its URL";

/** The ref a person typed or a unit stores, or null when it is neither a unit nor a PR. */
export function parseExtRef(v: string): ExtRef | null {
  const s = v.trim(), pr = prRef(s);
  if (pr) return { kind: "pr", ref: pr, text: pr };
  const parts = s.split("/");
  if (s.includes("#") || parts.length !== 2 || parts.some((p) => p === "" || p.startsWith("."))) return null;
  return { kind: "unit", squad: parts[0], slug: parts[1], text: s };
}

/** The GitHub page of a PR ref (`owner/repo#12`). */
export const prRefUrl = (ref: string): string => `https://github.com/${ref.replace("#", "/pull/")}`;

/** How a PR stands, from its `observed_prs` row (null: the loop has not read it). */
export function prState(row: Row | null | undefined): PrState {
  if (!row) return "not read yet";
  if (row.state === "MERGED") return "merged";
  if (row.detail === "missing") return "missing";
  return row.state === "CLOSED" ? "closed" : row.state === "OPEN" ? "open" : "not read yet";
}
export const prRefState = (store: Store, project: string, ref: string): PrState => prState(store.get("observed_prs", { project, ref }));

/** Whether a status (a PrState, or a unit's: `closed-done` is done in a closed squad) ends the wait. */
export const extStatusDone = (status: string): boolean => status === "done" || status === "closed-done" || status === "merged";

// The archived squads' done units (squad-state.sh ext_status reads the same files).
function archivedDone(root: string, project: string, squad: string, slug: string): boolean {
  const dir = join(root, project, "archive");
  if (!existsSync(dir)) return false;
  for (const f of readdirSync(dir)) {
    if (!f.startsWith(`${squad}-`) || !f.endsWith(".json")) continue;
    try {
      const a = JSON.parse(readFileSync(join(dir, f), "utf8")) as { topic?: string; units?: { slug?: string; status?: string }[] };
      const mine = (a.topic ?? "") === squad || (!a.topic && /^\d{8}-\d{6}\.json$/.test(f.slice(squad.length + 1)));
      if (mine && (a.units ?? []).some((u) => u.slug === slug && u.status === "done")) return true;
    } catch { /* a torn archive counts for nothing */ }
  }
  return false;
}

/** Whether a stored ref is done; one that does not parse never is. */
export function extDone(store: Store, project: string, text: string): boolean {
  const r = parseExtRef(text);
  if (!r) return false;
  if (r.kind === "pr") return prRefState(store, project, r.ref) === "merged";
  return store.get("units", { project, squad: r.squad, slug: r.slug })?.status === "done" || archivedDone(store.root, project, r.squad, r.slug);
}

/** Why a ref will not get done by itself: nothing has it, or its PR was closed without merging. Null: it still can. */
export function extProblem(store: Store, project: string, text: string): "missing" | "closed" | null {
  const r = parseExtRef(text);
  if (!r) return "missing";
  if (r.kind === "pr") { const st = prRefState(store, project, r.ref); return st === "missing" || st === "closed" ? st : null; }
  return store.get("units", { project, squad: r.squad, slug: r.slug }) || archivedDone(store.root, project, r.squad, r.slug) ? null : "missing";
}
