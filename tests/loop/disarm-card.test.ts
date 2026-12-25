// disarm-card.test.ts — a held PR that GitHub still shows with auto-merge on: after three switch-off rounds the loop
// sends one more each merge_ready_nudge_min and raises one "Auto-merge still on" card (reconcilers/lifecycle.ts),
// which goes by itself (reconcilers/alerts.ts). Real ticks over a hermetic state root with one squad, lc, whose
// unit u1 is marked for a person's approval; the card is filed and cleared by the real fulfillers. No network.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { alertRows, importJson } from "../../bin/loop/db/import-json.ts";
import type { Action, Actuator } from "../../bin/loop/core/plugins.ts";
import type { Exec } from "../../bin/loop/core/actuator.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import lifecycle from "../../bin/loop/reconcilers/lifecycle.ts";
import { dropAlerts } from "../../bin/loop/reconcilers/alerts.ts";
import alertFulfiller from "../../bin/loop/fulfil/alert.ts";
import clearFulfiller from "../../bin/loop/fulfil/clear.ts";
import { releasePr } from "../../bin/loop/squad/approval.ts";
import { reviewsDoc } from "./approvals-fixture.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const T = 1_800_000_000, GAP = 15 * 60;
const LEAD = "wt-lead::/ws/ds-lead-lc", B1 = "wt-b1::/ws/ds-builder-u1-lc";
const NWO = "o/r", REF = `${NWO}#7`, BASE = `merge-disarm:${REF}|h1`;

const temps: string[] = [], stores: Store[] = [];
const savedAutoMerge = process.env.DS_LOOP_AUTO_MERGE, savedGap = process.env.DS_LOOP_MERGE_READY_NUDGE_MIN;
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  if (savedAutoMerge === undefined) delete process.env.DS_LOOP_AUTO_MERGE;
  else process.env.DS_LOOP_AUTO_MERGE = savedAutoMerge;
  if (savedGap === undefined) delete process.env.DS_LOOP_MERGE_READY_NUDGE_MIN;
  else process.env.DS_LOOP_MERGE_READY_NUDGE_MIN = savedGap;
});

// PR 7, merge-ready on `head`, auto-merge armed unless `armed` is false.
function pr(s: Store, at: number, { head = "h1", armed = true, state = "OPEN", reasons = "", reviews = {} as Row } = {}) {
  s.upsert("observed_prs", { project: "fx", ref: REF }, { pr: 7, repo: NWO, head: "feat-u1", state, verdict: reasons ? "waiting" : "ready",
    base: "main", mergeable: "MERGEABLE", since: T, reasons: JSON.stringify(reasons), url: `https://github.com/${NWO}/pull/7`,
    doc: JSON.stringify({ headRefOid: head, author: { login: "op" }, autoMergeRequest: armed ? { enabledAt: "2027-01-15T00:00:00Z" } : null, reviews: { nodes: [] }, ...reviews }),
    observed_at: at });
}

