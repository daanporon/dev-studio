// afk-merge-hold.test.ts — a merge-ready unit PR whose work rests on an AFK decision the operator changed that its
// Thinker has not settled is neither merged by the loop nor handed to the Lead; a medium decision holds nothing (squad/afk.ts
// mergeHolds, read by reconcilers/lifecycle.ts and fulfil/merge.ts stale()). Real ticks over a hermetic state root
// holding one squad (lc), as auto-merge.test.ts does; no Orca and no network.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import type { Action, Actuator } from "../../bin/loop/core/plugins.ts";
import type { Exec } from "../../bin/loop/core/actuator.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import lifecycle from "../../bin/loop/reconcilers/lifecycle.ts";
import merge from "../../bin/loop/fulfil/merge.ts";
import { afkChange, afkOff, afkOn, afkSettled, heldUnits, mergeHolds, recordDecision, type Risk } from "../../bin/loop/squad/afk.ts";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "loop", "state");
const T = 1_800_000_000;
const LEAD = "wt-lead::/ws/ds-lead-lc", THINKER = "wt-th::/ws/ds-thinker-lc";
const B1 = "wt-b1::/ws/ds-builder-u1-lc", B2 = "wt-b2::/ws/ds-builder-u2-lc";
const NWO = "o/r";
const PLAN = "/x/state/fx/squads/lc-x-plan.md";

const temps: string[] = [], stores: Store[] = [];
const savedAutoMerge = process.env.DS_LOOP_AUTO_MERGE;
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  if (savedAutoMerge === undefined) delete process.env.DS_LOOP_AUTO_MERGE;
  else process.env.DS_LOOP_AUTO_MERGE = savedAutoMerge;
});

// A root with the fixture's projects and one squad, lc: an idle Lead, a Thinker, and Builders on u1 (PR 7) and
// u2 (PR 8), both of plan PLAN and both merge-ready with a finished head.
function squad(method: "squash" | "off", extra: Row = {}): Store {
  delete process.env.DS_LOOP_AUTO_MERGE;
  const root = mkdtempSync(join(tmpdir(), "zzafkhold-")); temps.push(root);
  cpSync(FIXTURE, root, { recursive: true });
  rmSync(join(root, "fx", "squads", "demo.json"));
  rmSync(join(root, "fx", "sweep", "pr-health.json"));
  const unit = (n: number, wt: string) => ({ slug: `u${n}`, pr: String(n + 6), status: "dispatched", builder_wt: wt, deps: [], hold: false, plan: PLAN });
  const doc = {
    type: "feature", status: "running", repo: "path:/x/repo", lead_wt: LEAD,
    members: [{ role: "lead", suffix: "", wt: LEAD }, { role: "thinker", suffix: "", wt: THINKER },
      { role: "builder", suffix: "u1", wt: B1 }, { role: "builder", suffix: "u2", wt: B2 }],
    units: [unit(1, B1), unit(2, B2)], leftovers: [], ...extra,
  };
  writeFileSync(join(root, "fx", "squads", "lc.json"), JSON.stringify(doc, null, 2) + "\n");
  const s = open(root); stores.push(s);
  importJson(s);
  importConfig(s);
  s.upsert("config", { project: "fx", file: "github", key: "repo:path:/x/repo" }, { value: NWO, observed_at: T });
  s.upsert("config", { project: "fx", file: "github", key: `default_branch:${NWO}` }, { value: "main", observed_at: T });
  s.upsert("config", { project: "fx", file: "limits.conf", key: "auto_merge" }, { value: method, observed_at: T });
  for (const [wt, state] of [[B1, "idle"], [B2, "idle"], [LEAD, "idle"], [THINKER, "idle"]])
    s.upsert("observed_workers", { project: "fx", wt }, { state, since: null, observed_at: T });
  for (const n of [1, 2]) {
    s.upsert("observed_worktrees", { project: "fx", wt: n === 1 ? B1 : B2 }, { path: `/ws/ds-builder-u${n}-lc`, branch: `feat-u${n}`, observed_at: T });
    s.upsert("observed_prs", { project: "fx", ref: `${NWO}#${n + 6}` }, { pr: n + 6, repo: NWO, head: `feat-u${n}`, state: "OPEN", verdict: "ready",
      base: "main", mergeable: "MERGEABLE", since: T, reasons: JSON.stringify(""), doc: JSON.stringify({ headRefOid: `h${n}`, autoMergeRequest: null }), observed_at: T });
    s.db.query("INSERT INTO finishes (key, project, squad, member, unit, gen, outcome, body, at) VALUES (?, 'fx', 'lc', ?, ?, NULL, 'ok', 'PR', ?)")
      .run(`finish-unit:fx/lc/u${n}@h${n}:ok`, `fx/lc/builder-u${n}`, `u${n}`, T);
  }
  return s;
}
function loop(s: Store) {
  const l = new Loop(s, { observers: [], reconcilers: [lifecycle] }, { act() { /* record only */ } } as Actuator, { projects: () => ["fx"] });
  l.boot(T);
  return async (at: number) => (await l.tick(at)).actions;
}
const decide = (s: Store, question: string, risk: Risk, to: { unit?: string; plan?: string } = {}, at = T) =>
  recordDecision(s, { project: "fx", squad: "lc", question, seq: null, asker: "thinker", risk, why: "a test", ...to }, at);
