// ticket-proposals.test.ts — linear-watch U2: a project proposal for each Linear ticket someone else assigned you that
// nothing covers yet (bin/loop/squad/ticket-proposals.ts, reconcilers/ and fulfil/ticket-proposals.ts), driven through a
// real Loop and LoopActuator over observed_tickets rows (the observer itself is ticket-watch.test.ts). Covers filing,
// the covered rules, dismiss, withdraw and refile, the cap, two projects on one team (shared-team U3), migration 0075,
// and migration 0078 (watch-ticket-mentions U3: observed_linear's rows move to observed_tickets).
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { LoopActuator } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { MIGRATIONS, migrate, open, type Row, type Store } from "../../bin/loop/core/store.ts";
import linearReconciler from "../../bin/loop/reconcilers/ticket-proposals.ts";
import linearFulfiller from "../../bin/loop/fulfil/ticket-proposals.ts";
import { coverage, covered, linearActions, linearBrief, namesTicket, type Observed } from "../../bin/loop/squad/ticket-proposals.ts";
import {
  PROJECT_PROPOSALS_OPEN_MAX, dismissProjectProposal, fileProjectProposal, listedProjectProposals, projectProposal, proposerLabel, proposerName,
  withdrawProjectProposal,
} from "../../bin/loop/squad/project-proposals.ts";

const T = 1_800_000_000, DAY = 86400;
const ENV = ["DS_LIMIT_TICKET_WATCH", "DS_LIMIT_TICKET_WATCH_EVENTS", "DS_LOOP_TICKET_S", "DS_NOW"] as const;
const saved: Record<string, string | undefined> = {};
beforeAll(() => { for (const k of ENV) saved[k] = process.env[k]; delete process.env.DS_LIMIT_TICKET_WATCH; delete process.env.DS_LIMIT_TICKET_WATCH_EVENTS; delete process.env.DS_NOW; process.env.DS_LOOP_TICKET_S = "600"; });
afterAll(() => { for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
const temp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); temps.push(d); return d; };

// A loop over projects `realp` and `other` (or `labels`); tick(at) is one tick with its actions acted.
function rig(labels = ["realp", "other"]) {
  const s = open(temp("zzlinprop-"));
  stores.push(s);
  for (const p of labels) s.upsert("projects", { label: p }, { home_repo: `path:/fake/${p}`, observed_at: T });
  const act = new LoopActuator({ orca: new FakeOrca(), fulfillers: [linearFulfiller] });
  const loop = new Loop(s, { observers: [], reconcilers: [linearReconciler, linearFulfiller] }, act, { projects: () => labels });
  loop.boot(T);
  let at = T;
  // Each poll is a new DS_LOOP_TICKET_S window, as the observer's are.
  const tick = async (when = (at += 600)) => { await loop.tick(when); await act.drain(); };
  return { s, tick };
}
const watch = (s: Store, project: string, value: string) => s.upsert("config", { project, file: "limits.conf", key: "ticket_watch" }, { value, observed_at: T });
// One observed_tickets row, as the observer writes it: a colleague assigned it an hour before it was first seen.
function seen(s: Store, ticket: string, o: Partial<Observed> = {}) {
  s.upsert("observed_tickets", { source: "linear", ticket }, { team: ticket.split("-")[0], title: `Fix the ${ticket} export`, url: `https://linear.example/issue/${ticket}/fix`,
    description: `The export of ${ticket} drops a column.`, priority: 2, state: "Todo", state_type: "unstarted", assigned_by: "Jan Colleague",
    assigned_at: T - 3600, by_other: 1, first_seen_at: T, seen_at: T, gone_at: null, observed_at: T, ...o });
}
const gone = (s: Store, ticket: string, at: number) => s.db.run("UPDATE observed_tickets SET gone_at = ?, observed_at = ? WHERE ticket = ?", [at, at, ticket]);
const back = (s: Store, ticket: string, at: number) => s.db.run("UPDATE observed_tickets SET gone_at = NULL, seen_at = ?, observed_at = ? WHERE ticket = ?", [at, at, ticket]);
const proposals = (s: Store, project = "realp") =>
  s.db.query(`SELECT id, "from", slug, status, why FROM project_proposals WHERE project = ? ORDER BY CAST(substr(id, 2) AS INTEGER)`).all(project) as Row[];
