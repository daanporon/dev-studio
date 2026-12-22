// contract-observe.test.ts — orca-backend-alternatives U12: the loop decides for a squad off Orca from
// the contract observer (bin/loop/observers/contract.ts) and the finish rows (bin/loop/squad/finish-read.ts),
// never from Orca, on the rig of contract-rig.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { walkReality } from "../../bin/loop/core/decide.ts";
import { view } from "../../bin/loop/squad/member-state.ts";
import { contractObserver, readState } from "../../bin/loop/observers/contract.ts";
import { folderNow, herdrIdle } from "../../bin/loop/squad/contract-terminal.ts";
import { fakeContract } from "../../bin/loop/fakes/contract.ts";
import type { ContractSeat } from "../../bin/loop/drivers/types.ts";
import { wake, type Wake } from "../../bin/loop/pause/wake.ts";
import { git } from "../../bin/loop/io/worktrees.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { checked, fail, type Backend } from "../../bin/backend/contract.ts";
import { HERDR_CAPS, herdrBackend } from "../../bin/backend/herdr.ts";
import type { LiveAccount } from "../../bin/loop/observers/orca.ts";
import { fakeHerdr, type FakePane } from "./fake-herdr.ts";
import { onTestEnd, tempRoot } from "./temp-roots.ts";
import type { Action, Reconciler } from "../../bin/loop/core/plugins.ts";
import { crashCapped } from "../../bin/loop/squad/member-state.ts";
import { cleanRigs, add, creates, finish, lead, live, LONG, member, members, pathOf, rig, sends, SQ, startLead, startMember, started, T, term, unit, worker, type Rig } from "./contract-rig.ts";

afterEach(cleanRigs);

describe("readState: what the loop reads for a terminal on a backend with no native state", () => {
  const base = { native: null, out: null, transcript: null, tail: "❯ ", walk: "running", now: 100, quiet: 10 };
  test("no agent process reads idle whatever the backend says; else a native answer wins", () => {
    expect(readState({ ...base, walk: "none", out: 99, native: "working" })).toBe("idle");
    expect(readState({ ...base, native: "waiting" })).toBe("waiting");
    expect(readState({ ...base, walk: "unknown", native: "working" })).toBe("working");
  });
  test("output or the transcript within chat_quiet_s, or esc to interrupt, reads working", () => {
    expect(readState({ ...base, out: 95 })).toBe("working");
    expect(readState({ ...base, transcript: 95 })).toBe("working");
    expect(readState({ ...base, tail: "✻ Thinking… (esc to interrupt)\n❯ " })).toBe("working");
  });
  test("quiet with an empty prompt and a live agent reads idle; a draft or no prompt is unknown", () => {
    expect(readState({ ...base, out: 80 })).toBe("idle");
    expect(readState({ ...base, tail: "❯ half a line" })).toBe("unknown");
    expect(readState({ ...base, tail: "$ " })).toBe("unknown");
    expect(readState({ ...base, walk: "unknown" })).toBe("unknown");
  });
});

describe("readState: herdr's idle is checked, not final", () => {
  const base = { native: "idle", out: 40, transcript: 40, tail: "❯ ", walk: "running", now: 100, quiet: 10 };
  const busy = "✻ Thinking… (esc to interrupt)\n❯ ";
  test("a working screen reads working on herdr, idle on orca-lite", () => {
    expect(readState({ ...base, backend: "herdr", tail: busy })).toBe("working");
    expect(readState({ ...base, backend: "orca-lite", tail: busy })).toBe("idle");
  });
  test("an ended turn reads done, fresh output working", () => {
    expect(readState({ ...base, backend: "herdr", ended: true })).toBe("done");
    expect(readState({ ...base, backend: "orca-lite", ended: true })).toBe("idle");
    expect(readState({ ...base, backend: "herdr", out: 95 })).toBe("working");
  });
  test("with nothing against it the idle stands, never unknown", () => {
    expect(readState({ ...base, backend: "herdr" })).toBe("idle");
    expect(readState({ ...base, backend: "herdr", tail: "a screen nobody knows" })).toBe("idle");
    expect(readState({ ...base, backend: "herdr", walk: "unknown" })).toBe("idle");
  });
  test("native working and waiting are returned at once on both", () => {
    for (const backend of ["herdr", "orca-lite"]) {
      expect(readState({ ...base, backend, native: "working", ended: true })).toBe("working");
      expect(readState({ ...base, backend, native: "waiting" })).toBe("waiting");
    }
  });
});

describe("a herdr squad's idle is checked where the loop reads and closes", () => {
  const MARK = "✻ Thinking… (esc to interrupt)";
  test("the observer reads a member and a stray with a working screen as working", async () => {
    const r = await rig({ state: "native" }, { backend: "herdr" });
    await startLead(r);
    const b = await startMember(r, "builder", "u8");
    const own = term(r, b);
    const made = await r.fake.call("terminal.create", { cwd: pathOf(b), label: "shell", env: {} });
    if (!made.ok) throw new Error(made.error.message);
    for (const x of [own, r.fake.terms.get(made.terminal.id)!]) { x.lines.push(MARK); x.state = "idle"; }
    await r.tick();
    expect(worker(r.s, b)?.state).toBe("working");
    for (const handle of [own.t.id, made.terminal.id])
      expect(JSON.parse(String(r.s.get("observed_terminals", { project: "fx", handle })?.doc)).state).toBe("working");
  }, LONG);
  test("the re-read before a close says working for it, idle only on a quiet screen", async () => {
    const fake = fakeContract({ state: "native" }, { now: () => 40 });
    const made = await fake.call("terminal.create", { cwd: "/w", label: "x", env: {} });
    if (!made.ok) throw new Error(made.error.message);
    const x = fake.terms.get(made.terminal.id)!;
    x.state = "idle";
    const seat = { backend: "herdr", caps: fake.caps, ask: fake.call.bind(fake) } as unknown as ContractSeat;
    const state = async () => { const t = await folderNow(seat, "/w", 100, 10); return Array.isArray(t) ? t[0]?.state : t.error; };
    expect(await state()).toBe("idle");
    x.lines.push(MARK);
    expect(await state()).toBe("working");
  });
  test("an unreadable screen is working, a gone terminal idle", () => {
    expect(herdrIdle({ ok: false, error: { code: "failed", message: "no" } }, null, 100, 10)).toBe("working");
    expect(herdrIdle({ ok: false, error: { code: "not_found", message: "no" } }, null, 100, 10)).toBe("idle");
    expect(herdrIdle({ ok: true, text: "❯ " }, 95, 100, 10)).toBe("working");
  });
});