function squad(marked = true) {
  delete process.env.DS_LOOP_AUTO_MERGE;
  delete process.env.DS_LOOP_MERGE_READY_NUDGE_MIN;
  const root = mkdtempSync(join(tmpdir(), "zzdisarm-")); temps.push(root);
  cpSync(FIXTURE, root, { recursive: true });
  rmSync(join(root, "fx", "squads", "demo.json"));
  rmSync(join(root, "fx", "sweep", "pr-health.json"));
  const doc = { type: "feature", status: "running", repo: "path:/x/repo", lead_wt: LEAD,
    members: [{ role: "lead", suffix: "", wt: LEAD }, { role: "builder", suffix: "u1", wt: B1 }],
    units: [{ slug: "u1", pr: "7", status: "dispatched", builder_wt: B1, deps: [], hold: false,
      ...(marked ? { merge_approval: { why: "a release change", by: "plan" } } : {}) }],
    leftovers: [] };
  writeFileSync(join(root, "fx", "squads", "lc.json"), JSON.stringify(doc, null, 2) + "\n");
  const s = open(root); stores.push(s);
  importJson(s);
  importConfig(s);
  s.upsert("config", { project: "fx", file: "github", key: "repo:path:/x/repo" }, { value: NWO, observed_at: T });
  s.upsert("config", { project: "fx", file: "github", key: `default_branch:${NWO}` }, { value: "main", observed_at: T });
  s.upsert("config", { project: "fx", file: "limits.conf", key: "auto_merge" }, { value: "squash", observed_at: T });
  for (const wt of [B1, LEAD]) s.upsert("observed_workers", { project: "fx", wt }, { state: "idle", since: null, observed_at: T });
  s.upsert("observed_worktrees", { project: "fx", wt: B1 }, { path: "/ws/ds-builder-u1-lc", branch: "feat-u1", observed_at: T });
  s.db.query("INSERT INTO finishes (key, project, squad, member, unit, gen, outcome, body, at) VALUES (?, 'fx', 'lc', 'fx/lc/builder-u1', 'u1', NULL, 'ok', 'PR', ?)")
    .run("finish-unit:fx/lc/u1@h1:ok", T);
  pr(s, T, { reasons: marked ? "" : "run:Verify" });
  const l = new Loop(s, { observers: [], reconcilers: [lifecycle] }, { act() { /* record only */ } } as Actuator, { projects: () => ["fx"] });
  l.boot(T);
  return { root, s, tick: async (at: number) => (await l.tick(at)).actions };
}
type Rig = ReturnType<typeof squad>;

const disarms = (a: Action[]) => a.filter((x) => x.kind === "merge-disarm").map((x) => x.episode);
const cards = (a: Action[]) => a.filter((x) => x.kind === "alert" && (x.payload as { fields?: Row }).fields?.disarm === true);
// The round's claim as the actuator leaves it once the fulfiller settled at `at`.
const settle = (s: Store, episode: string, at: number) =>
  s.upsert("episodes", { project: "fx", subject: REF, kind: "action:merge-disarm" },
    { squad: "lc", episode_key: episode, state: "done", source: "loop", started_at: at, observed_at: at, ended_at: at });

// Rounds 1 to 3 go out and settle, GitHub still armed after each. Returns the tick that saw round 3 settled and its actions.
async function threeRounds({ s, tick }: Rig, reasons = "") {
  expect(disarms(await tick(T))).toEqual([BASE]);
  let at = T, actions: Action[] = [];
  for (const [done, next] of [[BASE, `${BASE}#r2`], [`${BASE}#r2`, `${BASE}#r3`], [`${BASE}#r3`, null]] as const) {
    settle(s, done, at + 1);
    at += 60;
    pr(s, at, { reasons });
    actions = await tick(at);
    expect(disarms(actions)).toEqual(next ? [next] : []);
    expect(cards(actions)).toHaveLength(next ? 0 : 1);
  }
  return { at, actions, settled: at - 60 + 1 };
}