const events = (s: Store, kind: string) => (s.db.query("SELECT project, payload FROM events WHERE kind = ? ORDER BY id").all(kind) as Row[])
  .map((e) => ({ project: e.project, ...JSON.parse(String(e.payload)) }));

describe("filing", () => {
  test("an uncovered ticket a colleague assigned becomes one open proposal by Linear; a second poll files nothing new", async () => {
    const { s, tick } = rig();
    watch(s, "realp", "linear:PRD");
    seen(s, "PRD-26962");
    await tick();
    expect(proposals(s)).toEqual([{ id: "c1", from: "linear", slug: "prd-26962", status: "proposed", why: null }]);
    const p = projectProposal(s.db, "realp", "c1")!;
    expect(p).toMatchObject({ type: "feature", autonomy: "checkpoints", start: null });
    expect(p.framing).toContain("Linear ticket PRD-26962: Fix the PRD-26962 export");
    expect(p.framing).toContain("https://linear.example/issue/PRD-26962/fix");
    expect(p.framing).toContain(`Assigned to you in Linear by Jan Colleague on ${new Date((T - 3600) * 1000).toISOString().slice(0, 10)} · state: Todo · priority: high.`);
    expect(p.framing).toContain("The export of PRD-26962 drops a column.");
    expect(events(s, "linear_proposed")).toEqual([{ project: "realp", ticket: "PRD-26962", id: "c1" }]);
    expect(proposals(s, "other")).toEqual([]);
    await tick();
    await tick();
    expect(proposals(s)).toEqual([{ id: "c1", from: "linear", slug: "prd-26962", status: "proposed", why: null }]);
    expect(events(s, "linear_proposed")).toHaveLength(1);
    expect(listedProjectProposals(s.db, "realp").map((x) => proposerName(x.from))).toEqual(["Linear"]);
  });

  test("covered, self-assigned and stale tickets file nothing", async () => {
    const { s, tick } = rig();
    watch(s, "realp", "linear:PRD");
    // PRD-2: a unit (of another project) carries it in its title. PRD-3: a squad's framing names it. PRD-4: a squad-level
    // proposal names it. PRD-5: you assigned it yourself. PRD-6: assigned 20 days before it was first seen. PRD-7: a
    // project proposal of an MCP client has its slug. PRD-8: a squad already has the slug as its name.
    s.upsert("units", { project: "other", squad: "sq", slug: "u1" }, { observed_at: T, updated_at: T, doc: JSON.stringify({ title: "[prd-2] carry it" }) });
    s.upsert("squads", { project: "other", topic: "framed" }, { observed_at: T, updated_at: T, framing: "Pick up PRD-3 next.", doc: JSON.stringify({ topic: "framed" }) });
    s.upsert("squads", { project: "realp", topic: "proposer" }, { observed_at: T, updated_at: T, framing: "something else", doc: JSON.stringify({ topic: "proposer",
      proposed_squads: [{ id: "p1", topic: "later", framing: "Then do prd-4 too.", status: "dismissed" }] }) });
    s.upsert("squads", { project: "realp", topic: "prd-8" }, { observed_at: T, updated_at: T, framing: "", doc: JSON.stringify({ topic: "prd-8" }) });
    expect("error" in fileProjectProposal(s, "realp", { framing: "the export", slug: "prd-7" }, "mcp:hermes")).toBe(false);
    for (const t of ["PRD-2", "PRD-3", "PRD-4", "PRD-7", "PRD-8"]) seen(s, t);
    seen(s, "PRD-5", { by_other: 0, assigned_by: "Me Myself" });
    seen(s, "PRD-6", { assigned_at: T - 20 * DAY });
    seen(s, "PRD-9", { assigned_at: T - 13 * DAY });
    await tick();
    expect(proposals(s).filter((p) => p.from === "linear").map((p) => p.slug)).toEqual(["prd-9"]);
  });

  test("a framing naming OPS-123 does not cover OPS-12; OPS-1234 is not OPS-123 either", async () => {
    expect(namesTicket("see OPS-123 first", "OPS-12")).toBe(false);
    expect(namesTicket("see ops-12.", "OPS-12")).toBe(true);
    expect(namesTicket("XOPS-12", "OPS-12")).toBe(false);
    expect(namesTicket("/issue/OPS-12/slug", "OPS-12")).toBe(true);
    const { s, tick } = rig();
    watch(s, "realp", "linear:OPS");
    s.upsert("squads", { project: "realp", topic: "framed" }, { observed_at: T, updated_at: T, framing: "Do OPS-123 and OPS-1234.", doc: JSON.stringify({ topic: "framed" }) });
    seen(s, "OPS-12");
    seen(s, "OPS-123");
    await tick();
    expect(proposals(s).map((p) => p.slug)).toEqual(["ops-12"]);
  });

  test("a dismissed Linear proposal is never filed again, even after the ticket goes and comes back", async () => {
    const { s, tick } = rig();
    watch(s, "realp", "linear:PRD");
    seen(s, "PRD-1");
    await tick();
    expect(dismissProjectProposal(s, "realp", "c1", "not mine")).toEqual({ dismissed: true });
    await tick();
    gone(s, "PRD-1", T + 5000);
    await tick();
    back(s, "PRD-1", T + 6000);
    await tick();
    expect(proposals(s)).toEqual([{ id: "c1", from: "linear", slug: "prd-1", status: "dismissed", why: "not mine" }]);
  });

  test("past the open cap the rest wait; a dismiss makes room on the next pass", async () => {
    const { s, tick } = rig();
    watch(s, "realp", "linear:PRD");
    for (let i = 1; i <= PROJECT_PROPOSALS_OPEN_MAX + 2; i++) seen(s, `PRD-${i}`, { first_seen_at: T + i });
    await tick();
    const open = () => proposals(s).filter((p) => p.status === "proposed").map((p) => p.slug);
    expect(open()).toHaveLength(PROJECT_PROPOSALS_OPEN_MAX);
    expect(open()).not.toContain(`prd-${PROJECT_PROPOSALS_OPEN_MAX + 1}`);
    dismissProjectProposal(s, "realp", "c1", "");
    await tick();
    expect(open()).toHaveLength(PROJECT_PROPOSALS_OPEN_MAX);
    expect(open()).toContain(`prd-${PROJECT_PROPOSALS_OPEN_MAX + 1}`);
    expect(open()).not.toContain(`prd-${PROJECT_PROPOSALS_OPEN_MAX + 2}`);
  });
});