describe("readState: a finished turn (U43)", () => {
  const base = { native: null, out: 99, transcript: 40, tail: "❯ ", walk: "running", now: 100, quiet: 10, ended: true };
  test("a transcript that ends on an assistant message with the agent alive reads done, even with fresh window output", () => {
    expect(readState(base)).toBe("done");
    expect(readState({ ...base, ended: false })).toBe("working");
  });
  test("esc to interrupt still reads working; no agent reads idle; an unwalked agent is not done", () => {
    expect(readState({ ...base, tail: "✻ Thinking… (esc to interrupt)\n❯ " })).toBe("working");
    expect(readState({ ...base, walk: "none" })).toBe("idle");
    expect(readState({ ...base, walk: "unknown" })).not.toBe("done");
  });
});

describe("the contract observer reads the transcript (U43)", () => {
  const turns = (...t: object[]) => JSON.stringify(t);
  const seed = (r: Rig, m: Row, o: { mtime: number; size?: number; chatSize?: number; turns: string }) => {
    const wt = String(m.wt), path = `/t/${pathOf(m).replace(/\W/g, "-")}.jsonl`;
    r.s.upsert("observed_transcripts", { path }, { project: "fx", wt, mtime: o.mtime, size: o.size ?? 10, observed_at: r.now() });
    r.s.upsert("observed_chat", { project: "fx", wt }, { agent: "claude", source: "transcript", path, read_to: 10, size: o.chatSize ?? o.size ?? 10, turns: o.turns, updated_at: r.now() });
    r.s.upsert("observed_tokens", { worker: pathOf(m).replace(/[^A-Za-z0-9]/g, "-"), model: "m" }, { output: 1234, observed_at: r.now() });
  };
  test("a Builder that ended its turn reads done with its last words and the transcript's time, not the window's", async () => {
    const r = await rig({ state: "none" });
    await startLead(r);
    const b = await startMember(r, "builder", "u43");
    const at = r.now() - 600;
    seed(r, b, { mtime: at, turns: turns({ role: "user", text: "go", at }, { role: "assistant", text: "NEEDED FROM YOU\nanswer me. Default: blocked", at }) });
    term(r, b).last = r.now() + 5;                // the window's status line keeps moving
    await r.tick();
    expect(worker(r.s, b)).toMatchObject({ state: "done", said: "NEEDED FROM YOU answer me. Default: blocked", tokens: 1234, last_output_at: at });
  }, LONG);
  test("a transcript the chat row has not read whole, or ending on a tool call or a user line, is not done", async () => {
    const r = await rig({ state: "none" });
    await startLead(r);
    const b = await startMember(r, "builder", "u44");
    const at = r.now() - 600, done = { role: "assistant", text: "finished", at };
    seed(r, b, { mtime: at, size: 20, chatSize: 10, turns: turns(done) });
    await r.tick();
    expect(worker(r.s, b)?.state).not.toBe("done");
    seed(r, b, { mtime: at, turns: turns(done, { role: "assistant", text: "3 tools", tool: "3 tools", at }) });
    await r.tick();
    expect(worker(r.s, b)?.state).not.toBe("done");
    seed(r, b, { mtime: at, turns: turns(done, { role: "user", text: "more", at }) });
    await r.tick();
    expect(worker(r.s, b)?.state).not.toBe("done");
  }, LONG);
  test("with no transcript the row keeps the window's activity", async () => {
    const r = await rig({ state: "none" });
    await startLead(r);
    const b = await startMember(r, "builder", "u45");
    const quiet = r.now() - 300;
    term(r, b).last = quiet;
    await r.tick();
    expect(worker(r.s, b)).toMatchObject({ last_output_at: quiet, said: null });
    expect(worker(r.s, b)?.state).not.toBe("done");
  }, LONG);
});

describe("the contract observer reads the branch a Builder is on", () => {
  const tree = (r: Rig, b: Row) => r.s.get("observed_worktrees", { project: "fx", wt: String(b.wt) });
  test("a worktree switched to a branch of its own reads that branch, and its unit's PR is found", async () => {
    const r = await rig();
    await startLead(r);
    const b = await startMember(r, "builder", "u3x");
    r.s.db.run("UPDATE worktrees SET branch = 'loop-made' WHERE host = 'local' AND path = ?", [pathOf(b)]);
    r.s.upsert("config", { project: "fx", file: "github", key: `repo:path:${r.repo}` }, { value: "o/r", observed_at: T });
    unit(r, b, "u3x", "dispatched");
    r.s.upsert("observed_prs", { project: "fx", ref: "o/r#41" }, { pr: 41, repo: "o/r", head: "builder-made", state: "OPEN", observed_at: T });
    await r.tick();
    expect(tree(r, b)?.branch).toBe("ds-fx-builder-u3x-ontmux");   // the folder's own branch, not the row's
    const g = await git(["-C", pathOf(b), "checkout", "-q", "-b", "builder-made"]);
    expect(g.code).toBe(0);
    await r.tick(2);
    expect(tree(r, b)?.branch).toBe("builder-made");
    expect(r.s.db.query("SELECT pr FROM units WHERE project = 'fx' AND slug = 'u3x'").get()).toMatchObject({ pr: "41" });
  }, LONG);
  test("a detached HEAD or a folder with no git keeps the loop's row", async () => {
    const r = await rig();
    await startLead(r);
    const b = await startMember(r, "builder", "u3y");
    r.s.db.run("UPDATE worktrees SET branch = 'loop-made' WHERE host = 'local' AND path = ?", [pathOf(b)]);
    const g = await git(["-C", pathOf(b), "checkout", "-q", "--detach"]);
    expect(g.code).toBe(0);
    await r.tick();
    expect(tree(r, b)?.branch).toBe("loop-made");
  }, LONG);
});

