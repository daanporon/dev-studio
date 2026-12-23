// members.test.ts — the members reconciler off Orca (orca-backend-alternatives U17e), on the run-free seed
// (tests/loop/contract-seed.ts: the fixture squad on the contract fake, no Run): a finished Tester closes in a
// feature squad (U238), a plain shell in an up member's folder is a stray (U79, U12b), and a second agent the
// loop started there is a duplicate (U97, U12b). Every case also checks that nothing went to Orca. The cases
// that need a Run or Orca's own lists are in members-run.test.ts.
import { limitValueProblem } from "../../bin/lib/operator.ts";
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Fulfiller } from "../../bin/loop/core/actuator.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { members, reconcile, starting, STRAY_EVERY, STRAY_QUIET } from "../../bin/loop/reconcilers/members.ts";
import { open, type Row } from "../../bin/loop/core/store.ts";
import { stateObserver } from "../../bin/loop/observers/state.ts";
import { seed, T, type Seed } from "./contract-seed.ts";
import { tempRoot } from "./temp-roots.ts";

const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);

// The loop over the seed: the fulfillers, the members reconciler, then `between`, whose steps run once after
// the reconcilers found their actions and before they are acted (a terminal that goes meanwhile).
function rig(o: Parameters<typeof seed>[0] = {}) {
  const r = seed(o);
  const between: (() => void)[] = [];
  const hook: Reconciler = { name: "between", run: () => { for (const f of between.splice(0)) f(); } };
  const { tick } = r.loop([...fulfillers, members(r.orca), hook], fulfillers, [stateObserver({ refreshAccounts: () => {}, tokenDir: join(r.d, ".tokens"), lavishDir: join(r.d, ".lavish"), lavishLog: join(r.d, "lavish.log") })]);   // alerts.json back into rows; nothing read or run on the host
  const check = async (at = r.now()) => { await r.look(at); return reconcile(r.ctx(), r.orca); };
  const cards = (kind: string) => {
    const f = join(r.s.root, "fx", "alerts.json");
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts as Row[]).filter((x) => x.kind === kind) : [];
  };
  const events = (kind: string) => (r.s.db.query("SELECT payload FROM events WHERE kind = ? ORDER BY id").all(kind) as { payload: string }[]).map((e) => JSON.parse(e.payload));
  const closes = () => r.of("terminal.close").map((c) => c.id);
  return { ...r, tick, check, cards, events, closes, between };
}
const kinds = (got: { kind: string }[], kind: string) => got.filter((a) => a.kind === kind);