describe("two projects watching one team", () => {
  const shape = (s: Store, project: string) => proposals(s, project).map((p) => [p.id, p.slug, p.status]);
  async function shared() {
    const r = rig(["realp", "alpha"]);
    watch(r.s, "realp", "linear:PRD");
    watch(r.s, "alpha", "linear:ops,prd");
    seen(r.s, "PRD-1");
    await r.tick();
    return r;
  }

  test("each files its own proposal; later polls file and withdraw nothing; an unwatched team files nothing", async () => {
    const { s, tick } = await shared();
    seen(s, "WEB-1");
    await tick();
    await tick();
    for (const p of ["realp", "alpha"]) expect(shape(s, p)).toEqual([["c1", "prd-1", "proposed"]]);
    expect(events(s, "linear_proposed")).toHaveLength(2);
    expect(events(s, "linear_withdrawn")).toEqual([]);
  });

  test("dismiss is per board, and dismissed on both it is never filed again", async () => {
    const { s, tick } = await shared();
    dismissProjectProposal(s, "alpha", "c1", "not here");
    await tick();
    await tick();
    expect(shape(s, "alpha")).toEqual([["c1", "prd-1", "dismissed"]]);
    expect(shape(s, "realp")).toEqual([["c1", "prd-1", "proposed"]]);
    dismissProjectProposal(s, "realp", "c1", "nor here");
    await tick();
    gone(s, "PRD-1", T + 50_000);
    await tick();
    back(s, "PRD-1", T + 60_000);
    await tick();
    for (const p of ["realp", "alpha"]) expect(shape(s, p)).toEqual([["c1", "prd-1", "dismissed"]]);
    expect(events(s, "linear_proposed")).toHaveLength(2);
  });

  for (const [how, start] of [
    ["a spawned proposal", (s: Store) => s.db.run("UPDATE project_proposals SET status = 'spawned', spawned_as = 'export-fix' WHERE project = 'realp' AND id = 'c1'")],
    ["a squad named after the ticket", (s: Store) => s.upsert("squads", { project: "realp", topic: "prd-1" }, { observed_at: T, updated_at: T, framing: "", doc: JSON.stringify({ topic: "prd-1" }) })],
  ] as const) {
    test(`a Start on one board, seen as ${how}, withdraws the other's card for good`, async () => {
      const { s, tick } = await shared();
      start(s);
      await tick();
      await tick();
      expect(proposals(s, "alpha").map((p) => [p.status, p.why])).toEqual([["withdrawn", "PRD-1 is covered by a squad, a unit or another proposal now"]]);
      expect(events(s, "linear_proposed")).toHaveLength(2);
    });
  }

  test("another board's Linear card for a different ticket that names this one still covers it", () => {
    const { s } = rig(["realp", "alpha"]);
    expect("error" in fileProjectProposal(s, "realp", { framing: "Linear ticket PRD-1, follows PRD-2", slug: "prd-1" }, "linear")).toBe(false);
    const c = coverage(s);
    expect(covered(c, "PRD-1", { project: "alpha" })).toBe(false);
    expect(covered(c, "PRD-1", { project: "realp" })).toBe(true);
    expect(covered(c, "PRD-2", { project: "alpha" })).toBe(true);
  });
});

