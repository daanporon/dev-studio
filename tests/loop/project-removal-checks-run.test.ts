// project-removal-checks-run.test.ts — the case of project-removal-checks.test.ts with an Orca Run's
// coordinator panes on the Studio's worktree and the repo clone. Split from project-removal-checks.test.ts
// (orca-backend-alternatives U17b): the coordinators table goes with the Run code in U18
// (docs/backends/tests-to-delete.txt).
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { removalBlockers } from "../../bin/loop/squad/project-removal.ts";

const T = 1_800_000_000, P = "acme";
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function rig() {
  const dir = mkdtempSync(join(tmpdir(), "zzremoval-"));
  temps.push(dir);
  const root = join(dir, "state");
  mkdirSync(join(root, P, "squads"), { recursive: true });
  const s = open(root);
  stores.push(s);
  const put = (table: string, row: Row) => {
    const full: Row = { observed_at: T, updated_at: T, ...row };
    const cols = Object.keys(full).filter((c) => s.columns(table).has(c));
    s.db.run(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, cols.map((c) => full[c] as string));
  };
  // A worktree folder; the id is Orca's `<uuid>::<path>`.
  const folder = (name: string) => { const p = join(dir, name); mkdirSync(p, { recursive: true }); return p; };
  const wt = (path: string) => `u1::${path}`;
  const absent = (name: string) => wt(join(dir, name));
  const studio = folder("studio");
  put("projects", { label: P, studio_wt: wt(studio), home_repo: `path:${folder("repo")}` });
  put("members", { project: P, squad: "_studio", role: "studio", wt: wt(studio), status: "running", want: "running" });
  put("observed_workers", { project: P, wt: wt(studio), presence: "running" });
  const squad = (topic: string, row: Row = {}) => put("squads", { project: P, topic, ...row });
  const member = (sq: string, role: string, row: Row = {}) => put("members", { project: P, squad: sq, role, ...row });
  const worker = (id: string, row: Row = {}) => put("observed_workers", { project: P, wt: id, presence: "running", ...row });
  const blockers = () => removalBlockers(s, P);
  return { s, root, dir, put, folder, wt, absent, studio, squad, member, worker, blockers };
}

test("a coordinator on the Studio's worktree or the repo clone never blocks", () => {
  const r = rig();
  r.put("worktrees", { host: "local", path: r.studio, provider: "orca", created_at: T, project: P, squad: "_studio", role: "studio" });
  r.put("coordinators", { project: P, squad: "old", run_id: "r1", handle: "h", created_at: T, wt: r.wt(r.studio) });
  r.put("coordinators", { project: P, squad: "older", run_id: "r2", handle: "h", created_at: T, wt: r.wt(join(r.dir, "repo")) });
  r.squad("old", { status: "closed" });
  r.member("old", "lead", { wt: r.wt(r.studio) });
  expect(r.blockers()).toEqual([]);
});