describe("U238: a finished Tester closes in a feature squad", () => {
  const TESTER = "local::/home/user/orca/workspaces/demo/ds-dev-studio-tester-demo";
  // A Tester up in its own terminal; `verdict` writes the finish row of its generation, as `ds finish` does.
  const tester = (r: Seed, squadType: string) => {
    r.s.db.run("UPDATE squads SET type = ? WHERE project = 'fx' AND topic = 'demo'", [squadType]);
    r.s.db.run("INSERT INTO members (project, squad, wt, role, suffix, status, updated_at, observed_at) VALUES ('fx', 'demo', ?, 'tester', 'a1', 'running', ?, ?)", [TESTER, T, T]);
    return r.up("tester", "g-tester");
  };
  const verdict = (r: Seed, outcome = "verdict") => r.s.db.run(`INSERT INTO finishes (key, project, squad, member, wt, unit, gen, outcome, body, at)
    VALUES ('k1', 'fx', 'demo', 'fx/demo/tester-a1', ?, 'a1', 'g-tester', ?, 'pass', ?)`, [TESTER.replace("local::", ""), outcome, T]);
  const want = (r: Seed) => r.s.db.query("SELECT want, want_by FROM members WHERE wt = ?").get(TESTER) as Row;
  const done = (r: Seed) => r.s.db.query("SELECT member, payload FROM events WHERE kind = 'tester_pass_done'").all() as Row[];

  test("its pass ended (a verdict, no agent left): want = gone and one tester_pass_done event, not a second on the next tick", async () => {
    const r = rig(), t = tester(r, "feature");
    verdict(r);
    expect(kinds(await r.check(T + 5), "rebind")).toEqual([]);
    expect(want(r).want ?? null).toBeNull();          // its agent still runs: the pass has not ended
    r.stop(t);
    await r.check(T + 10);
    expect(want(r)).toMatchObject({ want: "gone", want_by: "loop" });
    await r.check(T + 15);
    const ev = done(r);
    expect(ev).toHaveLength(1);
    expect(ev[0].member).toBe(TESTER);
    expect(JSON.parse(String(ev[0].payload))).toMatchObject({ suffix: "a1" });
    expect(r.refused).toEqual([]);
  });

  test("one that dropped out (its agent gone with no verdict) is not closed", async () => {
    const r = rig(), t = tester(r, "feature");
    verdict(r, "failed");
    r.stop(t);
    await r.check(T + 5);
    expect(want(r).want ?? null).toBeNull();
    expect(done(r)).toEqual([]);
  });

  test("a testing squad's Tester is standing and is never closed this way", async () => {
    const r = rig(), t = tester(r, "testing");
    verdict(r);
    r.stop(t);
    await r.check(T + 5);
    expect(want(r).want ?? null).toBeNull();
  });

  // ds-feedback-triage-plan U20: `ds request tester --hold` keeps it up for hand testing. The same started wish
  // without the hold is closed, so the held case is not passing for another reason.
  for (const hold of [true, false]) {
    test(hold ? "a held Tester (hold in its wish) stays up after its pass until the operator closes it" : "the same started wish without the hold is closed", async () => {
      const r = rig(), t = tester(r, "feature");
      const payload = JSON.stringify({ why: "start", request: true, ...(hold ? { hold: true } : {}) });
      r.s.db.run("UPDATE members SET want = 'running', want_payload = ?, want_result = 'done', want_at = ? WHERE wt = ?", [payload, T - 600, TESTER]);
      verdict(r);
      r.stop(t);
      await r.check(T + 600);
      await r.check(T + 605);
      expect(want(r).want).toBe(hold ? "running" : "gone");
      expect(done(r)).toHaveLength(hold ? 0 : 1);
    });
  }
});