describe("withdraw", () => {
  test("a gone row withdraws the open proposal and its card leaves; the row coming back files a new one", async () => {
    const { s, tick } = rig();
    watch(s, "realp", "linear:PRD");
    seen(s, "PRD-1");
    await tick();
    gone(s, "PRD-1", T + 5000);
    await tick();
    expect(proposals(s)).toEqual([{ id: "c1", from: "linear", slug: "prd-1", status: "withdrawn", why: "PRD-1 is no longer assigned to you, or is done or cancelled" }]);
    expect(listedProjectProposals(s.db, "realp")).toEqual([]);
    expect(events(s, "linear_withdrawn")).toEqual([{ project: "realp", ticket: "PRD-1", id: "c1", why: "PRD-1 is no longer assigned to you, or is done or cancelled" }]);
    back(s, "PRD-1", T + 6000);
    await tick();
    expect(proposals(s).map((p) => [p.id, p.status])).toEqual([["c1", "withdrawn"], ["c2", "proposed"]]);
    gone(s, "PRD-1", T + 7000);
    await tick();
    back(s, "PRD-1", T + 8000);
    await tick();
    expect(proposals(s).map((p) => [p.id, p.status])).toEqual([["c1", "withdrawn"], ["c2", "withdrawn"], ["c3", "proposed"]]);
  });

  test("reassigned by yourself, covered by a squad, or no longer watched: withdrawn", async () => {
    const { s, tick } = rig();
    watch(s, "realp", "linear:PRD,OPS");
    seen(s, "PRD-1"); seen(s, "PRD-2"); seen(s, "OPS-3");
    await tick();
    expect(proposals(s).map((p) => p.status)).toEqual(["proposed", "proposed", "proposed"]);
    s.db.run("UPDATE observed_tickets SET by_other = 0, observed_at = ? WHERE ticket = 'PRD-1'", [T + 10]);
    s.upsert("squads", { project: "realp", topic: "picked" }, { observed_at: T, updated_at: T, framing: "Fix PRD-2.", doc: JSON.stringify({ topic: "picked" }) });
    watch(s, "realp", "linear:PRD");
    await tick();
    expect(proposals(s).map((p) => [p.slug, p.status, p.why])).toEqual([   // filed oldest seen first, then by ticket
      ["ops-3", "withdrawn", "OPS-3's team OPS is not watched by realp now"],
      ["prd-1", "withdrawn", "PRD-1 is no longer known to be assigned by someone else"],
      ["prd-2", "withdrawn", "PRD-2 is covered by a squad, a unit or another proposal now"],
    ]);
  });

  test("a proposal the board is starting waits to be withdrawn; one of another source never is", async () => {
    const { s, tick } = rig();
    watch(s, "realp", "linear:PRD");
    seen(s, "PRD-1");
    await tick();
    s.requestAny("squad-start", { framing: "x", proposal: { topic: "", id: "c1" } }, { project: "realp", squad: "", by: "board" });
    expect(withdrawProjectProposal(s, "realp", "c1", "gone")).toEqual({ error: "proposal c1 is being started" });
    expect("error" in fileProjectProposal(s, "realp", { framing: "about PRD-9", slug: "nine" }, "mcp:hermes")).toBe(false);
    gone(s, "PRD-1", T + 5000);
    await tick();
    expect(proposals(s).map((p) => [p.id, p.status])).toEqual([["c1", "proposed"], ["c2", "proposed"]]);
    // The start ends without a squad (it failed): the withdraw waited, so it lands on its next try.
    s.db.run("UPDATE requests SET done_at = ? WHERE project = 'realp'", [T + 6000]);
    await tick();
    expect(proposals(s).map((p) => [p.id, p.status])).toEqual([["c1", "withdrawn"], ["c2", "proposed"]]);
  });

  test("with no project watching, nothing is filed and an open one goes once its row is gone", async () => {
    const { s, tick } = rig();
    seen(s, "PRD-1");
    await tick();
    expect(proposals(s)).toEqual([]);
    watch(s, "realp", "linear:PRD");
    await tick();
    watch(s, "realp", "-");
    gone(s, "PRD-1", T + 5000);
    await tick();
    expect(proposals(s).map((p) => p.status)).toEqual(["withdrawn"]);
  });
});

