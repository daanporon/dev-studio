// chat-reopen.test.ts — a done squad the operator chats runs again, and the loop sets it done once it is
// quiet (bin/loop/squad/chat-reopen.ts). The chat goes through the real chat fulfiller against the fake
// Orca, the way back through the real lifecycle reconciler.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller, type Picker } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { DIRS, load, type Action, type Actuator, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { sendMessage } from "../../bin/loop/messages/messages.ts";
import { exportJson } from "../../bin/loop/db/export-json.ts";
import { reopenOnChat } from "../../bin/loop/squad/chat-reopen.ts";
import lifecycle from "../../bin/loop/reconcilers/lifecycle.ts";
import { buildBoard } from "../../bin/board/board-data.ts";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "loop", "state");
const T = 1_800_000_000, HOUR = 3600;
const LEAD = "wt-lead::/ws/ds-lead-lc", THINKER = "wt-th::/ws/ds-thinker-lc", B = "wt-b1::/ws/ds-builder-u1-lc";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

// A root with the fixture's projects and one done squad, lc.
function squad(o: { type?: string; units?: Row[]; members?: Row[] } = {}): Store {
  const root = mkdtempSync(join(tmpdir(), "zzreopen-")); temps.push(root);
  cpSync(FIXTURE, root, { recursive: true });
  rmSync(join(root, "fx", "squads", "demo.json"));
  rmSync(join(root, "fx", "sweep", "pr-health.json"));
  writeFileSync(join(root, "fx", "squads", "lc.json"), JSON.stringify({
    type: o.type ?? "feature", status: "done", run_id: "run_lc", repo: "path:/x/repo", lead_wt: LEAD,
    members: o.members ?? [{ role: "lead", suffix: "", wt: LEAD }, { role: "thinker", suffix: "", wt: THINKER }],
    units: o.units ?? [{ slug: "u1", status: "done", deps: [], hold: false }], leftovers: [],
  }, null, 2) + "\n");
  const s = open(root); stores.push(s);
  importJson(s);
  idle(s, LEAD, T - 60);
  idle(s, THINKER, T - 60);
  return s;
}
const idle = (s: Store, wt: string, since: number) =>
  s.upsert("observed_workers", { project: "fx", wt }, { state: "idle", since, last_output_at: since, tail: "│ ❯ │\n", tail_at: T + 10 * HOUR, unread: 0, gone_at: null, observed_at: since });
const sq = (s: Store) => s.get("squads", { project: "fx", topic: "lc" }) as Row;
const status = (s: Store) => [sq(s).status, JSON.parse(String(sq(s).doc)).status];
const shown = (s: Store) => { const q = (buildBoard("fx", "lc", s.root, false) as any).squads[0]; return [q.display_status, q.status]; };
const journal = (s: Store) => { try { return readFileSync(join(s.root, "fx", "journals", "lc-lead.md"), "utf8"); } catch { return ""; } };

const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);
const picked: Picker = async () => ({ agent: "claude", model: "opus", effort: null, account: "acct-b" });
// The operator's chat, taken up by the loop at `at`.
async function chat(s: Store, member = THINKER, at = T): Promise<{ orca: FakeOrca; id: number }> {
  const orca = new FakeOrca();
  const act = new LoopActuator({ orca, pick: picked, fulfillers: fulfillers.filter((f) => f.kinds) });
  const id = Number(s.request("chat", { text: "one more thing", via: "board" }, { project: "fx", squad: "lc", member }).row.id);
  s.db.run("UPDATE requests SET created_at = ? WHERE id = ?", [at, id]);
  const loop = new Loop(s, { observers: [], reconcilers: fulfillers }, act, { projects: () => ["fx"] });
  loop.boot(at);
  await loop.tick(at);
  await act.drain();
  return { orca, id };
}
async function step(s: Store, at: number): Promise<Action[]> {
  const act: Actuator = { act() { /* only the status matters */ } };
  const l = new Loop(s, { observers: [], reconcilers: [lifecycle] }, act, { projects: () => ["fx"] });
  l.boot(at);
  return (await l.tick(at)).acted;
}
const wrapUps = (a: Action[]) => a.filter((x) => /all-done|retest-due|parked/.test(String(x.episode)));