// researcher-retire U1: a finished Researcher (a finish row of its generation, its agent gone) is retired:
// want = gone, which the decider's close turns into a removal (contract-removal.test.ts runs that close).
describe("a finished Researcher is retired", () => {
  const RES = "local::/home/user/orca/workspaces/demo/ds-dev-studio-researcher-demo";
  const SS = join(import.meta.dir, "..", "..", "bin", "loop", "squad", "squad-state.ts");
  // A Researcher the Lead asked for (want running), up in its own terminal.
  const researcher = (r: Seed, squadType = "feature") => {
    r.s.db.run("UPDATE squads SET type = ? WHERE project = 'fx' AND topic = 'demo'", [squadType]);
    r.s.db.run(`INSERT INTO members (project, squad, wt, role, suffix, status, want, want_by, want_at, want_result, updated_at, observed_at)
      VALUES ('fx', 'demo', ?, 'researcher', 'r1', 'running', 'running', 'lead', ?, 'done', ?, ?)`, [RES, T - 600, T, T]);
    return r.up("researcher", "g-res");
  };
  const finish = (r: Seed) => r.s.db.run(`INSERT INTO finishes (key, project, squad, member, wt, unit, gen, outcome, body, at)
    VALUES ('k-res', 'fx', 'demo', 'fx/demo/researcher-r1', ?, 'r1', 'g-res', 'verdict', 'report filed', ?)`, [RES.replace("local::", ""), T]);
  const want = (r: Seed) => r.s.db.query("SELECT want, want_by, want_at FROM members WHERE wt = ?").get(RES) as Row;
  // squad-state.sh as a Lead runs it, on the seed's loop.db (the migrated mark makes it write the squad's row).
  const keep = (r: Seed, value: string) => {
    writeFileSync(join(r.d, ".loop-migrated"), "");
    return Bun.spawnSync(["bun", SS, join(r.d, "fx", "squads", "demo.json"), "keep-researchers", value], { env: { ...process.env, DS_STATE_ROOT: r.d }, stderr: "pipe" });
  };
  const doc = (r: Seed) => String(r.s.db.query("SELECT doc FROM squads WHERE project = 'fx' AND topic = 'demo'").get()!.doc);

  for (const squadType of ["feature", "testing"]) {
    test(`in a ${squadType} squad: not while its agent runs; once it finished and its agent is gone, want = gone, and a second tick changes nothing`, async () => {
      const r = rig(), t = researcher(r, squadType);
      finish(r);
      await r.check(T + 5);
      expect(want(r).want).toBe("running");      // its agent still runs: never stopped mid-turn by a gone wish
      r.stop(t);
      await r.check(T + 10);
      const first = want(r);
      expect(first).toMatchObject({ want: "gone", want_by: "loop" });
      await r.check(T + 15);
      expect(want(r)).toEqual(first);
      // The want event records the retire (no event of its own, KTD5), once.
      expect(r.events("want").filter((e) => e.new === "gone").map((e) => [e.by, e.why])).toEqual([["loop", "researcher pass finished"]]);
      expect(r.refused).toEqual([]);
    });
  }

  test("not without a finish of its generation, with want stopped, or while its side host is unreachable", async () => {
    for (const c of ["no finish", "stopped", "unreachable"]) {
      const r = rig(), t = researcher(r);
      if (c !== "no finish") finish(r);
      if (c === "stopped") r.s.db.run("UPDATE members SET want = 'stopped', want_by = 'operator' WHERE wt = ?", [RES]);
      r.stop(t);
      if (c === "unreachable") r.s.db.run("UPDATE members SET host = 'side-a' WHERE wt = ?", [RES]);   // no hosts row: its link is down
      await r.check(T + 5);
      await r.check(T + 10);
      expect([c, want(r).want]).toEqual([c, c === "stopped" ? "stopped" : "running"]);
    }
  });

  test("keep_researchers on keeps it; turned off again, it is retired on the next tick", async () => {
    const r = rig(), t = researcher(r);
    expect(keep(r, "on").exitCode).toBe(0);
    expect(JSON.parse(doc(r)).keep_researchers).toBe(true);
    finish(r);
    r.stop(t);
    await r.check(T + 5);
    await r.check(T + 10);
    expect(want(r).want).toBe("running");
    expect(keep(r, "off").exitCode).toBe(0);
    expect(JSON.parse(doc(r)).keep_researchers).toBeUndefined();
    await r.check(T + 15);
    expect(want(r)).toMatchObject({ want: "gone", want_by: "loop" });
  });

  test("keep-researchers maybe exits 2 and writes nothing", () => {
    const r = rig();
    const before = doc(r);
    const p = keep(r, "maybe");
    expect(p.exitCode).toBe(2);
    expect(p.stderr.toString()).toContain("want on|off");
    expect(doc(r)).toBe(before);
  });
});