describe("the loop decides for a squad off Orca (U12)", () => {
  test("a crashed member with no finish row is restarted", async () => {
    const r = await rig();
    await startLead(r);
    const b = await startMember(r, "builder", "u1"), bp = pathOf(b);
    unit(r, b, "u1", "dispatched");
    r.fake.exit(term(r, b).t.id);                 // the terminal and its agent are gone
    await r.tick();
    expect(worker(r.s, b)).toMatchObject({ presence: "none" });
    expect(worker(r.s, b)?.gone_at).not.toBeNull();
    for (let i = 0; i < 6 && live(r.fake, bp).length === 0; i++) await r.tick();
    expect(creates(r.fake, bp)).toHaveLength(2);
    expect(live(r.fake, bp)).toHaveLength(1);
  }, LONG);

  test("killing the agent while its shell stays reads crashed: the decider restarts it in a new terminal", async () => {
    const r = await rig();
    const l = await startLead(r), lp = pathOf(l), first = term(r, l).t.id;
    r.killed.add(first);                          // claude died; the tmux window and its shell are still there
    await r.tick();
    expect(worker(r.s, l)).toMatchObject({ walk: "none", presence: "none", state: "idle" });
    expect(JSON.parse(String(r.s.get("observed_worktrees", { project: "fx", wt: String(l.wt) })?.doc))).toMatchObject({ agents: 0 });
    for (let i = 0; i < 6 && creates(r.fake, lp).length < 2; i++) await r.tick();
    expect(creates(r.fake, lp)).toHaveLength(2);
    const t = live(r.fake, lp);
    expect(t).toHaveLength(1);                    // the old shell's terminal was closed first
    expect(t[0].t.id).not.toBe(first);
  }, LONG);

  test("a walk that fails reads unknown, never none: the live member is not started again (U31)", async () => {
    const r = await rig();
    const l = await startLead(r), lp = pathOf(l);
    r.failWalk(true);                             // e.g. a Mac whose ps timed out: agent-accounts exits 1
    await r.tick(4);
    expect(worker(r.s, l)).toMatchObject({ walk: "unknown" });
    expect(worker(r.s, l)?.presence).not.toBe("none");
    expect(walkReality(r.s, member(r.s, Number(l.id)), r.now())).not.toBe("none");
    expect(creates(r.fake, lp)).toHaveLength(1);
    expect(live(r.fake, lp)).toHaveLength(1);
  }, LONG);

  test("a Builder that crashes after its finish row while its unit is open is restarted", async () => {
    const r = await rig();
    await startLead(r);
    const b = await startMember(r, "builder", "u2"), bp = pathOf(b);
    unit(r, b, "u2", "dispatched");
    finish(r, b, "ok");
    r.fake.exit(term(r, b).t.id);
    for (let i = 0; i < 8 && creates(r.fake, bp).length < 2; i++) await r.tick();
    expect(creates(r.fake, bp)).toHaveLength(2);
  }, LONG);

  test("a finished Builder is retired once its unit is done", async () => {
    const r = await rig();
    await startLead(r);
    const b = await startMember(r, "builder", "u3"), bp = pathOf(b), firstTerm = term(r, b).t.id;
    unit(r, b, "u3", "done", 31);
    r.s.upsert("observed_prs", { project: "fx", ref: `${SQ}/u3` }, { pr: 31, state: "MERGED", observed_at: r.now() });
    // Its output still moves (a tmux pane reads working): the finish row says its work ended.
    term(r, b).last = r.now() + 5;
    await r.tick(2);
    expect(member(r.s, Number(b.id)).want).not.toBe("gone");
    finish(r, b, "ok");
    for (let i = 0; i < 8 && live(r.fake, bp).length > 0; i++) { term(r, b) && (term(r, b).last = r.now() + 5); await r.tick(); }
    expect(member(r.s, Number(b.id)).want).toBe("gone");
    expect(live(r.fake, bp)).toHaveLength(0);
    expect(creates(r.fake, bp)).toHaveLength(1);
    // The observer still reads it after the wish: its closed terminal is seen gone, so the close stops once.
    await r.tick(3);
    expect(worker(r.s, b)?.gone_at).not.toBeNull();
    expect(walkReality(r.s, member(r.s, Number(b.id)), r.now())).toBe("none");
    expect(r.fake.calls.filter((c) => c.op === "terminal.close" && (c.req as { id: string }).id === firstTerm)).toHaveLength(1);
  }, LONG);

  test("a Tester that finished and exited is not started again and is retired", async () => {
    const r = await rig();
    await startLead(r);
    const t = await startMember(r, "tester", "t1"), tp = pathOf(t);
    finish(r, t, "verdict");
    expect(view(r.s, member(r.s, Number(t.id)))).toBe("stopped");
    r.killed.add(term(r, t).t.id);                // its agent exits; the shell stays
    await r.tick(8);
    expect(creates(r.fake, tp)).toHaveLength(1);
    expect(member(r.s, Number(t.id)).want).toBe("gone");
    const ev = r.s.db.query("SELECT * FROM events WHERE kind = 'tester_pass_done' AND project = 'fx' AND squad = ?").all(SQ) as Row[];
    expect(ev).toHaveLength(1);
    expect(ev[0].member).toBe(String(t.wt));
  }, LONG);

  test("the Lead hears once of each failed and no-PR finish", async () => {
    const r = await rig();
    await startLead(r);
    const a = await startMember(r, "builder", "u4"), b = await startMember(r, "builder", "u5");
    unit(r, a, "u4", "dispatched");
    unit(r, b, "u5", "dispatched");
    finish(r, a, "failed", r.now() - 200, "tests red\nsee the log");
    finish(r, b, "no-pr", r.now() - 200, "nothing to change");
    await r.tick(4);
    const reqs = (slug: string) => r.acted.filter((x) => x.kind === "request.file" && String(x.episode).startsWith(`failed|${slug}|gen:`));
    expect(reqs("u4")).toHaveLength(1);
    expect(reqs("u5")).toHaveLength(1);
    const [fa, fb] = [String((reqs("u4")[0].payload as Row).text), String((reqs("u5")[0].payload as Row).text)];
    expect((reqs("u4")[0].payload as Row).target).toBe(SQ);
    expect(fa).toStartWith("failed report:");
    expect(fa).toContain("ds finish");
    expect(fa).toContain("tests red / see the log");
    expect(fb).toStartWith("report with no PR:");
  }, LONG);

  test("wake() pokes an idle member on a backend with no native state", async () => {
    let ask = "", got: Wake | null = null;
    const waker: Reconciler = { name: "waker", run: (ctx) => {
      if (!ask) return [];
      got = wake(ctx, ask, "check your inbox, from the test", "test", "w1");
      ask = "";
      return got.actions;
    } };
    const r = await rig({ state: "none" }, { extra: [waker] });
    const l = await startLead(r);
    // Claude draws its prompt: the output moved, so it reads working until chat_quiet_s (10 s) passes.
    const t = term(r, l);
    t.lines.push("╭────╮", "│ ❯  │", "╰────╯");
    t.last = r.now();
    await r.tick();
    expect(worker(r.s, l)?.state).toBe("working");
    await r.tick(2);
    expect(worker(r.s, l)?.state).toBe("idle");
    expect(r.fake.calls.some((c) => c.op === "agent.state")).toBe(false);
    ask = String(l.wt);
    await r.tick(2);
    expect(got!.status).toBe("sent");
    expect(sends(r.fake, term(r, l).t.id)).toContain("check your inbox, from the test");
  }, LONG);

  test("a mixed project over ten ticks: the Orca observer marks no member off Orca gone, and nothing restarts it", async () => {
    const r = await rig();
    const l = await startLead(r), b = await startMember(r, "builder", "u6");
    unit(r, b, "u6", "dispatched");
    const ps = r.orcaReads();
    await r.tick(10);
    expect(r.orcaReads()).toBeGreaterThan(ps);       // the Orca observer did run
    for (const m of [l, b]) {
      expect(creates(r.fake, pathOf(m))).toHaveLength(1);
      expect(worker(r.s, m)?.gone_at ?? null).toBeNull();
      expect(r.s.get("observed_worktrees", { project: "fx", wt: String(m.wt) })?.gone_at ?? null).toBeNull();
      const terms = r.s.db.query("SELECT gone_at FROM observed_terminals WHERE project = 'fx' AND wt = ?").all(String(m.wt)) as Row[];
      expect(terms.length).toBe(1);
      expect(terms[0].gone_at).toBeNull();
    }
    expect(r.walks()).toBeGreaterThanOrEqual(10);
  }, LONG);
});

