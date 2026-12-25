// status-input.test.ts — `ds status-input`, the read-only facts behind the Studio's "is everything OK?"
// answer, on a seeded store with a pinned clock (DS_NOW) under a temp state root.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { open, type Row } from "../../bin/loop/core/store.ts";
import { pause, type PauseOptions } from "../../bin/loop/pause/pause.ts";
import { collect, MAX_LINES, render } from "../../bin/commands/status-input.ts";
import { reviewsDoc } from "./approvals-fixture.ts";

const REPO = join(import.meta.dir, "..", "..");
const NOW = Date.UTC(2027, 0, 15, 12) / 1000;
const MIN = 60;
let was: string | undefined;
beforeAll(() => { was = process.env.DS_NOW; process.env.DS_NOW = String(NOW); });
afterAll(() => { if (was === undefined) delete process.env.DS_NOW; else process.env.DS_NOW = was; });
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function setup(backend = "orca") {
  const root = mkdtempSync(join(tmpdir(), "statusin-")); roots.push(root);
  const conv = mkdtempSync(join(tmpdir(), "statusin-conv-")); roots.push(conv);
  cpSync(join(REPO, "conventions"), conv, { recursive: true });
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  const s = open(root);
  importConfig(s, root, conv);
  s.upsert("projects", { label: "p" }, { doc: JSON.stringify({ studio_backend: backend }), observed_at: NOW });
  s.db.run("INSERT OR REPLACE INTO health (id, tick_at, started_at, progress_at, tick_no) VALUES (1, ?, ?, ?, 1)", [NOW, NOW, NOW]);
  const worker = (wt: string, state: string, quietMin: number) => {
    // A tmux project's rows come from the contract observer, never from Orca's.
    s.upsert("observed_workers", { project: "p", wt }, { state, presence: "running", started_at: NOW - 600 * MIN, last_output_at: NOW - quietMin * MIN, observed_at: NOW,
      ...(backend === "orca" ? {} : { doc: JSON.stringify({ backend: "contract" }) }) });
  };
  // A squad and its Lead, last heard from `leadQuiet` minutes ago.
  const squad = (topic: string, set: Row = {}, leadQuiet = 1) => {
    s.upsert("squads", { project: "p", topic }, { status: "running", repo: "path:/r/p", lead_wt: `wt_lead_${topic}`, backend, observed_at: NOW, updated_at: NOW,
      doc: JSON.stringify({ task_id: topic, repo: "path:/r/p", status: "running", approved_plans: [] }), ...set });
    s.upsert("members", { project: "p", squad: topic, role: "lead", suffix: "" }, { wt: `wt_lead_${topic}`, agent: "claude", model: "sonnet", status: "running", observed_at: NOW, updated_at: NOW });
    worker(`wt_lead_${topic}`, "idle", leadQuiet);
  };
  const unit = (sq: string, slug: string, status: string, set: Row = {}, doc: Row = {}) =>
    s.upsert("units", { project: "p", squad: sq, slug }, { status, builder_wt: "", tier: "standard", deps: "[]", observed_at: NOW, updated_at: NOW, doc: JSON.stringify({ slug, status, title: `Title ${slug}`, ...doc }), ...set });
  // A started unit with its Builder: working, or idle for `quiet` minutes.
  const built = (sq: string, slug: string, state = "working", quiet = 1, set: Row = {}, doc: Row = {}) => {
    unit(sq, slug, "dispatched", { builder_wt: `wt_${slug}`, ...set }, doc);
    s.upsert("members", { project: "p", squad: sq, role: "builder", suffix: slug }, { wt: `wt_${slug}`, agent: "claude", model: "opus", status: "running", observed_at: NOW, updated_at: NOW });
    worker(`wt_${slug}`, state, quiet);
    s.db.run("INSERT INTO events (at, project, squad, unit, kind, payload) VALUES (?, 'p', ?, ?, 'unit_dispatched', '{}')", [NOW - 180 * MIN, sq, slug]);
  };
  const redPr = (sq: string, slug: string, pr: number) =>
    s.upsert("observed_prs", { project: "p", ref: `${sq}/${slug}` }, { pr, repo: "o/r", state: "OPEN", verdict: "blocked", reasons: JSON.stringify(["checks-failing"]), unit: `${sq}/${slug}`, title: "x", observed_at: NOW });
  const ask = (sq: string, id: string, title: string) =>
    s.upsert("questions", { project: "p", squad: sq, id }, { title, asked_at: NOW - 30 * MIN, status: "open", blocking: 1, doc: JSON.stringify({ id, title, question: title, blocking: true, since: new Date((NOW - 30 * MIN) * 1000).toISOString() }) });
  const facts = () => collect("p", root);
  const text = () => render(facts()).join("\n");
  return { root, s, squad, unit, built, redPr, ask, worker, facts, text };
}

