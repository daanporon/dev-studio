// proposal-show.test.ts — proposal-discuss U4: `ds proposal show`, the read the Studio makes for a Discuss message.
// A copy of tests/fixtures/loop/state whose squad fx/demo holds proposal s1, plus one project-level proposal.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { open } from "../../bin/loop/core/store.ts";
import { dismissProjectProposal, fileProjectProposal } from "../../bin/loop/squad/project-proposals.ts";

const ROOT = join(import.meta.dir, "..", "..");
const d = mkdtempSync(join(tmpdir(), "zzps-"));
let open1 = "", gone = "";

beforeAll(() => {
  cpSync(join(ROOT, "tests", "fixtures", "loop", "state"), d, { recursive: true });
  const file = join(d, "fx", "squads", "demo.json"), doc = JSON.parse(readFileSync(file, "utf8"));
  doc.proposed_squads = [{ id: "s1", topic: "fix-one", from: "thinker", status: "proposed", type: "feature", start: "plan",
    autonomy: "lfg", framing: "Fix the export.\n\n- keep \u001b[31mthe header" }];
  writeFileSync(file, JSON.stringify(doc));
  const s = open(d);
  try {
    importJson(s);
    const file1 = (slug: string) => {
      const out = fileProjectProposal(s, "fx", { slug, framing: `Linear ticket ${slug}: the whole text` }, "linear") as { id?: string };
      if (!out.id) throw new Error("not filed: " + JSON.stringify(out));
      return out.id;
    };
    open1 = file1("prd-1");
    gone = file1("prd-2");
    dismissProjectProposal(s, "fx", gone, "not now");
  } finally { s.close(); }
});
afterAll(() => rmSync(d, { recursive: true, force: true }));

function show(...args: string[]) {
  const p = Bun.spawnSync([join(ROOT, "bin", "ds"), "proposal", "show", ...args], { env: { ...process.env, DS_STATE_ROOT: d } });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

test("a squad's proposal prints its proposer, how it starts and its whole brief, with no control characters", () => {
  const r = show("fx", "demo", "s1");
  expect(r.code).toBe(0);
  expect(r.out).toBe(["proposal: s1", "slug: fix-one", "proposed by: fx/demo thinker", "status: proposed", "type: feature", "start: plan",
    "autonomy: lfg", "", "brief:", "Fix the export.", "", "- keep [31mthe header", ""].join("\n"));
});

test("a project-level proposal is read with topic -", () => {
  const r = show("fx", "-", open1);
  expect(r.code).toBe(0);
  expect(r.out).toStartWith(`proposal: ${open1}\n`);
  expect(r.out).toContain("proposed by: Linear\n");
  expect(r.out).toContain("brief:\nLinear ticket prd-1: the whole text");
});

test("a dismissed proposal says so first, with the why", () => {
  const r = show("fx", "-", gone);
  expect(r.code).toBe(0);
  expect(r.out).toStartWith("This proposal is dismissed: its card is gone.\n");
  expect(r.out).toContain("why dismissed: not now\n");
});

test("a missing id, squad or project exits 1 naming it; a wrong call exits 2", () => {
  for (const args of [["fx", "demo", "s9"], ["fx", "-", "c99"], ["fx", "nosquad", "s1"], ["nowhere", "-", "c1"]]) {
    const r = show(...args);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`no proposal ${args[2]}`);
  }
  expect(show("fx", "demo").code).toBe(2);
});