describe("an operator chat reopens a done squad", () => {
  test.each([["Thinker", THINKER], ["Lead", LEAD]])("a chat to its %s sets it running, row and doc, with a journal line", async (_, wt) => {
    const s = squad(), { orca } = await chat(s, wt);
    expect(orca.of("poke").length).toBe(1);
    expect(status(s)).toEqual(["running", "running"]);
    expect(journal(s)).toContain("squad set back to running");
    expect(shown(s)).toEqual(["thinking", "running"]);
  });

  test("a member sitting in the limit menu is never ready, yet the squad runs again", async () => {
    const s = squad();
    s.upsert("observed_workers", { project: "fx", wt: THINKER }, { tail: "What do you want to do?\n❯ 1. Stop and wait for limit to reset\n  2. Wait here\n  3. Switch to usage credits\n\nEnter to confirm · Esc to cancel\n" });
    const { orca } = await chat(s);
    expect(orca.of("poke").length).toBe(0);
    expect(status(s)).toEqual(["running", "running"]);
  });

  test("a squad being closed stays done", async () => {
    const s = squad();
    s.db.run("UPDATE squads SET want = 'gone' WHERE project = 'fx' AND topic = 'lc'");
    await chat(s);
    expect(status(s)).toEqual(["done", "done"]);
  });

  test("a chat to a Builder or a loop poke leaves it done", async () => {
    const members = [{ role: "lead", suffix: "", wt: LEAD }, { role: "builder", suffix: "u1", wt: B }];
    const s = squad({ members });
    idle(s, B, T - 60);
    await chat(s, B);
    expect(status(s)).toEqual(["done", "done"]);
    s.request("poke", { text: "dev-studio loop: look", reason: "x" }, { project: "fx", squad: "lc", member: LEAD });
    const act = new LoopActuator({ orca: new FakeOrca(), pick: picked, fulfillers: fulfillers.filter((f) => f.kinds) });
    const loop = new Loop(s, { observers: [], reconcilers: fulfillers }, act, { projects: () => ["fx"] });
    loop.boot(T);
    await loop.tick(T);
    await act.drain();
    expect(status(s)).toEqual(["done", "done"]);
  });
});

test("watch.sh asks the Lead of a reopened squad for no wrap-up", async () => {
  // On a loop root the Lead's tick reads loop.db rows, so it needs no backend.
  const s = squad();
  reopenOnChat(s, "fx", "lc", "lead", T);
  exportJson(s);
  writeFileSync(join(s.root, ".loop-migrated"), "");
  const watch = () => Bun.spawnSync(["bash", join(import.meta.dir, "..", "..", "bin", "lib", "watch.sh"), "fx", "lc", "1", "--poll"],
    { env: { ...process.env, DS_STATE_ROOT: s.root, DS_MEMBER: "" } });
  const text = () => watch().stdout.toString();
  expect(readFileSync(join(s.root, "fx", "squads", "lc.json"), "utf8")).toContain('"status": "running"');
  const out = text();
  expect(out).toContain("OPEN QUESTIONS:");
  expect(out).not.toContain("★ finished");
  s.db.run("DELETE FROM episodes WHERE kind = 'squad:chat-reopen'");
  expect(text()).toContain("★ finished");
});

