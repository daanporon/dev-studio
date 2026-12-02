// close-against-reality-run.test.ts — the case of close-against-reality.test.ts that reads a Run's dispatches
// (dispatchRuns). Split from close-against-reality.test.ts (orca-backend-alternatives U17b): it needs an Orca Run,
// so it goes with that code in U18 (docs/backends/tests-to-delete.txt).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchRuns } from "../../bin/loop/observers/orca.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";

const T = 1_800_000_000;
const roots: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
function fixture(squad: Row = { status: "suspended", want: "suspended" }): Store {
  const root = mkdtempSync(join(tmpdir(), "u231-")); roots.push(root);
  const s = open(root); stores.push(s);
  s.upsert("projects", { label: "p" }, { observed_at: 1 });
  s.upsert("squads", { project: "p", topic: "one" }, { run_id: "run_one", repo: "path:/fake", observed_at: 1, updated_at: 1, ...squad });
  s.upsert("episodes", { project: "p", subject: "seed", kind: "wish_seed" }, { state: "done", started_at: T, observed_at: T, source: "loop" });
  return s;
}
function member(s: Store, role: string, wt: string, set: Row = {}): Row {
  s.upsert("members", { project: "p", squad: "one", role, suffix: "" }, { wt, status: "running", want: "running", observed_at: 1, updated_at: 1, ...set });
  return s.get("members", { project: "p", squad: "one", role, suffix: "" })!;
}

describe("presence: a stale dispatch is no evidence", () => {
  test("a squad wished gone with a member wt keeps getting dispatch reads; one without does not", () => {
    const s = fixture({ status: "running", want: "gone" });
    s.upsert("observed_workers", { project: "p", wt: "r::/x/lead" }, { observed_at: T });
    member(s, "lead", "r::/x/lead", { want: "gone", started: new Date((T - 7200) * 1000).toISOString() });
    expect(dispatchRuns(s, "p", T)).toEqual([{ run: "run_one", wts: ["r::/x/lead"] }]);
    s.db.run("UPDATE members SET wt = NULL, status = 'gone'");
    expect(dispatchRuns(s, "p", T)).toEqual([]);
  });
});
