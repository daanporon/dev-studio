// afk-decide.test.ts — a Thinker decides while the operator is away (conventions/afk.md): with AFK on, a Lead's or
// Thinker's ask-operator.sh must carry --afk-risk; a Thinker's low or medium question is answered at once via afk
// (never on the board) and linked in afk_decisions; high puts the card on the board; PR questions and pickers pass.
// The operator keeps or changes a decision (`ds afk keep|change`, the `afk-review` request) and the Thinker settles a change.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";

const ROOT = join(import.meta.dir, "..", "..");
const T = Date.UTC(2026, 11, 10, 18) / 1000;
const roots: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const PLAIN = ["## In plain words", "", "- **What you get:** a thing.", "- **Steps:** two changes.",
  "- **Risky or can't be undone:** nothing.", "- **Cost and time:** a few runs.", "- **You are approving:** the thing.", ""].join("\n");

function setup(o: { autonomy?: string } = {}) {
  const root = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "afk-decide-")); roots.push(root);
  const store = open(root); stores.push(store);
  writeFileSync(join(root, ".loop-migrated"), "");
  store.upsert("projects", { label: "p" }, { observed_at: 1 });
  store.upsert("squads", { project: "p", topic: "t" }, { backend: "tmux", worktree_provider: "git", observed_at: 1, updated_at: 1 });
  const sq = join(root, "p", "squads"); mkdirSync(sq, { recursive: true });
  const state = join(sq, "t.json");
  writeFileSync(state, JSON.stringify({ status: "running", waiting_on_you: [], units: [{ slug: "u1", status: "dispatched" }], autonomy: o.autonomy ?? "checkpoints" }));
  writeFileSync(join(sq, "t-x-plan.md"), `# X plan\n\n${PLAIN}\n## Rest\n`);
  const log = join(root, "backend.log"), stub = join(root, "backend.sh");
  writeFileSync(stub, `#!/usr/bin/env bash\necho "$*" >> "${log}"\ncase "$1" in current) echo wt_me ;; esac\n`); chmodSync(stub, 0o755);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DS_|ORCA_|CLAUDE_PROJECT_DIR|BACKEND)/.test(k)));
  const run = (cmd: string[], at = T, env: Record<string, string> = {}) => {
    const r = Bun.spawnSync(cmd, { cwd: root, env: { ...clean, PWD: root, TZ: "UTC", DS_STATE_ROOT: root, DS_NOW: String(at), BACKEND: stub, ...env } });
    return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString().trim() };
  };
  const ds = (a: string[], at = T, env?: Record<string, string>) => run([join(ROOT, "bin", "ds"), ...a], at, env);
  // A structured ask: <id> <asker> [extra flags…], run as that asker (DS_MEMBER), as a role terminal is.
  const ask = (id: string, asker: string, ...extra: string[]) => runAs(`p/t/${asker}`, id, asker, ...extra);
  const runAs = (member: string, id: string, asker: string, ...extra: string[]) => run([join(ROOT, "bin", "role", "ask-operator.sh"), state, id, asker, "true",
    "--title", `Pick for ${id}`, "--question", "Which way?", "--option", "fast", "the quick way", "--option", "slow", "the careful way",
    "--recommend", "1", "--why", "it is enough", ...extra], T, { DS_MEMBER: member });
  const plan = (id: string, rec: string, ...extra: string[]) => run([join(ROOT, "bin", "role", "ask-operator.sh"), state, id, "thinker", "true",
    "--title", "Approve plan?", "--question", "Approve?", "--option", "approved", "builds", "--option", "changes", "revise",
    "--recommend", rec, "--why", "tests green", "--doc", join(sq, "t-x-plan.md"), ...extra], T, { DS_MEMBER: "p/t/thinker" });
  const board = () => JSON.parse(readFileSync(state, "utf8"));
  const pings = () => { try { return readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("ping ")); } catch { return []; } };
  const rows = (id: string) => store.db.query("SELECT status, answer, answered_via FROM questions WHERE project = 'p' AND squad = 't' AND id = ? ORDER BY seq").all(id) as Row[];
  const decisions = () => store.db.query("SELECT question, asker, risk, why, unit, plan, spell, verdict, verdict_text, settled_at FROM afk_decisions ORDER BY id").all() as Row[];
  const afkOn = (note?: string) => expect(ds(["afk", "p", "on", ...(note ? ["--note", note] : [])]).code).toBe(0);
  return { root, store, state, ds, run, ask, runAs, plan, board, pings, rows, decisions, afkOn };
}

