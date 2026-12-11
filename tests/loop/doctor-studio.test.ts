// doctor-studio.test.ts — post-reboot-system-check U4: the doctor's `studio` check warns once for a project whose Studio is
// not adopted, says nothing for one whose Studio runs, and leaves test-named projects out.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { studioChecks } from "../../bin/loop/fulfil/doctor.ts";
import { open, type Store } from "../../bin/loop/core/store.ts";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

test("one warn for the project with a gone Studio, none for a live one or a test project", () => {
  const root = mkdtempSync(join(tmpdir(), "zzdoctorstudio-")); temps.push(root);
  const store = open(root); stores.push(store);
  const now = 1_700_000_000;
  for (const [label, wt, term] of [["alive", "wt-a", true], ["gone-proj", "wt-b", false], ["zztest-x", "wt-c", false]] as const) {
    store.upsert("projects", { label }, { studio_wt: wt, doc: "{}", observed_at: now });
    if (term) {
      store.upsert("observed_terminals", { project: label, wt, handle: "t1" }, { title: "claude", doc: JSON.stringify({ identity: "claude" }), observed_at: now });
      store.upsert("members", { project: label, squad: "_studio", wt }, { role: "studio", suffix: "", handle: "t1", agent: "claude", observed_at: now, updated_at: now });
    }
  }
  const out = studioChecks(store);
  expect(out.length).toBe(1);
  expect(out[0]).toMatchObject({ check: "studio", status: "warn" });
  expect(out[0]!.detail).toContain("no Studio running for gone-proj since ");
  expect(out[0]!.fix).toBe("press Start Studio on the board's Needs you card, or run `ds up gone-proj`");
});
