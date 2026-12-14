// board-lead-wait.test.ts — the board's flow card says a merge-ready PR waits on the Lead once the loop told the
// Lead to merge it (auto_merge off), and waits for finish-unit before that.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { open } from "../../bin/loop/core/store.ts";
import { buildBoard } from "../../bin/board/board-data.ts";

const REPO = join(import.meta.dir, "..", "..");
const NOW = Math.floor(Date.now() / 1000);
const roots: string[] = [];
const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function note(state: string | null): string {
  for (const k of Object.keys(process.env)) if (/^(DS_|ORCA_)/.test(k)) delete process.env[k];
  const root = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "leadwait-")); roots.push(root);
  const conv = mkdtempSync(join(tmpdir(), "leadwait-conv-")); roots.push(conv);
  cpSync(join(REPO, "conventions"), conv, { recursive: true });
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  const s = open(root);
  importConfig(s, root, conv);
  s.upsert("projects", { label: "p" }, { observed_at: NOW });
  const wt = "local::/w/u1";
  const doc = { topic: "one", members: [{ role: "builder", suffix: "u1", wt }], units: [{ slug: "u1", status: "dispatched", builder_wt: wt, title: "t", pr: "7" }], waiting_on_you: [] };
  s.upsert("squads", { project: "p", topic: "one" }, { status: "running", doc, observed_at: NOW, updated_at: NOW });
  s.upsert("units", { project: "p", squad: "one", slug: "u1" }, { status: "dispatched", builder_wt: wt, pr: "7", tier: "standard", ord: 1, observed_at: NOW, updated_at: NOW });
  s.upsert("observed_prs", { project: "p", ref: "o/r#7" }, { pr: 7, repo: "o/r", unit: "one/u1", state: "OPEN", verdict: "ready", observed_at: NOW });
  if (state) s.upsert("episodes", { project: "p", subject: "one/u1", kind: "lifecycle:merge-ready" }, { squad: "one", episode_key: "o/r#7", state, source: "loop", observed_at: NOW });
  const b = buildBoard("p", "", root) as any;
  return b.flow.cards.find((c: any) => c.slug === "u1").note;
}

test("the flow card of a ready PR says who it waits on", () => {
  expect(note(null)).toBe("ready · waiting for finish-unit");
  expect(note("poked")).toBe("ready · waiting on the Lead");
  expect(note("lead-alerted")).toBe("ready · waiting on the Lead");
  expect(note("merge-armed")).toBe("ready · waiting for finish-unit");
});