test("AFK on: a Lead's and a Thinker's plain ask is refused with the rules and the note; nothing is on the board", () => {
  const f = setup(); f.afkOn("ship the notes");
  for (const asker of ["lead", "thinker"]) {
    const r = f.ask("q1", asker);
    expect(r.code).toBe(1);
    expect(r.err).toContain("NOT on the board — the operator is away");
    expect(r.err).toContain("note: ship the notes");
    expect(r.err).toContain("--afk-risk <low|medium|high>");
    expect(r.err).toContain("conventions/afk.md");
    expect(r.err).toContain("Rate what happens if your recommended option is taken");
    expect(r.err).toContain("Never high plus going ahead.");
  }
  expect(f.board()).toMatchObject({ status: "running", waiting_on_you: [] });
  expect(f.rows("q1")).toEqual([]);
  expect(f.pings()).toEqual([]);
});

test("a Thinker's low leaves a row answered via afk, an afk_decisions row and no open card", () => {
  const f = setup(); f.afkOn();
  const r = f.ask("q1", "thinker", "--afk-risk", "low", "--risk-why", "a test question", "--unit", "u9-not-yet");
  expect(r.code).toBe(0);
  expect(r.out).toContain("DECIDED: q1 (afk, low)");
  expect(f.board()).toMatchObject({ status: "running", waiting_on_you: [] });
  expect(f.rows("q1")).toEqual([{ status: "answered", answer: "fast", answered_via: "afk" }]);
  const spell = (f.store.db.query("SELECT id FROM afk_spells").get() as Row).id;
  expect(f.decisions()).toEqual([{ question: "q1", asker: "thinker", risk: "low", why: "a test question", unit: "u9-not-yet", plan: null, spell,
    verdict: null, verdict_text: null, settled_at: null }]);
  expect(f.pings()).toEqual([]);
  // The squad-state reader shows it answered too.
  const q = JSON.parse(f.run([join(ROOT, "bin", "role", "squad-state.sh"), f.state, "question", "q1"]).out);
  expect(q).toMatchObject({ status: "answered", answer: "fast", afk_risk: "low", risk_why: "a test question" });
});

test("an open card asked again as medium closes; the squad stops waiting", () => {
  const f = setup();
  expect(f.ask("q1", "thinker").code).toBe(0);
  expect(f.board()).toMatchObject({ status: "waiting-on-you", waiting_on_you: [{ id: "q1" }] });
  f.afkOn();
  const r = f.ask("q1", "thinker", "--afk-risk", "medium", "--risk-why", "redone in one unit", "--unit", "u1");
  expect(r.code).toBe(0);
  expect(f.board()).toMatchObject({ status: "running", waiting_on_you: [] });
  expect(f.rows("q1").map((x) => [x.status, x.answered_via])).toEqual([["answered", "afk"], ["answered", "afk"]]);   // the open asking closes with it
  expect(f.pings().at(-1)).toBe("ping wt_me ");   // its NEEDS YOU note is cleared
});

test("a Lead's low, any rating from a Builder, and a plan approval as low are refused", () => {
  const f = setup(); f.afkOn();
  expect(f.ask("q1", "lead", "--afk-risk", "low", "--risk-why", "x")).toMatchObject({ code: 1 });
  expect(f.ask("q1", "lead", "--afk-risk", "medium", "--risk-why", "x").err).toContain("a Thinker's to decide");
  expect(f.ask("q1", "builder-u1", "--afk-risk", "low", "--risk-why", "x").code).toBe(1);
  expect(f.plan("plan-x", "approved", "--afk-risk", "low", "--risk-why", "x").err).toContain("a plan approval is never low");
  expect(f.plan("plan-x", "changes", "--afk-risk", "medium", "--risk-why", "x").err).toContain("--recommend approved");
  expect(f.board().waiting_on_you).toEqual([]);
  expect(f.decisions()).toEqual([]);
});

