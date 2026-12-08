// board-feedback-switch.test.ts — ds-feedback-github-issues U8: Settings → General shows `feedback` as an off|on
// select (off by default) and `feedback_repo` as a read-only override that names the repo in use.
import { afterAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { feedbackJson, feedbackLine, feedbackSummary, limitsJson } from "../../bin/board/board-data.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { open } from "../../bin/loop/core/store.ts";
import { FEEDBACK_NOTE_STATES } from "../../bin/loop/core/kinds.ts";

const ROOT = join(import.meta.dir, "..", "..");
const roots: string[] = [];
const saved = process.env.DS_FEEDBACK_ORIGIN;
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); if (saved === undefined) delete process.env.DS_FEEDBACK_ORIGIN; else process.env.DS_FEEDBACK_ORIGIN = saved; });

function rig() {
  const d = mkdtempSync(join(tmpdir(), "fbswitch-")); roots.push(d);
  const state = join(d, "state"), conv = join(d, "conv");
  mkdirSync(join(state, "p", "squads"), { recursive: true });
  cpSync(join(ROOT, "conventions"), conv, { recursive: true });
  const s = open(state);
  importConfig(s, state, conv);
  return { state, s };
}

test("limitsJson: feedback is an off|on select, feedback_repo is read-only and shows the repo in use", () => {
  process.env.DS_FEEDBACK_ORIGIN = "https://github.com/example-org/dev-studio.git";
  const { state, s } = rig();
  const row = (k: string) => (limitsJson("p", state).limits as any[]).find((l) => l.key === k);
  expect(row("feedback")).toMatchObject({ value: "off", allowed: ["off", "on"], fileOnly: false });
  expect(limitsJson("p", state).group_slugs).toMatchObject({ Feedback: "feedback", "Agents & nudges": "agents" });
  expect(row("feedback_repo")).toMatchObject({ fileOnly: true });
  expect(row("feedback_repo").hint).toContain("Feedback is off");
  s.upsert("config", { project: "p", file: "limits.conf", key: "feedback" }, { value: "on", observed_at: 5_000_000_000 });
  expect(row("feedback").value).toBe("on");
  expect(row("feedback_repo").hint).toBe("in use: example-org/dev-studio");
  process.env.DS_FEEDBACK_ORIGIN = "https://gitlab.com/o/n.git";
  expect(row("feedback_repo").hint).toContain("not a GitHub repo");
  s.close();
});

test("the header facts and text line say why Feedback is not posting", () => {
  expect(feedbackLine({ ...feedbackSummary(null), notes: 2 })).toContain("off (turn Feedback on in Settings → Feedback)");
  expect(feedbackLine({ ...feedbackSummary(null), switch: true, notes: 2 })).toContain("origin is not a GitHub repo");
});

test("per project: A's board reads on and B's reads off with A on; the select and the header agree on each", () => {
  process.env.DS_FEEDBACK_ORIGIN = "https://github.com/example-org/dev-studio.git";
  const { state, s } = rig();
  s.upsert("config", { project: "a", file: "limits.conf", key: "feedback" }, { value: "on", observed_at: 5_000_000_000 });
  const sel = (p: string) => (limitsJson(p, state).limits as any[]).find((l) => l.key === "feedback").value;
  for (const [p, want] of [["a", true], ["b", false]] as const) {
    const f = feedbackJson(state, p)!;
    expect([f.switch, f.on, sel(p)]).toEqual([want, want, want ? "on" : "off"]);
    expect(f.on).toBe(want);
  }
  s.close();
});

test("U21: the open count and the FEEDBACK line hold new, drafted and planned; a planned note carries its squad", () => {
  const { state, s } = rig();
  FEEDBACK_NOTE_STATES.forEach((st, i) => s.upsert("feedback_notes", { key: `k${i}` }, { project: "p", text: st, source: "cli", state: st, planned_in: st === "planned" ? "triage" : null, at: 1, updated_at: 1 }));
  const f = feedbackJson(state, "p")!;
  expect(f.open).toBe(3);
  expect(f.notes.length).toBe(FEEDBACK_NOTE_STATES.length);
  expect(f.notes.map((n) => n.id)).toEqual(f.notes.map((n) => n.id).sort((a, b) => b - a));
  expect(f.notes.find((n) => n.state === "planned")!.planned_in).toBe("triage");
  expect(feedbackLine(feedbackSummary({ s, one: (q: string) => s.db.query(q).get(), all: (q: string) => s.db.query(q).all() } as any, "p")))
    .toContain("notes: 3 open of 9 (1 new, 1 drafted, 1 planned, 1 project-only, 1 already fixed,");
  s.close();
});