describe("a Reviewer that reported and went quiet is closed", () => {
  const REV = "local::/home/user/orca/workspaces/demo/ds-dev-studio-reviewer-demo";
  const H = 3600, iso = (at: number) => new Date(at * 1000).toISOString();
  // A Reviewer the Lead asked for at T - 100, up in its own terminal; its report goes out at T.
  const reviewer = (r: Seed) => {
    r.s.db.run(`INSERT INTO members (project, squad, wt, role, suffix, status, want, want_by, want_at, want_result, since, updated_at, observed_at)
      VALUES ('fx', 'demo', ?, 'reviewer', 'u5', 'running', 'running', 'lead', ?, 'done', ?, ?, ?)`, [REV, T - 600, iso(T - 100), T, T]);
    return r.up("reviewer", "g-rev");
  };
  let sent = 0;
  const mail = (r: Seed, dir: "from" | "to", at: number, o: { read?: boolean; needsReply?: boolean } = {}) => {
    const [to, toS, from, fromS] = dir === "from" ? ["lead", "", "reviewer", "u5"] : ["reviewer", "u5", "lead", ""];
    r.s.db.run(`INSERT INTO messages (key, project, squad, to_role, to_suffix, from_project, from_squad, from_role, from_suffix, subject, body, needs_reply, sent_at, delivered_at, read_at)
      VALUES (?, 'fx', 'demo', ?, ?, 'fx', 'demo', ?, ?, 's', 'b', ?, ?, ?, ?)`,
    [`rev-${++sent}`, to, toS, from, fromS, o.needsReply ? 1 : 0, at, at, o.read === false ? null : at]);
  };
  const want = (r: Seed) => r.s.db.query("SELECT want FROM members WHERE wt = ?").get(REV) as Row;
  const quietWhy = (r: Seed) => r.events("want").filter((e) => e.new === "gone").map((e) => [e.by, e.why]);

  test("after 12 hours of quiet, not before", async () => {
    const r = rig(); reviewer(r);
    mail(r, "from", T);
    await r.check(T + 11 * H);
    expect(want(r).want).toBe("running");
    await r.check(T + 12 * H);
    expect(want(r).want).toBe("gone");
    expect(quietWhy(r)).toEqual([["loop", "reviewer quiet"]]);
    expect(r.refused).toEqual([]);
  });

  test("a follow-up at hour 11 starts the quiet time again", async () => {
    const r = rig(); reviewer(r);
    mail(r, "from", T);
    mail(r, "to", T + 11 * H);
    await r.check(T + 13 * H);
    expect(want(r).want).toBe("running");
    await r.check(T + 23 * H);
    expect(want(r).want).toBe("gone");
  });

  test("reviewer_idle_h takes a whole number of hours only", () => {
    expect(limitValueProblem("reviewer_idle_h", "0")).toBe("");
    for (const bad of ["-1", "1.5", "soon"]) expect(limitValueProblem("reviewer_idle_h", bad)).not.toBe("");
  });

  test("a chat request still waiting keeps it", async () => {
    const r = rig(); reviewer(r);
    mail(r, "from", T);
    r.s.db.run("INSERT INTO requests (project, squad, member, kind, key, created_at) VALUES ('fx', 'demo', ?, 'chat', 'c1', ?)", [REV, T + 60]);
    await r.check(T + 24 * H);
    expect(want(r).want).toBe("running");
  });

  test("its answer to the operator starts the quiet time again", async () => {
    const r = rig(); reviewer(r);
    mail(r, "from", T);
    r.s.db.run("INSERT INTO observed_chat (project, wt, turns) VALUES ('fx', ?, ?)", [REV, JSON.stringify([
      { role: "user", from: "operator", text: "hi", at: T + 60 }, { role: "assistant", text: "done", at: T + 11 * H }])]);
    await r.check(T + 13 * H);
    expect(want(r).want).toBe("running");
    await r.check(T + 23 * H);
    expect(want(r).want).toBe("gone");
  });

  test("an operator chat, sent or typed, starts the quiet time again", async () => {
    for (const c of ["chat request", "typed turn"]) {
      const r = rig(); reviewer(r);
      mail(r, "from", T);
      if (c === "chat request") r.s.db.run("INSERT INTO requests (project, squad, member, kind, key, created_at, done_at) VALUES ('fx', 'demo', ?, 'chat', 'c1', ?, ?)", [REV, T + 11 * H, T + 11 * H]);
      else r.s.db.run("INSERT INTO observed_chat (project, wt, turns) VALUES ('fx', ?, ?)", [REV, JSON.stringify([{ role: "user", from: "operator", text: "hi", at: T + 11 * H }])]);
      await r.check(T + 13 * H);
      expect([c, want(r).want]).toEqual([c, "running"]);
    }
  });

  test("kept: no report, unread mail, an open question, working, stopped by the operator, unreachable, limit 0", async () => {
    const cases = ["no report", "unread", "question", "working", "stopped", "unreachable", "off"];
    for (const c of cases) {
      const r = rig(), t = reviewer(r);
      if (c !== "no report") mail(r, "from", T, { needsReply: c === "question" });
      else mail(r, "to", T);
      if (c === "unread") mail(r, "to", T + 1, { read: false });
      if (c === "working") r.fake.terms.get(t)!.state = "working";
      if (c === "stopped") r.s.db.run("UPDATE members SET want = 'stopped', want_by = 'operator' WHERE wt = ?", [REV]);
      if (c === "unreachable") r.s.db.run("UPDATE members SET host = 'side-a' WHERE wt = ?", [REV]);
      if (c === "off") r.s.db.run("INSERT INTO config (project, file, key, value, observed_at) VALUES ('fx', 'limits.conf', 'reviewer_idle_h', '0', ?)", [T]);
      await r.check(T + 24 * H);
      expect([c, want(r).want]).toEqual([c, c === "stopped" ? "stopped" : "running"]);
    }
  });

  test("a new Reviewer under an old name does not inherit the old report", async () => {
    const r = rig(); reviewer(r);
    mail(r, "from", T - 1000);
    await r.check(T + 24 * H);
    expect(want(r).want).toBe("running");
  });

  test("restarted after its report, or its agent dead: still closed", async () => {
    for (const c of ["restarted", "dead"]) {
      const r = rig(), t = reviewer(r);
      mail(r, "from", T);
      if (c === "restarted") r.s.db.run("UPDATE members SET placed_at = ? WHERE wt = ?", [T + 2 * H, REV]);
      else r.stop(t);
      await r.check(T + 12 * H);
      expect([c, want(r).want]).toEqual([c, "gone"]);
    }
  });

  test("one that recorded ds finish is closed once its agent stops", async () => {
    const r = rig(), t = reviewer(r);
    r.s.db.run(`INSERT INTO finishes (key, project, squad, member, wt, unit, gen, outcome, body, at)
      VALUES ('k-rev', 'fx', 'demo', 'fx/demo/reviewer-u5', ?, 'u5', 'g-rev', 'verdict', 'reviewed', ?)`, [REV.replace("local::", ""), T]);
    await r.check(T + 5);
    expect(want(r).want).toBe("running");
    r.stop(t);
    await r.check(T + 10);
    expect(want(r).want).toBe("gone");
    expect(quietWhy(r)).toEqual([["loop", "reviewer pass finished"]]);
  });
});