describe("a window back at its shell is an agent gone (U32)", () => {
  test("past the launch grace it reads gone though an agent runs in its folder, a poke types nothing, and it is restarted", async () => {
    let ask = "", got: Wake | null = null;
    const waker: Reconciler = { name: "waker", run: (ctx) => {
      if (!ask) return [];
      got = wake(ctx, ask, "check your inbox, from the test", "test", "w1");
      ask = "";
      return got.actions;
    } };
    const r = await rig({ state: "none" }, { extra: [waker] });
    const l = await startLead(r), lp = pathOf(l), first = term(r, l).t.id;
    const t0 = term(r, l);
    t0.lines.push("╭────╮", "│ ❯  │", "╰────╯");    // an idle prompt, so wake() pokes it
    t0.last = r.now();
    r.fake.toShell(first);                        // the agent exited to bash; the walk still sees one in the folder
    await r.tick(3);
    expect(worker(r.s, l)).toMatchObject({ walk: "running" });   // a fresh terminal is a shell until its launch runs
    ask = String(l.wt);
    await r.tick();
    expect(got!.status).toBe("sent");
    const old = r.fake.terms.get(first)!;
    expect([...old.lines, old.input].join("\n")).not.toContain("check your inbox, from the test");
    expect(r.fake.calls.filter((c) => c.op === "terminal.send" && (c.req as { text?: string }).text === "check your inbox, from the test")
      .map((c) => (c.req as { agent_only?: boolean }).agent_only)).toEqual([true]);
    await r.tick();                               // past SHELL_GRACE_S
    expect(worker(r.s, l)).toMatchObject({ walk: "none", presence: "none" });
    for (let i = 0; i < 6 && creates(r.fake, lp).length < 2; i++) await r.tick();
    expect(creates(r.fake, lp)).toHaveLength(2);
    const t = live(r.fake, lp);
    expect(t).toHaveLength(1);                    // the shell's window was closed first
    expect(t[0].t.id).not.toBe(first);
  }, LONG);

  test("a live agent's window is unchanged: read running, and a poke is typed", async () => {
    const r = await rig({ state: "none" });
    const l = await startLead(r), lp = pathOf(l);
    await r.tick(8);
    expect(worker(r.s, l)).toMatchObject({ walk: "running", presence: "running" });
    expect(creates(r.fake, lp)).toHaveLength(1);
  }, LONG);
});