const reread = ({ root, s }: Rig, at: number) => {
  s.db.run("DELETE FROM observed_alerts WHERE project = 'fx'");
  for (const r of alertRows(root, "fx")) s.upsert("observed_alerts", r.key, { ...r.set, observed_at: at });
};
const filed = ({ root }: Rig) => alertRows(root, "fx").filter((r) => String((r.set as Row).doc).includes('"disarm":true'));
// File the card with the real fulfiller, dated `ageMin` minutes before now.
async function file(r: Rig, card: Action, ageMin: number) {
  expect(await alertFulfiller.exec!(card, { store: r.s } as unknown as Exec)).toEqual({ done: true });
  const path = join(r.root, "fx", "alerts.json");
  const doc = JSON.parse(readFileSync(path, "utf8")) as { alerts: Row[] };
  for (const a of doc.alerts) a.since = new Date(Date.now() - ageMin * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
  writeFileSync(path, JSON.stringify(doc));
  reread(r, T);
}
// One alerts reconcile with the real clear fulfiller; returns why the card went, or null.
async function reconcile(r: Rig, at: number): Promise<string | null> {
  const clears = dropAlerts({ store: r.s, project: "fx", now: at } as never);
  for (const c of clears) await clearFulfiller.exec!(c, { store: r.s, now: at } as unknown as Exec);
  reread(r, at);
  return clears.length ? String((clears[0].payload as Row).why) : null;
}
function board(r: Rig): Row[] {
  const out = spawnSync(join(ROOT, "bin", "board", "board.sh"), ["--json"], { env: { ...process.env, DS_STATE_ROOT: r.root }, encoding: "utf8" });
  expect(out.status).toBe(0);
  return (JSON.parse(out.stdout) as { needs_you: Row[] }).needs_you;
}

describe("auto-merge still on for a held PR", () => {
  test("after three rounds: one card, then one more round each merge_ready_nudge_min", async () => {
    const r = squad(), { s, tick } = r;
    const { actions, settled } = await threeRounds(r);
    const card = cards(actions)[0];
    const p = card.payload as Row;
    expect(p.title).toBe("Auto-merge still on for a held PR");
    expect(String(p.text)).toContain("PR #7");
    expect(String(p.text)).toContain("waits on a person's approval");
    expect(String(p.text)).toContain("gh pr merge 7 -R o/r --disable-auto");
    expect(String(p.text)).not.toMatch(/rate limit/i);

    pr(s, settled + GAP - 1);
    const early = await tick(settled + GAP - 1);
    expect(disarms(early)).toEqual([]);
    expect(cards(early).map((c) => c.episode)).toEqual([card.episode]);   // the same claim: no second card

    pr(s, settled + GAP);
    expect(disarms(await tick(settled + GAP))).toEqual([`${BASE}#r4`]);
    settle(s, `${BASE}#r4`, settled + GAP + 1);
    pr(s, settled + GAP + 60);
    const after = await tick(settled + GAP + 60);
    expect(disarms(after)).toEqual([]);
    expect(cards(after).map((c) => c.episode)).toEqual([card.episode]);
    pr(s, settled + 2 * GAP + 1);
    expect(disarms(await tick(settled + 2 * GAP + 1))).toEqual([`${BASE}#r5`]);
  });

  test("the board shows the card under Needs you beside the Approve question, and drops it once auto-merge is off", async () => {
    const r = squad();
    const { at, actions } = await threeRounds(r);
    await file(r, cards(actions)[0], 30);
    expect(await reconcile(r, at)).toBeNull();
    const title = (n: Row) => `${n.title ?? ""} ${n.text ?? ""}`;
    const before = board(r);
    expect(before.filter((n) => /Auto-merge still on/.test(title(n)))).toHaveLength(1);
    expect(before.filter((n) => JSON.stringify(n).includes("Approve"))).not.toHaveLength(0);

    pr(r.s, at + 60, { armed: false });
    expect(disarms(await r.tick(at + 60))).toEqual([]);
    expect(await reconcile(r, at + 60)).toBe("auto-merge is off");
    expect(filed(r)).toEqual([]);
    const after = board(r);
    expect(after.filter((n) => /Auto-merge still on/.test(title(n)))).toEqual([]);
    expect(after.filter((n) => JSON.stringify(n).includes("Approve"))).not.toHaveLength(0);
  });

  test.each([
    ["a release on the board", "the PR is no longer held", (s: Store, at: number) => releasePr(s, "fx", s.get("observed_prs", { project: "fx", ref: REF }) as Row, "h1", "op", "board", at)],
    ["the merge", "the PR merged", (s: Store, at: number) => pr(s, at, { state: "MERGED" })],
    ["a newer head", "the PR has a newer head", (s: Store, at: number) => pr(s, at, { head: "h2" })],
  ])("the card goes on %s", async (_name, why, change) => {
    const r = squad();
    const { at, actions } = await threeRounds(r);
    await file(r, cards(actions)[0], 30);
    expect(await reconcile(r, at)).toBeNull();
    change(r.s, at + 60);
    expect(await reconcile(r, at + 60)).toBe(why);
    expect(filed(r)).toEqual([]);
  });

  test("a run-held PR's card stays through a poll that did not read its runs, and goes once they read clean", async () => {
    const r = squad(false), { s, tick } = r;
    const { at, actions } = await threeRounds(r, "run:Verify");
    const card = cards(actions)[0];
    expect(String((card.payload as Row).text)).toContain("a workflow run on its branch");
    await file(r, card, 30);
    s.upsert("episodes", { project: "fx", subject: REF, kind: "action:alert" },
      { squad: "lc", episode_key: card.episode, state: "done", source: "loop", started_at: at, observed_at: at, ended_at: at });
    expect(await reconcile(r, at)).toBeNull();
    for (const [i, reasons] of ["mergeable-unknown", "checks-running", "behind", "threads:1"].entries()) {
      const now = at + 60 * (i + 1);
      pr(s, now, { reasons });
      await tick(now);
      expect(await reconcile(r, now)).toBeNull();
      expect(s.get("episodes", { project: "fx", subject: REF, kind: "action:alert" })).toBeTruthy();
    }
    pr(s, at + 180);
    await tick(at + 180);
    expect(await reconcile(r, at + 180)).toBe("the PR is no longer held");
    expect(s.get("episodes", { project: "fx", subject: REF, kind: "action:alert" })).toBeFalsy();
  });

  test("auto-merge armed again on the same head raises the card again", async () => {
    const r = squad(), { s, tick } = r;
    const { at, actions } = await threeRounds(r);
    const card = cards(actions)[0];
    // The actuator's claim for the card, as it is left once filed.
    s.upsert("episodes", { project: "fx", subject: REF, kind: "action:alert" },
      { squad: "lc", episode_key: card.episode, state: "done", source: "loop", started_at: at, observed_at: at, ended_at: at });
    pr(s, at + 60, { armed: false });
    await tick(at + 60);
    expect(s.get("episodes", { project: "fx", subject: REF, kind: "action:alert" })).toBeFalsy();
    pr(s, at + 2 * GAP);
    const again = await tick(at + 2 * GAP);
    expect(cards(again).map((c) => c.episode)).toEqual([card.episode]);
    expect(disarms(again)).toEqual([`${BASE}#r4`]);
  });
});

describe("a left-open card and approvals GitHub waits for", () => {
  // A card is open, GitHub then says the PR waits for approvals (a rule changed, or an update of dev-studio reads them
  // now), they land and the PR still does not merge: the card goes by itself and comes back.
  for (const method of ["squash", "off"]) test(`auto_merge ${method}: it clears while they are missing and comes back two gaps after they land`, async () => {
    const r = squad(false), { s, root, tick } = r, armed = method !== "off";
    s.upsert("config", { project: "fx", file: "limits.conf", key: "auto_merge" }, { value: method, observed_at: T });
    const open = (a: Action[]) => a.filter((x) => x.kind === "alert" && (x.payload as Row).title === "Merge-ready PR left open");
    const onBoard = () => alertRows(root, "fx").filter((x) => String((x.set as Row).doc).includes("Merge-ready PR left open")).length;
    const merges: Action[] = [];
    const run = async (from: number, n: number, reviews: Row) => {
      const out: Action[] = [];
      for (let i = 0; i < n; i++) { const at = from + i * GAP; pr(s, at, { armed, reviews }); const got = await tick(at); out.push(...open(got)); merges.push(...got.filter((x) => x.kind === "merge")); }
      return out;
    };
    await run(T, 1, {});
    if (armed) s.upsert("episodes", { project: "fx", subject: REF, kind: "action:merge" }, { squad: "lc", episode_key: `merge-ready:${REF}|h1#auto`, state: "done", source: "loop", started_at: T, observed_at: T + 1 });
    const first = await run(T + 60, 3, {});
    expect(first).toHaveLength(1);
    await file(r, first[0], 60);
    expect(onBoard()).toBe(1);

    const wait = T + 4 * GAP;
    expect(await run(wait, 5, reviewsDoc(1))).toHaveLength(0);
    expect(await reconcile(r, wait + 5 * GAP)).toBe("the PR waits for approvals");
    expect(onBoard()).toBe(0);

    const landed = wait + 6 * GAP, approved = reviewsDoc(3, 3, { decision: "APPROVED" });
    expect(await run(landed, 2, approved)).toHaveLength(0);
    const again = await run(landed + 2 * GAP, 2, approved);
    expect(again).toHaveLength(1);
    expect(again[0].episode).not.toBe(first[0].episode);   // the actuator takes an episode once
    await file(r, again[0], 60);
    expect(onBoard()).toBe(1);
    expect(await reconcile(r, landed + 5 * GAP)).toBeNull();
    expect(merges).toHaveLength(armed ? 1 : 0);
  });
});