describe("a stray shell in a member's folder", () => {
  test("an idle shell in the Builder's folder is closed once, with stray_terminal_closed", async () => {
    const r = rig();
    r.up("builder");
    const sh = r.shell(r.path("builder"), "user@host: ~");
    await r.tick(T + 5);
    expect(r.closes()).toEqual([sh]);
    expect(r.fake.terms.has(sh)).toBe(false);
    expect(r.events("stray_terminal_closed")).toEqual([{ wt: r.wt("builder"), handle: sh, title: "user@host: ~" }]);
    expect(r.cards("stray_terminal")).toEqual([]);
    await r.tick(T + 5 + STRAY_EVERY);
    await r.tick(T + 5 + 2 * STRAY_EVERY);
    expect(r.closes()).toHaveLength(1);
    expect(r.events("stray_terminal_closed")).toHaveLength(1);
    expect(r.refused).toEqual([]);
  });

  // U5 (issue #125): an open `ds account add`'s login terminal is the add's, never a stray, even in a member's folder.
  test("an open account add's quiet login terminal in a member's folder is left alone", async () => {
    const r = rig();
    r.up("builder");
    const sh = r.shell(r.path("builder"), "ds-account-add claude:realp");
    const id = Number(r.s.requestAny("account-add", { agent: "claude", name: "realp", project: "fx" }, { project: "fx" }).row.id);
    const folder = join(r.s.root, "accounts", "claude", "realp");
    mkdirSync(folder, { recursive: true });
    r.s.upsert("requests", { id }, { result: JSON.stringify({ state: "terminal_open", folder, started_at: T, opened_at: T,
      terminal: { via: "tmux", handle: sh, project: "fx" } }) });
    await r.tick(T + 5);
    await r.tick(T + 5 + STRAY_EVERY);
    expect(r.closes()).not.toContain(sh);
    expect(r.events("stray_terminal_closed")).toEqual([]);
    expect(r.cards("stray_terminal")).toEqual([]);
  });

  // U261: the adopted Studio (squad _studio) is no squad member: a shell beside it is never a stray.
  test("a shell in the adopted Studio's folder is left alone", async () => {
    const r = rig();
    const studio = "/home/user/orca/workspaces/fx/ds-fx-studio";
    r.s.upsert("members", { project: "fx", squad: "_studio", wt: `local::${studio}` }, { role: "studio", suffix: "", agent: "claude", gen: "g-studio",
      status: "running", observed_at: T, updated_at: T });
    r.terminal(studio, "g-studio", "studio");
    const sh = r.shell(studio);
    await r.tick(T + 5);
    await r.tick(T + 5 + STRAY_EVERY);
    expect(r.closes()).toEqual([]);
    expect(r.fake.terms.has(sh)).toBe(true);
    expect(r.cards("stray_terminal")).toEqual([]);
    expect(r.refused).toEqual([]);
  });

  test("a busy one gets one card and no close; once it's gone the card goes", async () => {
    const r = rig();
    r.up("builder");
    const sh = r.shell(r.path("builder"), "vim");
    r.fake.setState(sh, "working");
    await r.tick(T + 5);
    await r.tick(T + 5 + STRAY_EVERY);
    await r.tick(T + 5 + 2 * STRAY_EVERY);
    expect(r.closes()).toEqual([]);
    expect(r.cards("stray_terminal")).toHaveLength(1);
    expect(r.cards("stray_terminal")[0]).toMatchObject({ title: "Stray terminal: demo", handle: sh, wt: r.wt("builder") });
    expect(String(r.cards("stray_terminal")[0].question)).toContain(sh);
    r.gone(sh);                                                       // the user closed it
    await r.tick(T + 5 + 3 * STRAY_EVERY);
    await r.tick(T + 5 + 3 * STRAY_EVERY + 1);
    expect(r.cards("stray_terminal")).toEqual([]);
  });

  test("a card clears once its terminal is gone, also when the squad is closed or the agent list can't be read", async () => {
    for (const how of ["closed", "no agent list"]) {
      const r = rig();
      r.up("builder");
      const sh = r.shell(r.path("builder"), "vim");
      r.fake.setState(sh, "working");
      await r.tick(T + 5);
      expect(r.cards("stray_terminal")).toHaveLength(1);
      if (how === "closed") r.s.db.run("UPDATE squads SET status = 'closed' WHERE topic = 'demo'");
      else r.failWalk(true);
      r.gone(sh);
      await r.tick(T + 5 + STRAY_EVERY);
      await r.tick(T + 5 + STRAY_EVERY + 1);
      expect([how, r.cards("stray_terminal")]).toEqual([how, []]);
    }
  });

  test("a busy one that goes idle is closed and its card resolved", async () => {
    const r = rig();
    r.up("builder");
    const sh = r.shell(r.path("builder"), "make");
    r.fake.setState(sh, "working");
    await r.tick(T + 5);
    expect(r.cards("stray_terminal")).toHaveLength(1);
    r.fake.setState(sh, "idle");
    await r.tick(T + 5 + STRAY_EVERY);
    expect(r.closes()).toEqual([sh]);
    expect(r.cards("stray_terminal")).toEqual([]);
  });

  test("an idle one whose close fails gets one card and is not closed again every pass", async () => {
    const r = rig();
    r.up("builder");
    const sh = r.shell(r.path("builder"), "bash");
    r.closeFails.add(sh);
    await r.tick(T + 5);
    await r.tick(T + 5 + STRAY_EVERY);
    await r.tick(T + 5 + 2 * STRAY_EVERY);
    expect(r.closes()).toHaveLength(1);
    expect(r.cards("stray_terminal")).toHaveLength(1);
    expect(String(r.cards("stray_terminal")[0].question)).toContain("could not close it");
    expect(r.events("stray_terminal_closed")).toEqual([]);
  });

  test("with no native state the loop cannot see into the shell: one card, the shell left open", async () => {
    const r = rig({ caps: { state: "none" } });
    r.up("builder");
    const sh = r.shell(r.path("builder"));
    await r.tick(T + 5);
    await r.tick(T + 5 + STRAY_EVERY);
    expect(r.closes()).toEqual([]);
    expect(r.cards("stray_terminal")).toHaveLength(1);
    expect(String(r.cards("stray_terminal")[0].question)).toContain("cannot say whether something runs in it");
    expect(r.fake.terms.has(sh)).toBe(true);
  });

  test("none for a folder whose member has no live agent or is starting, and none closed while the folder can't be read", async () => {
    const r = rig();
    r.shell(r.path("thinker"));                                       // the thinker has no agent terminal
    r.up("builder");
    expect(kinds(await r.check(T + 5), "stray")).toEqual([]);
    r.up("lead");
    const lead = r.s.db.query("SELECT id FROM members WHERE project = 'fx' AND wt = ?").get(r.wt("lead")) as { id: number };
    r.s.db.run("INSERT INTO episodes (project, subject, kind, episode_key, state, source, started_at, observed_at) VALUES ('fx', ?, 'action:member', 'start:0', 'running', 'loop', ?, ?)", [`member:${lead.id}`, T, T]);
    const lb = r.shell(r.path("lead"));
    expect(kinds(await r.check(T + 10), "stray")).toEqual([]);
    r.s.db.run("UPDATE episodes SET state = 'done', ended_at = ? WHERE kind = 'action:member'", [T]);   // the start settled
    expect(kinds(await r.check(T + 15), "stray").map((a) => a.subject)).toEqual([`stray:${lb}`]);
    // A folder the backend can't list: the stray found at the last look waits for the close's own read.
    for (let n = 0; n < 2; n++) r.fail("terminal.list", "tmux: no server running");
    await r.tick(T + 20);
    expect(r.closes()).toEqual([]);
    await r.tick(T + 25);
    expect(r.closes()).toEqual([lb]);
  });

  test("a shell with output in the last STRAY_QUIET is in use: not closed or carded until it goes quiet", async () => {
    const r = rig();
    r.up("builder");
    const bash = r.shell(r.path("builder"), "bash"), vim = r.shell(r.path("builder"), "vim");
    r.fake.terms.get(bash)!.last = T;
    r.fake.terms.get(vim)!.last = T;
    r.fake.setState(vim, "working");
    await r.tick(T + 5);
    await r.tick(T + STRAY_QUIET - 1);
    expect(r.closes()).toEqual([]);
    expect(r.cards("stray_terminal")).toEqual([]);
    await r.tick(T + STRAY_QUIET + STRAY_EVERY);
    expect(r.closes()).toEqual([bash]);
    expect(r.cards("stray_terminal").map((c) => c.handle)).toEqual([vim]);
  });

  test("a shell that prints between the find and the close is left for a later look", async () => {
    const r = rig();
    r.up("builder");
    const sh = r.shell(r.path("builder"), "bash");
    let n = 0;   // the observer reads its output first, the close's own look second
    r.hooks.before = (op, req) => { if (op === "terminal.last_output" && req.id === sh && ++n === 2) r.fake.terms.get(sh)!.last = T + 5; };
    await r.tick(T + 5);
    expect(r.closes()).toEqual([]);
    await r.tick(T + 5 + STRAY_QUIET + 1);
    expect(r.closes()).toEqual([sh]);
  });
});