test("the store checks who decides: a Lead naming the Thinker as asker, another squad's Thinker, or no identity is refused", () => {
  const f = setup(); f.afkOn();
  const low = ["--afk-risk", "low", "--risk-why", "x"];
  for (const member of ["p/t/lead", "p/other/thinker", "q/t/thinker"]) {
    const r = f.runAs(member, "q1", "thinker", ...low);
    expect(r.code).toBe(1);
    expect(r.err).toContain("only the t Thinker decides its own question while AFK");
  }
  expect(f.runAs("", "q1", "thinker", ...low).code).toBe(1);
  // squad-state.sh straight: the same rules, and a plan approval only as medium approved.
  const sq = (member: string, id: string, sug: string, risk: string, docPath = "") => f.run([join(ROOT, "bin", "role", "squad-state.sh"), f.state,
    "decide-question", id, "thinker", "true", "Q?", "", sug, "why", "", "", "[]", "{}", "", docPath, JSON.stringify({ risk, why: "x" })], T, { DS_MEMBER: member });
  expect(sq("p/t/lead", "q1", "fast", "low").code).toBe(1);
  expect(sq("p/t/thinker", "plan-x", "approved", "low", join(f.root, "p", "squads", "t-x-plan.md")).err).toContain("only as medium with the suggestion approved");
  expect(sq("p/t/thinker", "plan-x", "changes", "medium", join(f.root, "p", "squads", "t-x-plan.md")).code).toBe(1);
  expect(f.decisions()).toEqual([]);
  expect(sq("p/t/thinker", "q1", "fast", "low").code).toBe(0);
  expect(f.ds(["afk", "p", "off"]).code).toBe(0);
  expect(sq("p/t/thinker", "q2", "fast", "low").err).toContain("AFK is off");
  expect(f.decisions().map((d) => d.question)).toEqual(["q1"]);
});

test("a scoped Thinker asking as thinker decides, as it closes its own plan approval", () => {
  const f = setup(); f.afkOn();
  expect(f.runAs("p/t/thinker-auth", "q1", "thinker", "--afk-risk", "low", "--risk-why", "x").code).toBe(0);
  expect(f.decisions().map((d) => d.question)).toEqual(["q1"]);
});

test("a plan approval as medium is decided and linked to its plan", () => {
  const f = setup(); f.afkOn();
  const r = f.plan("plan-x", "approved", "--afk-risk", "medium", "--risk-why", "reviewed once more");
  expect(r.code).toBe(0);
  expect(r.out).toContain("approve-handoff.sh");
  expect(f.rows("plan-x")).toEqual([{ status: "answered", answer: "approved", answered_via: "afk" }]);
  expect(f.decisions()[0]).toMatchObject({ question: "plan-x", risk: "medium", plan: "p/squads/t-x-plan.md" });
});

test("high puts the card on the board with its risk why; a Lead may say high", () => {
  const f = setup(); f.afkOn();
  const r = f.ask("q1", "lead", "--afk-risk", "high", "--risk-why", "it touches another team's ticket");
  expect(r.code).toBe(0);
  expect(r.out).toContain("ON BOARD: q1");
  expect(f.board()).toMatchObject({ status: "waiting-on-you", waiting_on_you: [{ id: "q1", afk_risk: "high", risk_why: "it touches another team's ticket" }] });
  expect(f.decisions()).toEqual([]);
  expect(f.pings()).toEqual(["ping wt_me NEEDS YOU: Pick for q1"]);
});