// What reached each unit: its merge action (auto_merge on) or its Lead poke (off), and any poke at all.
const merged = (a: Action[]) => a.filter((x) => x.kind === "merge").map((x) => String((x.payload as Row).unit)).sort();
const leadPoked = (a: Action[]) => a.filter((x) => x.kind === "poke" && x.member === LEAD).map((x) => String(x.episode)).sort();
const pokes = (a: Action[]) => a.filter((x) => x.kind === "poke");

// The operator changes a decision (a hold) and its Thinker settles it (the hold lifts).
const change = (s: Store, question: string, at = T) => afkChange(s, "fx", "lc", question, "do it the other way", "ds", at);
const settle = (s: Store, question: string, at = T) => afkSettled(s, "fx", "lc", question, "fx/lc/thinker", at);

describe("auto_merge squash", () => {
  test("a low or medium decision holds nothing, a security fix included: both PRs merge", async () => {
    const s = squad("squash");
    decide(s, "q-low", "low", { unit: "u1" });
    decide(s, "q-security", "medium", { plan: "fx/squads/lc-x-plan.md" });
    expect(heldUnits(s, "fx")).toEqual([]);
    expect(merged(await loop(s)(T))).toEqual(["u1", "u2"]);
  });

  test("a changed plan holds its units until settled: no merge, no poke", async () => {
    const s = squad("squash");
    decide(s, "plan-x", "medium", { plan: "fx/squads/lc-x-plan.md" });   // as ask-operator.sh stores it: state-root relative
    change(s, "plan-x");
    const tick = loop(s);
    for (const at of [T, T + 60]) {
      const got = await tick(at);
      expect(merged(got)).toEqual([]);
      expect(pokes(got)).toEqual([]);
    }
    settle(s, "plan-x", T + 90);
    expect(merged(await tick(T + 120))).toEqual(["u1", "u2"]);
  });

  test("a change holds even a low decision until its Thinker settles it", async () => {
    const s = squad("squash");
    decide(s, "q-fix", "low", { unit: "u1" });
    change(s, "q-fix");
    const tick = loop(s);
    expect(merged(await tick(T))).toEqual(["u2"]);
    expect(merged(await tick(T + 60))).toEqual([]);   // u2's episode was acted already; u1 still waits
    settle(s, "q-fix", T + 90);
    expect(merged(await tick(T + 120))).toEqual(["u1"]);
  });

  test("a changed decision naming one unit leaves the squad's other units merging; one naming nothing holds all", async () => {
    const s = squad("squash");
    decide(s, "q-unit", "medium", { unit: "u1" });
    change(s, "q-unit");
    const tick = loop(s);
    expect(merged(await tick(T))).toEqual(["u2"]);
    decide(s, "q-all", "medium");
    change(s, "q-all");
    expect(mergeHolds(s, "fx", "lc", "u2").map((d) => d.question)).toEqual(["q-all"]);
    expect(heldUnits(s, "fx").map((h) => `${h.slug}: ${h.why}`)).toEqual(["u1: q-unit (changed, not settled), q-all (changed, not settled)", "u2: q-all (changed, not settled)"]);
    settle(s, "q-all", T + 30);
    expect(mergeHolds(s, "fx", "lc", "u2")).toEqual([]);
    expect(mergeHolds(s, "fx", "lc", "u1").map((d) => d.question)).toEqual(["q-unit"]);
  });

  test("a --doc that is no unit's plan holds the whole squad; a plan's approved copy holds that plan's units", () => {
    const s = squad("squash");
    decide(s, "q-note", "medium", { plan: "fx/squads/lc-notes.md" });
    change(s, "q-note");
    expect(heldUnits(s, "fx").map((h) => h.slug)).toEqual(["u1", "u2"]);
    settle(s, "q-note");
    decide(s, "plan-y", "medium", { plan: "fx/squads/lc-x-plan.approved.md" });
    decide(s, "plan-z", "medium", { plan: "fx/squads/lc-x-plan.approved.md", unit: "u9" });   // both named: both hold
    change(s, "plan-y");
    change(s, "plan-z");
    expect(mergeHolds(s, "fx", "lc", "u1").map((d) => d.question)).toEqual(["plan-y", "plan-z"]);
    settle(s, "plan-y");
    settle(s, "plan-z");
    expect(heldUnits(s, "fx")).toEqual([]);
  });

  test("the hold outlives the spell, and a re-asked question counts by its newest row", async () => {
    const s = squad("squash");
    afkOn(s, "fx", { until: null, by: "ds" }, T - 10);
    decide(s, "q1", "medium", { unit: "u1" }, T - 5);
    decide(s, "q1", "medium", { unit: "u1" }, T - 4);   // asked again under the same id
    change(s, "q1", T - 3);                             // changes the newest row
    afkOff(s, "fx", "ds", T - 1);
    const tick = loop(s);
    expect(merged(await tick(T))).toEqual(["u2"]);
    settle(s, "q1", T + 30);
    expect(merged(await tick(T + 60))).toEqual(["u1"]);
  });

  test("an lfg squad's merges are not held", async () => {
    const s = squad("squash", { autonomy: "lfg" });
    decide(s, "q-all", "medium");
    change(s, "q-all");
    expect(merged(await loop(s)(T))).toEqual(["u1", "u2"]);
  });

  test("a change that lands between emit and run drops the merge; after the settle it goes out as the next round", async () => {
    const s = squad("squash");
    const tick = loop(s);
    const got = (await tick(T)).filter((a) => a.kind === "merge" && (a.payload as Row).unit === "u1");
    expect(got).toHaveLength(1);
    const x = { store: s } as unknown as Exec;
    expect(merge.stale!(got[0], x)).toBe(false);
    decide(s, "q-late", "medium", { unit: "u1" }, T + 1);
    expect(merge.stale!(got[0], x)).toBe(false);
    change(s, "q-late", T + 1);
    expect(merge.stale!(got[0], x)).toBe("afk hold: q-late (changed, not settled)");
    // The actuator settles it dropped under its own key, which it never acts again.
    s.upsert("episodes", { project: "fx", subject: `${NWO}#7`, kind: "action:merge" },
      { squad: "lc", episode_key: got[0].episode, state: "dropped", result: `stale: afk hold: q-late (changed, not settled)`, source: "loop", started_at: T, observed_at: T + 1, ended_at: T + 1 });
    expect(merged(await tick(T + 60))).toEqual([]);   // held, and u2's episode was acted already
    settle(s, "q-late", T + 90);
    const again = (await tick(T + 120)).filter((a) => a.kind === "merge");
    expect(again.map((a) => a.episode)).toContain(`${got[0].episode}#r2`);
  });
});

describe("auto_merge off", () => {
  test("a held unit gets no Lead poke and no other poke; the settle lets the next tick poke the Lead", async () => {
    const s = squad("off");
    decide(s, "q-unit", "medium", { unit: "u1" });
    change(s, "q-unit");
    const tick = loop(s);
    const got = await tick(T);
    expect(merged(got)).toEqual([]);
    expect(leadPoked(got)).toEqual([`merge-ready:${NWO}#8#1#1`]);   // u2 only
    expect(pokes(await tick(T + 60))).toEqual([]);
    settle(s, "q-unit", T + 90);
    expect(leadPoked(await tick(T + 120))).toEqual([`merge-ready:${NWO}#7#1#1`]);
  });
});