// U97: a member folder with two agents the loop started keeps the member's own (its generation); each other one
// gets one `duplicate` action: idle closed, busy carded after 30 min.
describe("a duplicate agent in a member's folder", () => {
  // The member's agent and an older one beside it, of another generation.
  const two = (r: Seed) => ({ own: r.up("builder"), old: r.dup("builder") });

  test("the older idle one gets one duplicate action and is closed, with duplicate_agent_closed", async () => {
    const r = rig(), { own, old } = two(r);
    const got = kinds(await r.check(T + 5), "duplicate");
    expect(got.map((a) => [a.subject, (a.payload as { handle: string }).handle])).toEqual([[`duplicate:${old}`, old]]);
    await r.tick(T + 10);
    expect(r.closes()).toEqual([old]);
    expect([...r.fake.terms.keys()].filter((id) => r.fake.terms.get(id)!.t.cwd === r.path("builder"))).toEqual([own]);
    expect(r.events("duplicate_agent_closed")).toEqual([{ wt: r.wt("builder"), handle: old, title: "builder" }]);
    expect(r.cards("duplicate_agent")).toEqual([]);
    expect(r.refused).toEqual([]);
  });

  test("the older busy one is not closed; still busy after 30 min it gets one card", async () => {
    const r = rig(), { old } = two(r);
    r.fake.setState(old, "working");
    await r.tick(T + 5);
    await r.tick(T + 5 + 900);
    expect(r.closes()).toEqual([]);
    expect(r.cards("duplicate_agent")).toEqual([]);
    await r.tick(T + 5 + 1800);
    await r.tick(T + 5 + 1860);
    expect(r.closes()).toEqual([]);
    expect(r.cards("duplicate_agent")).toHaveLength(1);
    expect(r.cards("duplicate_agent")[0]).toMatchObject({ handle: old, wt: r.wt("builder") });
  });

  test("a busy one that goes idle is closed and gets no card", async () => {
    const r = rig(), { old } = two(r);
    r.fake.setState(old, "working");
    await r.tick(T + 5);
    r.fake.setState(old, "idle");
    await r.tick(T + 65);
    await r.tick(T + 125);
    expect(r.closes()).toEqual([old]);
    expect(r.cards("duplicate_agent")).toEqual([]);
  });

  test("an idle one whose close fails gets one card and is not closed again every pass", async () => {
    const r = rig(), { old } = two(r);
    r.closeFails.add(old);
    await r.tick(T + 5);
    await r.tick(T + 65);
    await r.tick(T + 125);
    expect(r.closes()).toHaveLength(1);
    expect(r.cards("duplicate_agent")).toHaveLength(1);
    expect(r.events("duplicate_agent_closed")).toEqual([]);
  });

  test("one already gone before the close is done, with no event", async () => {
    const r = rig(), { old } = two(r);
    r.between.push(() => r.gone(old));
    await r.tick(T + 5);
    expect(r.closes()).toEqual([]);
    expect(r.events("duplicate_agent_closed")).toEqual([]);
    expect(r.cards("duplicate_agent")).toEqual([]);
  });

  test("one agent, or a plain shell beside it, gets no duplicate", async () => {
    const r = rig();
    r.up("builder");
    expect(kinds(await r.check(T + 5), "duplicate")).toEqual([]);
    r.shell(r.path("builder"));
    expect(kinds(await r.check(T + 10), "duplicate")).toEqual([]);
  });
});

