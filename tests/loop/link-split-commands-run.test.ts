// link-split-commands-run.test.ts — the Run half of link-split-commands.test.ts (split by U17): main's check of an
// orch.sh call from a side member that names a Run. It goes with the Run code in U18 (docs/backends/tests-to-delete.txt).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { checkCall, EXIT } from "../../bin/link/forward-table.ts";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

const STAMPS: Row = { observed_at: 100, updated_at: 100, created_at: 100 };
function put(s: Store, table: string, ...rows: Row[]): void {
  const cols = s.columns(table);
  for (const r of rows) {
    const row: Row = { ...Object.fromEntries(Object.entries(STAMPS).filter(([k]) => cols.has(k))), ...r };
    const ks = Object.keys(row);
    s.db.run(`INSERT INTO ${table} (${ks.join(", ")}) VALUES (${ks.map(() => "?").join(", ")})`, ks.map((k) => row[k] as never));
  }
}

const B1 = "realp/sq/builder-u1";
function store(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzsplit-")); temps.push(d);
  const s = open(d); stores.push(s);
  put(s, "projects", { label: "realp", home_repo: "/r/realp" });
  put(s, "squads", { id: 1, project: "realp", topic: "sq", status: "active" });
  put(s, "members",
    { id: 1, project: "realp", squad: "sq", role: "lead", suffix: "", wt: "local::/w/lead", host: "local", status: "running", gen: "g0" },
    { id: 2, project: "realp", squad: "sq", role: "builder", suffix: "u1", wt: "s1::/w/b1", host: "s1", status: "running", gen: "g1" });
  return s;
}
const call = (s: Store, argv: string[]) => checkCall(s, "s1", { argv, member: B1, gen: "g1", facts: undefined });

describe("main's checks of a side member's orch.sh call on a Run", () => {
  test("orch.sh run-coordinator is refused", () => {
    expect(call(store(), ["orch-ts", "run-coordinator"])).toMatchObject({ ok: false });
  });

  test("orch.sh send, send-worker and ask reach only the member's own project", () => {
    const s = store();
    put(s, "squads", { id: 2, project: "otherp", topic: "oq", status: "active", run_id: "run_other" });
    put(s, "members", { id: 4, project: "otherp", squad: "oq", role: "builder", suffix: "x", wt: "local::/w/other", host: "local", status: "running", gen: "g4" });
    s.db.run("UPDATE squads SET run_id = 'run_own' WHERE id = 1");
    expect(call(s, ["orch-ts", "send", "run_own", "subj", "body"])).toMatchObject({ ok: true });
    expect(call(s, ["orch-ts", "send-worker", "/w/lead", "subj", "body"])).toMatchObject({ ok: true });
    expect(call(s, ["orch-ts", "send", "run_other", "subj", "body"])).toMatchObject({ ok: false, code: EXIT.refused });
    expect(call(s, ["orch-ts", "ask", "run_other", "q"])).toMatchObject({ ok: false, code: EXIT.refused });
    expect(call(s, ["orch-ts", "send-worker", "/w/other", "subj", "body"])).toMatchObject({ ok: false, code: EXIT.refused });
  });
});