describe("verdict", () => {
  test("all moving is yes, one line per squad, no machine line", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1"); f.built("a", "u2");
    const x = f.facts();
    expect(x.verdict).toBe("yes");
    expect(x.moving.map((m) => m.units.length)).toEqual([2]);
    expect(x.stalled_units.length + x.stalled_squads.length).toBe(0);
    expect(f.text()).not.toContain("Machine:");
    expect(f.text()).not.toContain("## Stalled");
  });

  const red = (moving: boolean) => {
    const f = setup();
    f.squad("a"); f.built("a", "u1", "idle", 150, { pr: "7" }); f.redPr("a", "u1", 7);
    f.unit("a", "u2", "planned", { deps: JSON.stringify(["u1"]) });
    if (moving) f.built("a", "u3");
    mkdirSync(join(f.root, "p", "journals"), { recursive: true });
    writeFileSync(join(f.root, "p", "journals", "a-builder-u1.md"), "- 2027-01-15T08:00:00Z [keep] old note — x\n- 2027-01-15T09:00:00Z [decision] waiting on CI for me@example.com — y\n");
    return f;
  };

  test("a red PR with an idle Builder is stalled; mostly while something else moves", () => {
    const x = red(true).facts();
    expect(x.verdict).toBe("mostly");
    expect(x.stalled_units.map((u) => [u.unit, u.minutes, u.behind, u.pr?.num, u.pr?.blockers])).toEqual([["u1", 150, 1, "7", "failed checks"]]);
    expect(x.stalled_units[0].why).toContain("Builder idle");
  });

  test("the same with nothing else moving is no, with the Builder's newest note, email masked", () => {
    const f = red(false);
    expect(f.facts().verdict).toBe("no");
    const t = f.text();
    expect(t).toContain("Title u1 — 2 h");
    expect(t).toContain("1 unit waits behind it");
    expect(t).toContain("Builder's last note: [decision] waiting on CI for <email>");
    expect(t).not.toContain("old note");
  });

  test("a building unit idle for 2.5 hours in a project with no typical times is stalled", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1", "idle", 150);
    const x = f.facts();
    expect(x.stalled_units.map((u) => [u.unit, u.minutes, u.why])).toEqual([["u1", 150, "no sign of work for 150 min"]]);
    expect(x.verdict).toBe("no");
  });

  test("the hour is a limit: 59 minutes of quiet still moves", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1", "idle", 59);
    expect(f.facts().stalled_units.length).toBe(0);
    expect(f.facts().verdict).toBe("yes");
  });

  test("a held unit is on hold with its reason, and all on hold is nothing is moving", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1", "idle", 150, { hold: 1 }, { hold: true, hold_reason: "frozen until the release" });
    const x = f.facts();
    expect(x.on_hold.length).toBe(1);
    expect(x.on_hold[0].note).toContain("frozen until the release");
    expect(x.stalled_units.length).toBe(0);
    expect(x.verdict).toBe("nothing is moving");
    expect(x.reason).toBe("work is on hold");
  });

  test("queued units are summed per squad with why they wait", () => {
    const f = setup();
    f.squad("a"); for (const u of ["u1", "u2"]) f.unit("a", u, "planned", { hold: 1 }, { hold: true, hold_reason: "later" });
    const x = f.facts();
    expect(x.waiting).toEqual([{ squad: "a", units: 2, reasons: [{ why: "held: later", units: 2 }] }]);
    expect(x.verdict).toBe("nothing is moving");
  });

  test("a squad with no unit in flight, quiet for over an hour, is stalled", () => {
    const f = setup();
    f.squad("a", {}, 90);
    const x = f.facts();
    expect(x.stalled_squads.map((q) => [q.squad, q.minutes])).toEqual([["a", 90]]);
    expect(x.verdict).toBe("no");
  });

  test("the same with an open question waits for you and is not stalled", () => {
    const f = setup();
    f.squad("a", {}, 90); f.ask("a", "q1", "Which API shape?");
    const x = f.facts();
    expect(x.stalled_squads.length).toBe(0);
    expect(x.waits_for_you.map((w) => [w.who, w.title])).toEqual([["a", "Which API shape?"]]);
    expect(x.verdict).toBe("nothing is running");
    expect(f.text()).toContain("Verdict: nothing is running · 1 thing waits for you");
  });

  test("a unit's question is listed once", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1", "idle", 150, { pr: "7" }); f.redPr("a", "u1", 7);
    f.s.upsert("questions", { project: "p", squad: "a", id: "q1" }, { title: "Merge it?", asked_at: NOW - MIN, status: "open", blocking: 1, doc: JSON.stringify({ id: "q1", title: "Merge it?", question: "?", blocking: true, pr: 7 }) });
    const x = f.facts();
    expect(x.waits_for_you.length).toBe(1);
    expect(x.stalled_units.length).toBe(0);
  });

  test("the board's stuck flag stalls a unit with no quiet hour", () => {
    expect(ready().facts().stalled_units.map((u) => u.unit)).toEqual(["u1"]);
  });

  test("a PR with both the Studio's merge card and the Lead's merge question waits once", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1", "idle", 1, { pr: "7" }); f.redPr("a", "u1", 7);
    f.s.upsert("questions", { project: "p", squad: "a", id: "q1" }, { title: "a · lead: Merge-ready PR left open", asked_at: NOW - MIN, status: "open", blocking: 1, doc: JSON.stringify({ id: "q1", title: "a · lead: Merge-ready PR left open", question: "Merge PR #7?", blocking: true, unit: "u1", pr: 7, kind: "merge" }) });
    f.s.upsert("observed_alerts", { project: "p", id: "mc" }, { doc: JSON.stringify({ id: "mc", kind: "merge_card", title: "a · lead: Merge-ready PR left open", question: "PR #7 merge it by hand", ref: "o/r#7", since: new Date((NOW - 600 * MIN) * 1000).toISOString() }), observed_at: NOW });
    expect(f.facts().waits_for_you.length).toBe(1);
  });

  test("a unit the board calls late and idle before the hour still says how long it was quiet", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1", "idle", 30);
    // Earlier units took ten minutes to build, so three hours is late.
    for (let i = 0; i < 12; i++) {
      f.unit("a", `d${i}`, "done");
      for (const [kind, ago] of [["unit_dispatched", 400], ["unit_pr", 390], ["unit_done", 380]] as const) {
        f.s.db.run("INSERT INTO events (at, project, squad, unit, kind, payload) VALUES (?, 'p', 'a', ?, ?, '{}')", [NOW - ago * MIN, `d${i}`, kind]);
      }
    }
    expect(f.facts().stalled_units.map((u) => [u.unit, u.why])).toEqual([["u1", "no sign of work for 30 min"]]);
  });

  test("a squad the board marks stuck is stalled", () => {
    const f = setup();
    f.squad("a", { want: "gone", want_at: NOW - 300 * MIN }); f.built("a", "u1");
    const x = f.facts();
    expect(x.stalled_squads.map((q) => q.squad)).toEqual(["a"]);
    expect(x.verdict).toBe("mostly");
  });

  test("a squad whose Lead does not respond is stalled", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1");
    f.s.db.run("INSERT INTO relayed (project, squad, msg_id, run_id, seen_at, error) VALUES ('p', 'a', 'm1', 'r1', 1, 'NOT delivered')");
    const x = f.facts();
    expect(x.stalled_squads.map((q) => q.why)).toEqual(["its Lead does not respond"]);
    expect(x.verdict).toBe("mostly");
  });

  const inStatus = (status: string) => ({ status, doc: JSON.stringify({ task_id: "a", repo: "path:/r/p", status }) });

  test("done and suspended squads that are quiet are left out", () => {
    const f = setup();
    f.squad("a", inStatus("suspended"), 500); f.squad("b", inStatus("done"), 500);
    const x = f.facts();
    expect(x.stalled_squads.length + x.on_hold.length + x.stalled_units.length).toBe(0);
    expect(x.verdict).toBe("nothing is running");
  });

  test("an on-hold squad is one on-hold line, never stalled", () => {
    const f = setup();
    f.squad("a", inStatus("on-hold")); f.built("a", "u1", "idle", 150); f.built("a", "u2", "idle", 150);
    const x = f.facts();
    expect(x.on_hold.map((h) => h.note)).toEqual(["the squad is on hold: no reason on record (2 open units)"]);
    expect(x.stalled_units.length).toBe(0);
  });

  test("a failed squad is stalled", () => {
    const f = setup();
    f.squad("a", inStatus("failed"));
    expect(f.facts().stalled_squads.map((q) => q.why)).toEqual(["the squad is marked failed"]);
  });

  test("a squad with no unit and an agent at work is moving", () => {
    const f = setup();
    f.squad("a", {}, 500); f.worker("wt_lead_a", "working", 500);
    const x = f.facts();
    expect(x.stalled_squads.length).toBe(0);
    expect(x.moving.map((m) => m.squad)).toEqual(["a"]);
  });

  test("Orca not answering is no", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1");
    f.s.db.run("UPDATE observed_workers SET observed_at = ?", [NOW - 3600]);
    const x = f.facts();
    expect(x.orca_silent).toBe(true);
    expect(x.verdict).toBe("no");
  });

  test("an agent waiting at its prompt is named and takes the plain yes away", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1");
    f.s.upsert("observed_workers", { project: "p", wt: "wt_x" }, { name: "ds-p-builder-u9", state: "waiting", presence: "running", observed_at: NOW });
    expect(f.facts().verdict).toBe("mostly");
    expect(f.text()).toContain("Waiting for input (poke the Lead): ds-p-builder-u9");
  });

  // A PR that is ready and waits: the board calls it stuck whatever its activity.
  const ready = () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1", "idle", 1, { pr: "7" });
    f.s.upsert("observed_prs", { project: "p", ref: "a/u1" }, { pr: 7, repo: "o/r", state: "OPEN", verdict: "ready", reasons: "[]", unit: "a/u1", title: "x", observed_at: NOW });
    f.s.db.run("UPDATE events SET at = ? WHERE kind = 'unit_dispatched'", [NOW - 3000 * MIN]);
    f.s.db.run("INSERT INTO events (at, project, squad, unit, kind, payload) VALUES (?, 'p', 'a', 'u1', 'unit_pr', ?)", [NOW - 2000 * MIN, JSON.stringify({ pr: 7 })]);
    return f;
  };

  test("a ready PR that waits for approvals is not stalled, however long", () => {
    const f = ready();
    f.s.db.run("UPDATE observed_prs SET doc = ? WHERE project = 'p'", [JSON.stringify(reviewsDoc(0))]);
    expect(f.facts().stalled_units.length).toBe(0);
  });

  test("a stuck ready PR says who it waits on, not that nobody works", () => {
    const x = ready().facts();
    expect(x.stalled_units.map((u) => u.why)).toEqual(["ready · waiting for finish-unit"]);
    expect(x.next_steps.map((n) => n.squad)).toEqual(["a"]);
  });

  test("a down loop is no, said right after the verdict", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1");
    f.s.db.run("UPDATE health SET tick_at = ?, started_at = ?, progress_at = ?", [NOW - 3600, NOW - 3600, NOW - 3600]);
    expect(f.facts().verdict).toBe("no");
    expect(render(f.facts())[2]).toContain("Loop: down");
  });

  test("a tmux project with work moving and no Orca rows is yes", () => {
    const f = setup("tmux");
    f.squad("a"); f.built("a", "u1");
    const x = f.facts();
    expect(x.orca_silent).toBe(false);
    expect(x.verdict).toBe("yes");
  });

  test("nothing running", () => {
    const f = setup();
    f.worker("wt_x", "idle", 1);
    expect(f.facts().verdict).toBe("nothing is running");
  });
});