test("a --pr question and a picker pass unchanged with AFK on; --afk-risk on either is refused", () => {
  const f = setup(); f.afkOn();
  const pr = f.ask("q1", "thinker", "--pr", "12");
  expect(pr.err).not.toContain("the operator is away");
  expect(f.ask("q2", "thinker", "--pr", "12", "--afk-risk", "low", "--risk-why", "x").code).toBe(2);
  const pick = f.ask("picker-a", "thinker", "--picker", "tu_1", "/tmp/x.jsonl", "true");
  expect(pick.code).toBe(0);
  expect(f.board().waiting_on_you.map((e: any) => e.id)).toContain("picker-a");
});

test("AFK off: a plain ask behaves as before and --afk-risk is refused", () => {
  const f = setup();
  const r = f.ask("q1", "lead", "--afk-risk", "high", "--risk-why", "x");
  expect(r.code).toBe(2);
  expect(r.err).toContain("AFK is off");
  expect(f.board().waiting_on_you).toEqual([]);
  expect(f.ask("q1", "lead").code).toBe(0);
  expect(f.board()).toMatchObject({ status: "waiting-on-you", waiting_on_you: [{ id: "q1" }] });
});

test("an lfg squad's plain ask is not refused while AFK is on", () => {
  const f = setup({ autonomy: "lfg" }); f.afkOn();
  expect(f.ask("q1", "thinker").code).toBe(0);
});

test("bad pairs: --afk-risk without --risk-why, the reverse, and a wrong word exit 2", () => {
  const f = setup(); f.afkOn();
  expect(f.ask("q1", "thinker", "--afk-risk", "low").code).toBe(2);
  expect(f.ask("q1", "thinker", "--risk-why", "x").code).toBe(2);
  expect(f.ask("q1", "thinker", "--afk-risk", "tiny", "--risk-why", "x").code).toBe(2);
});

test("keep, change and settled: the operator's verdict, the Thinker's message, and who may say what", async () => {
  const f = setup(); f.afkOn();
  expect(f.ask("q1", "thinker", "--afk-risk", "low", "--risk-why", "a fix").code).toBe(0);
  expect(f.ask("q2", "thinker", "--afk-risk", "medium", "--risk-why", "an approach", "--unit", "u1").code).toBe(0);
  // A squad role keeps nothing; settled before a change is refused.
  expect(f.ds(["afk", "keep", "p", "t", "q1"], T, { DS_MEMBER: "p/t/lead" }).code).toBe(2);
  expect(f.ds(["afk", "settled", "p", "t", "q2"]).err).toContain("has no change to settle");
  expect(f.ds(["afk", "keep", "p", "t", "q1"])).toMatchObject({ code: 0, out: "AFK decision q1: kept (low)" });
  expect(f.ds(["afk", "change", "p", "t", "q2", "take the careful way"]).code).toBe(0);
  expect(f.ds(["afk", "keep", "p", "t", "q2"]).err).toContain("already changed");
  expect(f.decisions().map((d) => [d.question, d.verdict, d.verdict_text])).toEqual([["q1", "keep", null], ["q2", "change", "take the careful way"]]);
  // The change reaches the Thinker as the operator's message.
  const m = f.store.db.query("SELECT to_role, from_role, subject, body FROM messages WHERE project = 'p' AND squad = 't'").get() as Row;
  expect(m).toMatchObject({ to_role: "thinker", from_role: "operator", subject: "Change your AFK decision q2" });
  expect(String(m.body)).toContain('on q2 ("Pick for q2"), where you took "fast":\n\ntake the careful way');
  expect(String(m.body)).toContain("ds afk settled p t q2");
  // The row is not reopened: a change goes out as a message.
  expect(f.rows("q2").map((r) => r.status)).toEqual(["answered"]);
  // Only the deciding Thinker (or the operator) settles it.
  expect(f.ds(["afk", "settled", "p", "t", "q2"], T, { DS_MEMBER: "p/t/lead" }).code).toBe(2);
  expect(f.ds(["afk", "settled", "p", "t", "q2"], T + 60, { DS_MEMBER: "p/t/thinker" })).toMatchObject({ code: 0, out: "AFK decision q2: settled" });
  expect(f.decisions()[1].settled_at).toBe(T + 60);
  // The board's request does the same as ds afk keep.
  expect(f.ask("q3", "thinker", "--afk-risk", "low", "--risk-why", "a test").code).toBe(0);
  const row = (f.store.db.query("SELECT MAX(id) AS id FROM afk_decisions WHERE question = 'q3'").get() as Row).id as number;
  const file = (seen: number, verdict: string) => Number(f.store.db.run("INSERT INTO requests (project, kind, payload, created_at) VALUES ('p', 'afk-review', ?, ?)",
    [JSON.stringify({ squad: "t", id: "q3", row: seen, verdict, text: "no", by: "board" }), T]).lastInsertRowid);
  // A verdict on a row the operator saw before the question was decided again is refused, Keep and Change alike.
  const stale = [file(row - 1, "keep"), file(row - 1, "change")];
  const req = file(row, "keep");
  const all = await load<Fulfiller & Reconciler>(DIRS.fulfil);
  const fulfillers = all.filter((x) => x.kinds);
  const act = new LoopActuator({ orca: undefined as never, fulfillers });
  const l = new Loop(f.store, { observers: [], reconcilers: fulfillers }, act, { projects: () => ["p"] });
  l.boot(T); await l.tick(T + 120); await act.drain();
  expect(f.store.get("requests", { id: req })?.done_at).not.toBeNull();
  for (const id of stale) expect(String(f.store.get("requests", { id })?.result)).toContain("decided again, look again");
  expect(f.decisions()[2]).toMatchObject({ question: "q3", verdict: "keep" });
});