// U151 review: nothing fulfils a `stopped` member wish yet, so it must not read as a start in
// flight forever (which would hold the drift settle, duplicate check and rebinds for that member).
test("a start in progress is a lock or a start claim waiting to be acted again, never the wish alone (U152)", () => {
  const s = open(tempRoot("zzstart-"));
  try {
    const m = { id: 7, project: "p", wt: "wt_7", want: "stopped", want_result: null };
    expect(starting({ ...m, want: "running" }, 1000, s)).toBe(false);
    expect(starting(m, 1000, s)).toBe(false);
    // A start claim running in the background holds it, whatever the wish says now.
    s.db.run("INSERT INTO episodes (project, subject, kind, episode_key, state, source, started_at, observed_at) VALUES ('p', 'member:7', 'action:member', 'want:1', 'running', 'loop', 1, 1)");
    expect(starting(m, 1000, s)).toBe(true);
    // A boot reset (or a wait/retry) leaves it pending, to be acted again: still in flight.
    s.db.run("UPDATE episodes SET state = 'pending', action = '{}'");
    expect(starting(m, 1000, s)).toBe(true);
    s.db.run("UPDATE episodes SET state = 'done', ended_at = 2, action = NULL");
    expect(starting(m, 1000, s)).toBe(false);
    // An open worker-start call for its worktree is a start in flight too.
    s.db.run("INSERT INTO orca_calls (retry_id, key, op, sender, at, state, project, member) VALUES ('rid-7', 'k', 'worker-start', 'term_9', 1, 'sent', 'p', 'wt_7')");
    expect(starting(m, 1000, s)).toBe(true);
    s.db.run("UPDATE orca_calls SET state = 'completed'");
    expect(starting(m, 1000, s)).toBe(false);
  } finally { s.close(); }
});