describe("output", () => {
  const machine = (f: ReturnType<typeof setup>, set: Row) => f.s.upsert("observed_machine", { host: "local" }, { cores: 24, load1: 6, load5: 6, load15: 6, mem_total_kb: 64_000_000, mem_avail_kb: 32_000_000,
    swap_total_kb: 8_000_000, swap_free_kb: 8_000_000, psi_cpu_some: 1, psi_mem_some: 0, psi_mem_full: 0, psi_io_some: 0, psi_io_full: 0, disks: "[]", groups: "[]", observed_at: NOW, ...set });

  test("swap full with load fine prints no machine line; high load prints one", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1");
    machine(f, { swap_free_kb: 0 });
    expect(f.facts().machine).toBe(null);
    machine(f, { load1: 48 });
    expect(f.facts().machine).toContain("load 200%");
  });

  test("long lists end in 'and N more' and the whole stays under the cap", () => {
    const f = setup();
    for (let i = 0; i < 20; i++) { f.squad(`s${i}`); f.built(`s${i}`, `u${i}`, "idle", 100 + i); f.ask(`s${i}`, `q${i}`, `Question ${i}?`); }
    for (let i = 20; i < 40; i++) { f.squad(`s${i}`); f.built(`s${i}`, `u${i}`); }
    const lines = render(f.facts());
    expect(lines.length <= MAX_LINES).toBe(true);
    expect(lines.join("\n")).toContain("- and 12 more");
    expect(lines.join("\n")).toContain("## Waits for you (20)");
  });

  test("the command prints the bundle, takes --json, and refuses an unknown project", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1");
    const run = (...args: string[]) => spawnSync(join(REPO, "bin", "ds"), ["status-input", ...args], { encoding: "utf8", env: { ...process.env, DS_STATE_ROOT: f.root, DS_NOW: String(NOW) } });
    expect(run("p").stdout.split("\n")[1]).toBe("Verdict: yes");
    expect(JSON.parse(run("p", "--json").stdout).verdict).toBe("yes");
    expect(run("nope").status).toBe(1);
    expect(run().status).toBe(2);
  });
});