describe("an agent that stops again right after a restart, before a walk read it", () => {
  const GRACE = 5 * 60;
  const real = (r: Rig, m: Row) => walkReality(r.s, member(r.s, Number(m.id)), r.now());
  // Ticks until the loop made terminal number `n` in the member's folder.
  const until = async (r: Rig, m: Row, n: number, ticks = 8) => {
    for (let i = 0; i < ticks && creates(r.fake, pathOf(m)).length < n; i++) await r.tick();
    expect(creates(r.fake, pathOf(m))).toHaveLength(n);
  };
  const crash = (r: Rig, m: Row) => { for (const t of live(r.fake, pathOf(m))) r.fake.exit(t.t.id); };
  // Its terminal is seen gone, the loop starts it again, and that agent is gone too before the next tick.
  const twice = async (r: Rig, m: Row) => {
    crash(r, m);
    await until(r, m, 2);
    crash(r, m);
    await r.tick();
  };

  test("it is starting for the spawn grace, then gone, and gets a new start", async () => {
    const r = await rig();
    const l = await startLead(r);
    await twice(r, l);
    const placed = Number(member(r.s, Number(l.id)).placed_at);
    expect(Number(worker(r.s, l)?.gone_at)).toBeLessThanOrEqual(placed);   // the first death's time, kept
    expect(real(r, l)).toBe("starting");
    await r.tick(1, GRACE - 10 - (r.now() - placed));
    expect(real(r, l)).toBe("starting");
    expect(creates(r.fake, pathOf(l))).toHaveLength(2);
    await until(r, l, 3);
    expect(r.now() - placed).toBeGreaterThanOrEqual(GRACE);
    await r.tick(3);
    expect(real(r, l)).toBe("running");
    expect(live(r.fake, pathOf(l))).toHaveLength(1);
  }, LONG);

  test("with a list that fails since the grace it stays unknown and is not started", async () => {
    const r = await rig();
    const l = await startLead(r);
    await twice(r, l);
    const list = r.fake.call.bind(r.fake);
    r.fake.call = ((op: string, req: never) => (op === "terminal.list" ? Promise.resolve({ ok: false, error: { code: "failed", message: "no server" } }) : list(op as never, req))) as typeof r.fake.call;
    await r.tick(1, GRACE);
    await r.tick(5);
    expect(real(r, l)).toBe("unknown");
    expect(creates(r.fake, pathOf(l))).toHaveLength(2);
    r.fake.call = list;
    await until(r, l, 3);
  }, LONG);

  test("with a walk that fails since the grace it stays unknown and is not started", async () => {
    const r = await rig();
    const l = await startLead(r);
    await twice(r, l);
    r.failWalk(true);
    await r.tick(1, GRACE);
    await r.tick(5);
    expect(real(r, l)).toBe("unknown");
    expect(creates(r.fake, pathOf(l))).toHaveLength(2);
    r.failWalk(false);
    await until(r, l, 3);
  }, LONG);

  test("an agent process still in its folder with no terminal is never gone", async () => {
    const r = await rig();
    const l = await startLead(r);
    await twice(r, l);
    r.loose.push(pathOf(l));
    await r.tick(1, GRACE);
    await r.tick(5);
    expect(real(r, l)).toBe("unknown");
    expect(creates(r.fake, pathOf(l))).toHaveLength(2);
    r.loose.length = 0;
    await until(r, l, 3);
  }, LONG);

  test("a terminal that shows up late but inside the grace gets no second start", async () => {
    const r = await rig();
    const l = await startLead(r);
    crash(r, l);
    await until(r, l, 2);
    const slow = live(r.fake, pathOf(l))[0]!;
    r.fake.terms.delete(slow.t.id);               // not listed yet
    const counted = 1;   // the first agent's exit
    await r.tick(1, GRACE - 30);
    expect(real(r, l)).toBe("starting");
    expect(r.s.get("episodes", { project: "fx", subject: "ontmux.lead", kind: "crash" })?.count).toBe(counted);   // not a crash of the new start
    r.fake.terms.set(slow.t.id, slow);
    await r.tick(1, 10);
    await r.tick(1, GRACE);
    await r.tick(3);
    expect(real(r, l)).toBe("running");
    expect(creates(r.fake, pathOf(l))).toHaveLength(2);
  }, LONG);

  // Every agent the loop starts for this member stops before the next tick.
  const crashing = async (r: Rig, m: Row, ticks: number, step: number) => {
    for (let i = 0; i < ticks; i++) { crash(r, m); await r.tick(1, step); }
  };

  test("a Lead that stops right after every start is given up on after three, and a Restart starts it again", async () => {
    const r = await rig();
    const l = await startLead(r);
    const row = () => member(r.s, Number(l.id));
    await crashing(r, l, 60, 30);
    expect(crashCapped(r.s, row())).toBe(true);
    expect(creates(r.fake, pathOf(l))).toHaveLength(3);
    const said = r.acted.filter((a) => a.kind === "alert" && a.subject === "ontmux.lead").map((a) => String(a.payload?.text));
    expect(said.at(-1)).toContain("crash 3 in a row");
    // What the board's Restart writes for a member the loop gave up on (board-server.ts, restart).
    r.s.want("member", String(l.id), "running", { by: "board", why: "board restart", rearm: true, payload: { why: "start" } });
    r.s.db.run("UPDATE members SET want_at = ? WHERE id = ?", [r.now(), l.id!]);   // the rig's clock, not the host's
    r.s.wishOnce(String(l.id), "restart", { at: r.now(), by: "board", mode: "now", why: "board restart" });
    await until(r, l, 4);
    await r.tick(3);
    expect(real(r, l)).toBe("running");
    expect(crashCapped(r.s, row())).toBe(false);
    expect(creates(r.fake, pathOf(l))).toHaveLength(4);
  }, LONG);

  test("an agent the loop stopped itself is no crash", async () => {
    const asked: Action[] = [];
    const r = await rig({}, { extra: [{ name: "stopper", scope: "host", run: () => asked.splice(0) }] });
    const l = await startLead(r);
    for (let k = 1; k <= 3; k++) {
      asked.push({ project: "fx", squad: "ontmux", member: String(l.wt), subject: `member:${l.id}`, kind: "member",
        episode: `stop:rss:${k}`, payload: { id: Number(l.id), stop: true, why: "rss" } });
      await until(r, l, k + 1);
      await r.tick(4, k === 1 ? 5 : 90);          // the next stop: inside the spawn grace, then past it
      expect(real(r, l)).toBe("running");
    }
    expect(r.s.get("episodes", { project: "fx", subject: "ontmux.lead", kind: "crash" })?.count ?? 0).toBe(0);
  }, LONG);

  test("a Lead stopped by a stop wish is no crash", async () => {
    const r = await rig();
    const l = await startLead(r);
    r.s.want("member", String(l.id), "stopped", { by: "board" });
    await r.tick(6);
    expect(live(r.fake, pathOf(l))).toHaveLength(0);
    await r.tick(4, 60);
    expect(r.s.get("episodes", { project: "fx", subject: "ontmux.lead", kind: "crash" })?.count ?? 0).toBe(0);
  }, LONG);

  test("a crash still counts when the loop closed another terminal in the folder", async () => {
    const r = await rig();
    const l = await startLead(r);
    for (const kind of ["stray", "duplicate"])
      r.s.db.run("INSERT INTO orca_calls (retry_id, key, op, project, squad, member, at, state, settled_at) VALUES (?, ?, 'terminal.close', 'fx', 'ontmux', ?, ?, 'completed', ?)",
        [`t-${kind}`, `${kind}-close:t9`, String(l.wt), r.now(), r.now()]);
    crash(r, l);
    await until(r, l, 2);
    expect(r.s.get("episodes", { project: "fx", subject: "ontmux.lead", kind: "crash" })?.count ?? 0).toBe(1);
  }, LONG);

  test("a Lead given up on and started again by hand is no longer given up on once it keeps running", async () => {
    const r = await rig();
    const l = await startLead(r);
    const capped = () => crashCapped(r.s, member(r.s, Number(l.id)));
    // The agent exits and its terminal stays open on a shell.
    for (let i = 0; i < 60 && !capped(); i++) { for (const t of live(r.fake, pathOf(l))) r.killed.add(t.t.id); await r.tick(1, 30); }
    expect(capped()).toBe(true);
    const t = live(r.fake, pathOf(l))[0]!;
    r.killed.delete(t.t.id);
    t.t.created_at = r.now();
    await r.tick(3, 30);
    expect(real(r, l)).toBe("running");
    expect(capped()).toBe(true);                  // not before it has run past the crash window
    await r.tick(25, 30);
    expect(capped()).toBe(false);
    const n = creates(r.fake, pathOf(l)).length;
    r.killed.add(t.t.id);
    await until(r, l, n + 1, 20);
  }, LONG);

  test("the Agent presence unknown card closes once the loop can tell again", async () => {
    const r = await rig();
    const l = await startLead(r);
    await twice(r, l);
    r.failWalk(true);
    await r.tick(1, GRACE);
    await r.tick(3, GRACE);
    const raised = r.acted.filter((a) => a.kind === "alert" && a.payload?.title === "Agent presence unknown");
    expect(raised).toHaveLength(1);
    // The card as fulfil/alert.ts writes it: the rig runs no operator queue.
    const p = raised[0]!.payload as Row, doc = { asker: "sweep", title: p.title, kind: p.card, member: raised[0]!.member, since: new Date(r.now() * 1000).toISOString() };
    r.s.upsert("observed_alerts", { project: "fx", id: "unknown-1" }, { doc: JSON.stringify(doc), observed_at: r.now() });
    const cleared = () => r.acted.filter((a) => a.kind === "alert-clear" && a.payload?.id === "unknown-1").map((a) => a.payload?.why);
    await r.tick();
    expect(cleared()).toEqual([]);
    r.failWalk(false);
    await r.tick(3);
    expect(cleared()[0]).toBe("the loop can tell again whether it runs");
    expect(real(r, l)).toBe("running");
  }, LONG);
});

