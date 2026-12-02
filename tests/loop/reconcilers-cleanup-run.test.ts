// reconcilers-cleanup-run.test.ts — the keep-set source of reconcilers-cleanup.test.ts that is an Orca Run's
// coordinator pane. Split from reconcilers-cleanup.test.ts (orca-backend-alternatives U17b): the coordinators
// table goes with the Run code in U18 (docs/backends/tests-to-delete.txt).
import { expect, test } from "bun:test";
import { reconcile } from "../../bin/loop/reconcilers/cleanup.ts";
import type { Store } from "../../bin/loop/core/store.ts";
import { project, store, UID } from "./cleanup-fixture.ts";

const AT = 2_000_000_000, H = 3600;
const WT = "r::/w/ds-p-u1", PATH = "/w/ds-p-u1";
type Seed = { project?: string; class: string; key: string; path?: string; mtime?: number; first_seen?: number; orphaned_since?: number | null;
  verdict?: string | null; facts?: Record<string, unknown> };
function seed(s: Store, r: Seed): void {
  s.db.query(`INSERT INTO observed_cleanup (project, class, key, path, size_kb, mtime, first_seen, orphaned_since, verdict, facts, observed_at)
    VALUES (?, ?, ?, ?, 10, ?, ?, ?, ?, ?, ?)`).run(r.project ?? "p", r.class, r.key, r.path ?? r.key, r.mtime ?? null, r.first_seen ?? AT,
    r.orphaned_since ?? null, r.verdict ?? null, JSON.stringify(r.facts ?? {}), AT);
}
function scan(s: Store, psError: string | null = null): void {
  s.db.query("INSERT OR REPLACE INTO observed_cleanup_scan (host, started_at, ms, entries, ps_error, loose_count, loose_kb, observed_at) VALUES ('h', ?, 1, 1, ?, 0, 0, ?)")
    .run(AT, psError, AT);
}
const verdict = (s: Store, key: string) => (s.db.query("SELECT verdict FROM observed_cleanup WHERE key = ?").get(key) as { verdict: string }).verdict;
const clean = { exists: true, probe: { dirty: 0, unpushed: 0, unique: 0, detached: false } };

test("a coordinator alone keeps the worktree", () => {
  const s = store();
  project(s, "p");
  scan(s);
  seed(s, { class: "d", key: `entity:${WT}`, path: PATH, first_seen: AT - 30 * H, facts: { entity: WT, wt_id: WT, wt: PATH, ...clean } });
  s.upsert("coordinators", { project: "p", squad: "q" }, { wt: WT, run_id: "run_x", handle: "h", created_at: 1 });
  reconcile({ store: s, project: "p", tick: 1, now: AT, fired: [], poked: new Set() }, UID);
  expect(verdict(s, `entity:${WT}`)).toBe("live member");
});