describe("wording", () => {
  const DAY = 86400, ago = (days: number) => NOW - days * DAY;
  const day = (at: number) => { const d = new Date(at * 1000); return `${d.getDate()} ${d.toLocaleString("en-GB", { month: "short" })}`; };
  // A squad with two open units, paused by the given intents.
  const open2 = (set: Row = {}) => {
    const f = setup();
    f.squad("a", set); f.built("a", "u1", "idle"); f.unit("a", "u2", "planned");
    return f;
  };
  // The roles closed their terminals, as the loop leaves a finished pause.
  const stop = (f: ReturnType<typeof setup>, target: Row, opts: PauseOptions, days: number) => {
    pause(f.s, { project: "p", ...target } as any, opts, ago(days));
    f.s.db.run("UPDATE pause_members SET state = 'paused'");
  };
  const builder = { scope: "member", squad: "a", role: "builder", suffix: "u1" };
  const rows = (f: ReturnType<typeof setup>) => f.facts().on_hold.map((h) => [h.title, h.note, h.since]);

  test("an operator pause says you, and since when", () => {
    const f = open2();
    stop(f, { scope: "squad", squad: "a" }, {}, 8);
    expect(rows(f)).toEqual([[null, `paused by you since ${day(ago(8))} (2 open units)`, ago(8)]]);
    expect(f.text()).toContain(`- a — paused by you since ${day(ago(8))} (2 open units)`);
  });
  test("a project pause says the whole project, with the squad's own pause beside it", () => {
    const f = open2();
    stop(f, { scope: "project" }, {}, 9);
    stop(f, { scope: "squad", squad: "a" }, {}, 3);
    expect(rows(f)).toEqual([[null, `the whole project is paused by you since ${day(ago(9))}, paused by you since ${day(ago(3))} (2 open units)`, ago(9)]]);
  });
  test("a spend pause says spend, and since when", () => {
    const f = open2();
    stop(f, builder, { by: "runaway" }, 4);
    expect(rows(f)).toEqual([["Title u1", `paused for spend since ${day(ago(4))}`, ago(4)]]);
  });
  test("a dependency wait says what it waits on, and since when", () => {
    const f = open2();
    stop(f, builder, { source: "dependency", prerequisites: [{ kind: "unit", project: "p", squad: "a", slug: "u2" }] }, 5);
    const [row] = rows(f);
    expect(row![1]).toStartWith("waits on ");
    expect(row![1]).toEndWith(` since ${day(ago(5))}`);
    expect(row![2]).toBe(ago(5));
  });
  test("an on-hold squad with nothing on record says so, with its open units", () => {
    const f = open2({ status: "on-hold", doc: JSON.stringify({ task_id: "a", repo: "path:/r/p", status: "on-hold" }) });
    expect(rows(f)).toEqual([[null, "the squad is on hold: no reason on record (2 open units)", null]]);
  });
  test("one Waiting line per squad, counted by reason", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1");
    f.unit("a", "u2", "planned", { deps: JSON.stringify(["u1"]) });
    f.unit("a", "u3", "planned", { deps: JSON.stringify(["u2"]) });
    f.unit("a", "u4", "planned", { hold: 1 }, { hold: true, hold_reason: "asked to" });
    expect(f.facts().waiting.map((w) => [w.squad, w.units, w.reasons.map((r) => r.units)])).toEqual([["a", 3, [2, 1]]]);
    expect(f.text()).toContain("- a: 3 units: 2 waiting on other work, 1 held: asked to");
  });
  test("done units with an agent at work are not 'no unit yet'", () => {
    const f = setup();
    f.squad("a"); f.unit("a", "u1", "done"); f.squad("b");
    for (const sq of ["a", "b"]) f.worker(`wt_lead_${sq}`, "working", 1);
    for (const sq of ["a", "b"]) f.s.db.run("UPDATE squads SET doc = json_set(doc, '$.worktrees', json_array(?)) WHERE topic = ?", [`wt_lead_${sq}`, sq]);
    expect(f.facts().moving.sort((a, b) => a.squad.localeCompare(b.squad))).toEqual([{ squad: "a", units: ["all its units are done (an agent is working)"] }, { squad: "b", units: ["no unit yet (an agent is working)"] }]);
  });
  test("a done unit beside a cancelled one is not 'all done'", () => {
    const f = setup();
    f.squad("a"); f.unit("a", "u1", "done"); f.unit("a", "u2", "cancelled"); f.worker("wt_lead_a", "working", 1);
    f.s.db.run("UPDATE squads SET doc = json_set(doc, '$.worktrees', json_array('wt_lead_a'))");
    expect(f.facts().moving.map((m) => m.units)).toEqual([["no open unit left (an agent is working)"]]);
  });
  test("long hold reasons do not cut off the later counts", () => {
    const f = setup();
    f.squad("a");
    for (const [i, why] of ["v", "w", "x", "y", "z"].entries()) f.unit("a", `u${i}`, "planned", { hold: 1 }, { hold: true, hold_reason: why.repeat(200) });
    expect(f.text().match(/1 held: /g)?.length).toBe(3);
    expect(f.text()).toContain(", 2 for other reasons");
  });
  test("a cut hold reason keeps no part of an email address", () => {
    const f = setup();
    f.squad("a"); f.unit("a", "u1", "planned", { hold: 1 }, { hold: true, hold_reason: `${"x".repeat(38)} someone@example.com` });
    f.unit("a", "u2", "planned", { hold: 1 }, { hold: true, hold_reason: "later" });
    expect(f.text()).not.toContain("someone");
  });
  test("long times read in hours from 120 min and days from 48 h; --json keeps minutes", () => {
    const f = setup();
    for (const [sq, min] of [["a", 119], ["b", 120], ["c", 2880]] as const) f.squad(sq, {}, min);
    f.squad("d"); f.built("d", "u1", "idle", 150); f.ask("d", "q1", "Which?");
    f.s.db.run("UPDATE questions SET asked_at = ?, doc = json_set(doc, '$.since', ?)", [ago(3), new Date(ago(3) * 1000).toISOString()]);
    const t = f.text();
    expect(t).toContain("(3 days)");
    expect(t).toContain("squad b — 2 h since");
    expect(t).toContain("squad c — 2 days since");
    expect(t).toContain("Title u1 — 2 h — ");
    expect(f.facts().stalled_squads.map((q) => q.minutes)).toContain(2880);
    expect(f.facts().stalled_units[0]!.minutes).toBe(150);
  });
  test("a moving unit whose review stopped says the Builder is working", () => {
    const f = setup();
    f.squad("a"); f.built("a", "u1");
    f.s.upsert("observed_reviews", { project: "p", squad: "a", slug: "u1" }, { state: "stopped", observed_at: NOW });
    expect(f.facts().moving).toEqual([{ squad: "a", units: ["Title u1 (its last review did not finish, its Builder is working)"] }]);
  });
});