test("ds review-input counts AFK decisions per risk apart from the operator's own answers", () => {
  const f = setup(); f.afkOn();
  expect(f.ask("q1", "thinker", "--afk-risk", "low", "--risk-why", "a fix").code).toBe(0);
  expect(f.ask("q2", "thinker", "--afk-risk", "medium", "--risk-why", "an approach", "--unit", "u1").code).toBe(0);
  expect(f.ds(["afk", "change", "p", "t", "q2", "other way"]).code).toBe(0);
  const r = f.ds(["review-input", "p", "--json"], T + 60);
  expect(r.code).toBe(0);
  const q = JSON.parse(r.out).questions.items.find((x: any) => x.project === "p");
  expect(q).toMatchObject({ asked: 0, blocking_answered: 0, afk: { low: { decided: 1, kept: 0, changed: 0 }, medium: { decided: 1, kept: 0, changed: 1 } } });
});

test("the store itself refuses an unrated Lead or Thinker question while AFK is on, as ask-operator does", () => {
  const f = setup(); f.afkOn();
  const enqueue = (member: string, asker: string) => f.run([join(ROOT, "bin", "role", "squad-state.sh"), f.state,
    "enqueue-question", "q1", asker, "true", "Which way?"], T, { DS_MEMBER: member });
  for (const asker of ["lead", "thinker"]) {
    const r = enqueue(`p/t/${asker}`, asker);
    expect(r.code).toBe(1);
    expect(r.err).toContain("the operator is away");
  }
  expect(f.rows("q1")).toEqual([]);
  expect(f.ds(["afk", "p", "off"]).code).toBe(0);
  expect(enqueue("p/t/lead", "lead").code).toBe(0);
});

test("a plan for what the operator asked for while away keeps their request on the decision row", () => {
  const f = setup(); f.afkOn();
  const r = f.plan("plan-x", "approved", "--afk-risk", "medium", "--risk-why", "reviewed", "--asked", "add a dark mode");
  expect(r.code).toBe(0);
  expect(f.store.db.query("SELECT asked, verdict FROM afk_decisions").all() as Row[]).toEqual([{ asked: "add a dark mode", verdict: null }]);
  expect(f.run([join(ROOT, "bin", "role", "ask-operator.sh"), f.state, "q2", "thinker", "true", "--title", "T", "--question", "Q?",
    "--option", "a", "x", "--option", "b", "y", "--recommend", "1", "--why", "w", "--afk-risk", "low", "--risk-why", "x", "--asked", "z"], T, { DS_MEMBER: "p/t/thinker" }).code).toBe(2);
});