describe("rules", () => {
  test("covered skips the open Linear proposal for the same ticket only", () => {
    const { s } = rig();
    expect("error" in fileProjectProposal(s, "realp", { framing: "Linear ticket PRD-1", slug: "prd-1" }, "linear")).toBe(false);
    const c = coverage(s);
    expect(covered(c, "PRD-1")).toBe(true);
    expect(covered(c, "PRD-1", { project: "realp", id: "c1" })).toBe(false);
    expect(covered(c, "PRD-2", { project: "realp", id: "c1" })).toBe(false);
  });

  test("the brief: no name, no priority, no description, and control characters dropped", () => {
    const r = { ticket: "PRD-3", team: "PRD", title: "Bell\x07 rings", url: null, description: "line one\r\nline\x00 two", priority: null, state: null,
      state_type: null, assigned_by: null, assigned_at: null, by_other: 1, first_seen_at: T, seen_at: T, gone_at: null } as Observed;
    expect(linearBrief(r)).toBe("Linear ticket PRD-3: Bell rings\n\nAssigned to you in Linear by someone else (Linear names no one: an automation?).\n\nline one\nline two");
    expect(linearBrief({ ...r, description: "" })).toEndWith("(The ticket has no description.)");
  });

  test("the source's names: Linear on the cards, (MCP) only after a client", () => {
    expect(proposerName("linear")).toBe("Linear");
    expect(proposerLabel("linear")).toBe("Linear");
    expect(proposerLabel("mcp:hermes")).toBe("hermes (MCP)");
    expect(proposerLabel("squad:other/sq:thinker")).toBe("other/sq thinker");
  });

  test("the reconciler's memo: an unchanged signature returns []; a poll, a proposal or a new window runs the pass again", () => {
    const { s } = rig();
    watch(s, "realp", "linear:PRD");
    seen(s, "PRD-1");
    const run = (now: number) => linearReconciler.run({ store: s, project: "realp", now } as never) as unknown[];
    const at = T + 100 * 600;
    expect(run(at)).toHaveLength(1);
    expect(run(at + 1)).toEqual([]);
    expect(run(at + 600)).toHaveLength(1);                     // a new DS_LOOP_TICKET_S window
    expect(run(at + 601)).toEqual([]);
    s.db.run("UPDATE observed_tickets SET observed_at = ?", [at]);
    expect(run(at + 602)).toHaveLength(1);                     // a poll restamped the rows
    fileProjectProposal(s, "realp", { framing: "other work" }, "mcp:hermes");
    expect(run(at + 603)).toHaveLength(1);                     // project_proposals moved
    expect(run(at + 604)).toEqual([]);
  });

  test("a pass with no watch and no open Linear proposal reads nothing more", () => {
    const { s } = rig();
    seen(s, "PRD-1");
    expect(linearActions(s, "realp")).toEqual([]);
  });

  test("a stale actor cannot file a Linear proposal under another source name", () => {
    const { s } = rig();
    expect(fileProjectProposal(s, "realp", { framing: "x" }, "Linear")).toEqual({
      error: "a project-level proposal is filed by an MCP client (mcp:<client>) or a squad role (squad:<project>/<topic>:<role>), not 'Linear'" });
  });
});