describe("the tree a native backend shows (U21f)", () => {
  test("parents native: observed_worktrees.parent is the parent the backend shows; groups: the loop's own record", async () => {
    for (const parents of ["native", "groups"] as const) {
      const r = await rig({ parents });
      const l = await startLead(r), b = await startMember(r, "builder", "u1");
      await r.tick();
      const tree = (m: Row) => r.s.get("observed_worktrees", { project: "fx", wt: String(m.wt) })?.parent ?? null;
      r.s.db.run("UPDATE worktrees SET parent_path = '/loop/says' WHERE host = 'local' AND path = ?", [pathOf(b)]);
      r.fake.trees.set(pathOf(b), "/backend/shows");
      await r.tick(2);
      expect(tree(b)).toBe(parents === "native" ? "local::/backend/shows" : "local::/loop/says");
      if (parents === "native") {
        r.fake.trees.delete(pathOf(b));   // moved to the top level in the backend
        await r.tick(2);
        expect(tree(b)).toBeNull();
      }
      void l;
    }
  }, LONG);
});

describe("a herdr backend is read once per tick", () => {
  type Herdr = Awaited<ReturnType<typeof fakeHerdr>>;
  const NOW = Math.floor(Date.now() / 1000);
  const QUIET = NOW - 3600;
  const folder = (project: string, squad: string, i: number) => `/w/${project}/${squad}/${i}`;
  const store = (): Store => { const s = open(tempRoot("zzonce-")); onTestEnd(() => s.close()); return s; };
  function squad(s: Store, project: string, topic: string, n: number, backend = "herdr") {
    s.upsert("squads", { project, topic }, { backend, status: "building", observed_at: NOW, updated_at: NOW });
    for (let i = 0; i < n; i++)
      s.db.run("INSERT INTO members (project, squad, role, suffix, wt, gen, status, observed_at, updated_at) VALUES (?, ?, 'builder', ?, ?, ?, 'running', ?, ?)",
        [project, topic, `u${i}`, `local::${folder(project, topic, i)}`, `g-${topic}-${i}`, NOW, NOW]);
  }
  const pane = (h: Herdr, project: string, topic: string, i: number, more: Partial<FakePane> = {}) =>
    h.add({ id: `${topic}-${i}`, cwd: folder(project, topic, i), ...more });
  // The screens' hashes are kept as last changed an hour ago, so no terminal reads working for being new.
  async function quiet(h: Herdr) {
    await herdrBackend(h.sock).call("terminal.observe", {});
    for (const p of h.panes.values()) p.tokens.ds_oa = String(QUIET);
    h.calls.length = 0;
  }
  // An agent runs in the folder of every pane the test did not leave at a shell.
  const walkOf = (...hs: Herdr[]) => async (): Promise<LiveAccount[]> => hs.flatMap((h) => [...h.panes.values()].filter((p) => p.agent !== null)
    .map((p, i) => ({ cwd: p.cwd, agent: "claude", account: "system", kind: "main", model: "opus", pid: 100 + i, start: QUIET })));
  const opByOp = (b: Backend): Backend => ({ call: (op, req) => (op === "terminal.observe" ? Promise.resolve(fail("unsupported", "op by op") as never) : b.call(op, req)) });
  const observer = (hs: Record<string, Herdr>, wrap: (b: Backend) => Backend = (b) => b) => contractObserver({
    backends: (_name, project) => ({ backend: wrap(herdrBackend(hs[project]!.sock)), caps: HERDR_CAPS }), walk: walkOf(...Object.values(hs)) });
  const ran = (o: ReturnType<typeof observer>, s: Store, project = "fx", tick = 1) =>
    Promise.resolve(o.run({ store: s, project, tick, now: NOW + tick * 60, fired: [], poked: new Set() }));
  const rows = (s: Store) => ["observed_terminals", "observed_workers", "observed_worktrees"].map((t) => s.db.query(`SELECT * FROM ${t} ORDER BY 1, 2`).all() as Row[]);
  const termRow = (s: Store, handle: string, project = "fx") => s.get("observed_terminals", { project, handle });
  const errors = (s: Store) => (s.db.query("SELECT squad, payload FROM events WHERE kind = 'plugin_error'").all() as Row[]).map((e) => [e.squad, JSON.parse(String(e.payload)).error]);

  test("six squads of five members: one pane.list and one pane.read per pane", async () => {
    const h = await fakeHerdr(), s = store();
    for (let q = 0; q < 6; q++) { squad(s, "fx", `s${q}`, 5); for (let i = 0; i < 5; i++) pane(h, "fx", `s${q}`, i); }
    const o = observer({ fx: h });
    for (const tick of [1, 2]) {
      h.calls.length = 0;
      await ran(o, s, "fx", tick);
      expect(h.of("pane.list")).toHaveLength(1);
      expect(h.of("pane.read").map((p) => p.pane_id).sort()).toEqual([...h.panes.keys()].sort());
    }
    expect(s.db.query("SELECT COUNT(*) AS n FROM observed_workers WHERE gone_at IS NULL AND suspect = 0").get()).toEqual({ n: 30 });
  });

  test("the rows are the ones the reads op by op give", async () => {
    for (const sharedFirst of [true, false]) {
      const h = await fakeHerdr(), one = store(), each = store();
      for (const s of [one, each]) { squad(s, "fx", "a", 5); squad(s, "fx", "b", 1); }
      pane(h, "fx", "a", 0, { status: "working" });
      pane(h, "fx", "a", 1, { screen: "all done\n❯ " });
      pane(h, "fx", "a", 2, { screen: "✻ Thinking… (esc to interrupt)\n❯ " });
      pane(h, "fx", "a", 3, { agent: null, status: "unknown", screen: "$ " });
      pane(h, "fx", "a", 4);
      pane(h, "fx", "b", 0, { status: "blocked" });
      h.add({ id: "stray-idle", cwd: folder("fx", "a", 0), gen: null, label: "shell" });
      h.add({ id: "stray-busy", cwd: folder("fx", "a", 0), gen: null, label: "shell", screen: "✻ Thinking… (esc to interrupt)" });
      h.add({ id: "stray-blind", cwd: folder("fx", "a", 1), gen: null, label: "shell", unreadable: true });
      await quiet(h);
      const runs = [{ o: observer({ fx: h }), s: one }, { o: observer({ fx: h }, opByOp), s: each }];
      if (!sharedFirst) runs.reverse();
      for (const { o, s } of runs) await ran(o, s, "fx", 1);
      h.panes.delete("a-4");
      h.panes.get("a-1")!.screen = "more\n❯ ";   // its screen moved: one of the two paths writes the new time
      for (const { o, s } of runs) await ran(o, s, "fx", 2);
      expect(rows(one)).toEqual(rows(each));
      const state = (id: string) => JSON.parse(String(termRow(one, id)?.doc)).state;
      expect(["a-0", "a-2", "a-3", "b-0", "stray-idle", "stray-busy", "stray-blind"].map(state)).toEqual(["working", "working", "idle", "waiting", "idle", "working", "working"]);
      const gone = NOW + 120;
      expect(termRow(one, "a-4")?.gone_at).toBe(gone);
      expect(one.get("observed_workers", { project: "fx", wt: `local::${folder("fx", "a", 3)}` })?.walk).toBe("none");
      expect(errors(one)).toEqual([]);
    }
  });

  test("a pane whose read fails makes its own member suspect, no other", async () => {
    const h = await fakeHerdr(), s = store();
    squad(s, "fx", "a", 2); squad(s, "fx", "b", 1);
    pane(h, "fx", "a", 0); pane(h, "fx", "a", 1, { unreadable: true }); pane(h, "fx", "b", 0);
    await ran(observer({ fx: h }), s);
    const suspect = (topic: string, i: number) => s.get("observed_workers", { project: "fx", wt: `local::${folder("fx", topic, i)}` })?.suspect;
    expect([suspect("a", 0), suspect("a", 1), suspect("b", 0)]).toEqual([0, 1, 0]);
    expect(termRow(s, "a-1")?.gone_at).toBeNull();
  });

  test("a failed answer changes no row of any squad, and is asked for once", async () => {
    const h = await fakeHerdr(), s = store();
    for (const q of ["a", "b", "old"]) { squad(s, "fx", q, 2); pane(h, "fx", q, 0); pane(h, "fx", q, 1); }
    const o = observer({ fx: h });
    await ran(o, s);
    s.upsert("squads", { project: "fx", topic: "old" }, { status: "closed" });
    const before = rows(s);
    h.panes.clear(); h.calls.length = 0; h.down.add("pane.list");
    await ran(o, s, "fx", 2);
    expect(rows(s)).toEqual(before);
    expect(h.of("pane.list")).toHaveLength(1);
    expect(errors(s)).toEqual([]);
  });

  test("a squad whose write throws is named in a plugin_error, and the others are written", async () => {
    const h = await fakeHerdr(), s = store();
    for (const q of ["a", "b", "c"]) { squad(s, "fx", q, 1); pane(h, "fx", q, 0); }
    const upsert = s.upsert.bind(s);
    s.upsert = ((table: string, key: Row, set: Row) => {
      if (table === "observed_workers" && key.wt === `local::${folder("fx", "b", 0)}`) throw new Error("no room");
      return upsert(table as never, key as never, set as never);
    }) as typeof s.upsert;
    await ran(observer({ fx: h }), s);
    expect(["a-0", "b-0", "c-0"].map((id) => termRow(s, id) !== null)).toEqual([true, false, true]);
    expect(errors(s)).toEqual([["b", "no room"]]);
  });

  test("a backend that throws is asked once and named once, and so is one the loop has no adapter for", async () => {
    const s = store(), fake = fakeContract({}, { observe: true }), broken = checked(fake);
    fake.lie = "terminal.observe";
    squad(s, "fx", "a", 1); squad(s, "fx", "b", 1); squad(s, "fx", "z", 1, "tmux");
    const o = contractObserver({ walk: async () => [], backends: (name) => {
      if (name === "tmux") throw new Error("no adapter");
      return { backend: broken, caps: fake.caps };
    } });
    await ran(o, s);
    expect(fake.calls.filter((c) => c.op === "terminal.observe")).toHaveLength(1);
    expect(errors(s).map(([squad]) => squad)).toEqual(["a", "z"]);
    expect(errors(s)[1]).toEqual(["z", "no adapter"]);
  });

  test("two projects in one tick each get their own server's terminals", async () => {
    const fx = await fakeHerdr(), fy = await fakeHerdr(), s = store();
    squad(s, "fx", "a", 2); squad(s, "fy", "b", 2);
    for (const i of [0, 1]) { pane(fx, "fx", "a", i); pane(fy, "fy", "b", i); }
    const o = observer({ fx, fy });
    for (const tick of [1, 2]) await Promise.all([ran(o, s, "fx", tick), ran(o, s, "fy", tick)]);
    expect(s.db.query("SELECT project, handle, gone_at FROM observed_terminals ORDER BY project, handle").all()).toEqual(
      [["fx", "a-0"], ["fx", "a-1"], ["fy", "b-0"], ["fy", "b-1"]].map(([project, handle]) => ({ project, handle, gone_at: null })));
    expect(s.db.query("SELECT COUNT(*) AS n FROM observed_workers WHERE gone_at IS NULL").get()).toEqual({ n: 4 });
  });

  test("a closed squad's terminal is marked gone, with another squad on the backend and without one", async () => {
    for (const other of [true, false]) {
      const h = await fakeHerdr(), s = store();
      squad(s, "fx", "old", 2); pane(h, "fx", "old", 0); pane(h, "fx", "old", 1);
      if (other) { squad(s, "fx", "a", 1); pane(h, "fx", "a", 0); }
      const o = observer({ fx: h });
      await ran(o, s);
      s.upsert("squads", { project: "fx", topic: "old" }, { status: "closed" });
      h.panes.delete("old-0"); h.calls.length = 0;
      await ran(o, s, "fx", 2);
      expect([termRow(s, "old-0")?.gone_at, termRow(s, "old-1")?.gone_at]).toEqual([NOW + 120, null]);
      expect(h.of("pane.list")).toHaveLength(1);
      expect(h.of("pane.read")).toHaveLength(other ? 2 : 0);
    }
  });

  test("a Studio moved after the terminals were listed keeps the terminal its move recorded", async () => {
    const h = await fakeHerdr(), s = store(), home = "/w/fx/studio";
    s.upsert("projects", { label: "fx" }, { studio_wt: `local::${home}`, doc: JSON.stringify({ studio_backend: "herdr" }), observed_at: NOW });
    squad(s, "fx", "a", 1); pane(h, "fx", "a", 0);
    h.add({ id: "studio-1", cwd: home, label: "studio", gen: "g-studio" });
    const o = observer({ fx: h }), held = () => (s.db.query("SELECT handle FROM members WHERE squad = '_studio'").get() as Row | null)?.handle;
    await ran(o, s);
    expect(held()).toBe("studio-1");
    expect(h.of("pane.list")).toHaveLength(1);
    h.hooks.before = (c) => { if (c.method === "pane.read") s.db.run("UPDATE members SET handle = 'studio-2' WHERE squad = '_studio'"); };
    await ran(o, s, "fx", 2);
    expect(held()).toBe("studio-2");
  });

  test("a backend that answers op by op is asked for the whole answer once, not every tick", async () => {
    const s = store(), fake = fakeContract();
    squad(s, "fx", "a", 1, "tmux"); squad(s, "fx", "b", 1, "tmux");
    const o = contractObserver({ backends: () => ({ backend: fake, caps: fake.caps }), walk: async () => [] });
    for (const tick of [1, 2, 3]) await ran(o, s, "fx", tick);
    expect(fake.calls.filter((c) => c.op === "terminal.observe")).toHaveLength(1);
    expect(fake.calls.filter((c) => c.op === "terminal.list")).toHaveLength(6);
  });
});