describe("the loop sets it done again once quiet", () => {
  const reopened = async (o: Parameters<typeof squad>[0] = {}) => { const s = squad(o); await chat(s); return s; };

  test("after reopen_idle_min with both idle: done, and no wrap-up poke before", async () => {
    const s = await reopened();
    expect(wrapUps(await step(s, T + HOUR - 1))).toEqual([]);
    expect(status(s)).toEqual(["running", "running"]);
    await step(s, T + HOUR);
    expect(status(s)).toEqual(["done", "done"]);
    expect(journal(s)).toContain("squad set to done");
  });

  test("the setting sets the wait", async () => {
    const s = await reopened();
    s.upsert("config", { project: "fx", file: "limits.conf", key: "reopen_idle_min" }, { value: "10", observed_at: T });
    await step(s, T + 600);
    expect(status(s)).toEqual(["done", "done"]);
  });

  test("an open question keeps it running", async () => {
    const s = await reopened();
    s.upsert("questions", { project: "fx", squad: "lc", id: "q1" }, { asker: "lead", status: "open", blocking: 0, title: "t", doc: "{}" });
    await step(s, T + 2 * HOUR);
    expect(status(s)).toEqual(["running", "running"]);
  });

  test("an unread message to the Thinker keeps it running", async () => {
    const s = await reopened();
    sendMessage(s, { to: { project: "fx", squad: "lc", role: "thinker", suffix: "" }, from: { project: "fx", squad: "lc", role: "lead", suffix: "", member: LEAD }, subject: "s", body: "b" });
    await step(s, T + 2 * HOUR);
    expect(status(s)).toEqual(["running", "running"]);
  });

  test.each([["Lead", LEAD], ["Thinker", THINKER]])("a %s that worked within the window keeps it running", async (_, wt) => {
    const s = await reopened();
    idle(s, wt, T + 2 * HOUR - 60);
    await step(s, T + 2 * HOUR);
    expect(status(s)).toEqual(["running", "running"]);
    s.upsert("observed_workers", { project: "fx", wt }, { state: "working", since: T });
    await step(s, T + 3 * HOUR);
    expect(status(s)).toEqual(["running", "running"]);
  });

  test("a unit added in between: it stays running and gets the usual all-done poke once that lands", async () => {
    const s = await reopened();
    s.upsert("units", { project: "fx", squad: "lc", slug: "u2" }, { status: "done", ord: 2, observed_at: T, updated_at: T });
    const acted = await step(s, T + 2 * HOUR);
    expect(status(s)).toEqual(["running", "running"]);
    expect(wrapUps(acted).length).toBe(1);
    expect(shown(s)[0]).not.toBe("thinking");
  });

  test("closing it ends the mark, so a later squad under the topic never inherits it", async () => {
    const s = await reopened();
    s.db.run("UPDATE squads SET want = 'gone' WHERE project = 'fx' AND topic = 'lc'");
    await step(s, T + 60);
    expect(s.get("episodes", { project: "fx", subject: "lc", kind: "squad:chat-reopen" })).toBeNull();
  });

  test("a squad its Lead is still wrapping up is never set done by the loop", async () => {
    const s = squad();
    s.db.run("UPDATE squads SET status = 'running', doc = json_set(doc, '$.status', 'running') WHERE project = 'fx' AND topic = 'lc'");
    await chat(s);
    await step(s, T + 5 * HOUR);
    expect(status(s)).toEqual(["running", "running"]);
  });

  test.each([["a testing squad", { type: "testing" }], ["a squad without units", { units: [] }]])("%s goes done again too", async (_, o) => {
    const s = await reopened(o);
    await step(s, T + HOUR);
    expect(status(s)).toEqual(["done", "done"]);
  });

  test("a held follow-up does not count as open: thinking, then done again", async () => {
    const s = await reopened({ units: [{ slug: "u1", status: "done", deps: [], hold: false }, { slug: "u2", status: "planned", deps: [], hold: true }] });
    expect(shown(s)[0]).toBe("thinking");
    expect(wrapUps(await step(s, T + HOUR))).toEqual([]);
    expect(status(s)).toEqual(["done", "done"]);
  });

  test("a testing squad with a Tester up stays running", async () => {
    const s = await reopened({ type: "testing", members: [{ role: "lead", suffix: "", wt: LEAD }, { role: "thinker", suffix: "", wt: THINKER }, { role: "tester", suffix: "e2e", wt: B }] });
    await step(s, T + 2 * HOUR);
    expect(status(s)).toEqual(["running", "running"]);
  });

  // A worktree with no agent: Orca reads it idle with no idle time, and the walk says since when it is empty.
  const emptied = (s: Store, wt: string, walk: string, noneAt: number) =>
    s.upsert("observed_workers", { project: "fx", wt }, { state: "idle", since: null, walk, walk_none_at: noneAt, observed_at: noneAt });

  test("a Thinker with no agent for reopen_idle_min does not keep it open", async () => {
    const s = await reopened();
    emptied(s, THINKER, "none", T);
    await step(s, T + HOUR);
    expect(status(s)).toEqual(["done", "done"]);
  });

  test.each([
    ["for less than reopen_idle_min", "none", T + 1, ""],
    ["with a walk that could not tell", "unknown", T, ""],
    ["since before its last start", "none", T, `UPDATE members SET placed_at = ${T + 1} WHERE role = 'thinker'`],
    ["on another host", "none", T, "UPDATE members SET host = 'side' WHERE role = 'thinker'"],
  ])("a Thinker with no agent %s keeps it open", async (_, walk, noneAt, sql) => {
    const s = await reopened();
    emptied(s, THINKER, walk, noneAt);
    if (sql) s.db.run(sql);
    await step(s, T + HOUR);
    expect(status(s)).toEqual(["running", "running"]);
  });

  test("a Lead with no agent and an operator chat not yet delivered keeps it open", async () => {
    const s = await reopened();
    emptied(s, LEAD, "none", T);
    const id = Number(s.request("chat", { text: "and this", via: "board" }, { project: "fx", squad: "lc", member: LEAD }).row.id);
    await step(s, T + HOUR);
    expect(status(s)).toEqual(["running", "running"]);
    s.db.run("UPDATE requests SET done_at = ? WHERE id = ?", [T + HOUR, id]);
    await step(s, T + HOUR + 1);
    expect(status(s)).toEqual(["done", "done"]);
  });
});