describe("migration 0075", () => {
  test("existing proposals keep their rows and ids, and withdrawn becomes a status", () => {
    const dir = temp("zzlinprop-mig-");
    for (const f of readdirSync(MIGRATIONS)) if (f.endsWith(".sql") && f < "0075") copyFileSync(join(MIGRATIONS, f), join(dir, f));
    const dbDir = temp("zzlinprop-db-");
    mkdirSync(dbDir, { recursive: true });
    const db = new Database(join(dbDir, "loop.db"));
    try {
      db.run("PRAGMA foreign_keys = ON");
      migrate(db, dir);
      db.run(`INSERT INTO project_proposals (project, id, "from", slug, framing, type, start, autonomy, status, spawned_as, why, created_at, updated_at) VALUES
        ('realp', 'c1', 'mcp:hermes', 'banner', 'Look at the banner', 'feature', 'plan', 'checkpoints', 'spawned', 'banner', NULL, 10, 11),
        ('realp', 'c4', 'squad:other/sq:lead', NULL, 'Look at the logs', 'testing', NULL, 'checkpoints', 'dismissed', NULL, 'not now', 12, 13),
        ('beta', 'c1', 'mcp:hermes', 'x', 'Open one', 'feature', NULL, 'checkpoints', 'proposed', NULL, NULL, 14, 15)`);
      const before = db.query("SELECT * FROM project_proposals ORDER BY project, id").all();
      expect(() => db.run("UPDATE project_proposals SET status = 'withdrawn' WHERE id = 'c4'")).toThrow();
      expect(migrate(db).applied[0]).toBe("0075-proposal-withdrawn.sql");
      expect(db.query("SELECT * FROM project_proposals ORDER BY project, id").all()).toEqual(before);
      db.run("UPDATE project_proposals SET status = 'withdrawn' WHERE project = 'beta' AND id = 'c1'");
      expect(() => db.run("UPDATE project_proposals SET status = 'gone' WHERE project = 'beta' AND id = 'c1'")).toThrow();
      expect(db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'project_proposals' AND name NOT LIKE 'sqlite_%'").all()).toEqual([{ name: "project_proposals_from" }]);
    } finally { db.close(); }
  });
});

describe("migration 0078", () => {
  test("observed_linear's rows move to observed_tickets as source linear, first_seen_at and gone_at kept", () => {
    const dir = temp("zzlinprop-mig-");
    for (const f of readdirSync(MIGRATIONS)) if (f.endsWith(".sql") && f < "0078") copyFileSync(join(MIGRATIONS, f), join(dir, f));
    const dbDir = temp("zzlinprop-db-");
    const db = new Database(join(dbDir, "loop.db"));
    try {
      db.run("PRAGMA foreign_keys = ON");
      migrate(db, dir);
      db.run(`INSERT INTO observed_linear (ticket, team, title, url, description, priority, state, state_type, assigned_by, assigned_at, by_other,
          first_seen_at, seen_at, gone_at, observed_at) VALUES
        ('PRD-1', 'PRD', 'Fix the export', 'https://linear.example/issue/PRD-1', 'The export drops a column.', 2, 'Todo', 'unstarted', 'Jan Colleague', ${T - 3600}, 1, ${T}, ${T + 600}, NULL, ${T + 600}),
        ('OPS-7', 'OPS', 'Rotate the logs', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 0, ${T - DAY}, ${T - DAY}, ${T}, ${T})`);
      const before = db.query("SELECT * FROM observed_linear ORDER BY ticket").all() as Row[];
      expect(migrate(db).applied[0]).toBe("0078-observed-tickets.sql");
      expect(db.query("SELECT * FROM observed_tickets ORDER BY ticket").all()).toEqual(before.map((r) => ({ source: "linear", ...r })));
      expect(db.query("SELECT name FROM sqlite_master WHERE name = 'observed_linear'").all()).toEqual([]);
      expect(() => db.run(`INSERT INTO observed_tickets (source, ticket, team, title, first_seen_at, seen_at, observed_at) VALUES ('linear', 'PRD-1', 'PRD', 't', 1, 1, 1)`)).toThrow();
      db.run(`INSERT INTO observed_tickets (source, ticket, team, title, first_seen_at, seen_at, observed_at) VALUES ('github', 'PRD-1', 'PRD', 't', 1, 1, 1)`);
    } finally { db.close(); }
  });
});
