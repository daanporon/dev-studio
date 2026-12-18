// agent-question-inbox U1: the operator's questions are message rows and their answers reply rows (asked.ts).
// Against the fixture state (as messages.test.ts): ask, the member's inbox and wake line, the answer through
// `ds msg reply`, the board API (askedJson, GET/POST in operator-writes), seen, ended, and what the question and its
// answer must not do (no wake of the operator, no count on a chip or badge, no msg-reply alert).
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller, type Picker } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca, FakeOrca as FakeObserved } from "../../bin/loop/fakes/orca.ts";
import pokeFulfiller from "../../bin/loop/fulfil/poke.ts";
import { orcaObserver } from "../../bin/loop/observers/orca.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import messages, { pokeText } from "../../bin/loop/reconcilers/messages.ts";
import { run as msgCli } from "../../bin/commands/msg.ts";
import { run as askCli } from "../../bin/commands/ask.ts";
import { run as askedCli } from "../../bin/commands/asked.ts";
import { OperatorRefusal, askCore, clearCore, seenCore } from "../../bin/board/operator-writes.ts";
import { askedJson, messagesJson } from "../../bin/board/board-data.ts";
import { QUOTE_MAX, askedList, askedText, clearAnswered, clearAsked, newAnswerCount, restoreAsked } from "../../bin/loop/messages/asked.ts";
import { ANSWERED_BY, inbox, line, reply, sendMessage, waitingFor, type Message } from "../../bin/loop/messages/messages.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const T = 1_800_000_000;
const WS = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo";
const THINKER = `${WS}/ds-dev-studio-thinker-demo`;
const thinker = { project: "fx", squad: "demo", role: "thinker", suffix: "", member: THINKER };

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function imported(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzasked-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  const s = open(d);
  stores.push(s);
  importJson(s);
  return s;
}
const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);
const picked: Picker = async () => ({ agent: "claude", model: "opus", effort: null, account: "acct-b" });
function rig(s: Store, orca = new FakeOrca()) {
  const act = new LoopActuator({ orca, pick: picked, fulfillers: fulfillers.filter((f) => f.kinds) });
  const loop = new Loop(s, { observers: [], reconcilers: [...fulfillers, messages] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  return { orca, tick: async (at: number) => { const r = await loop.tick(at); await act.drain(); return r; } };
}
const asleep = (s: Store, wt: string, at = T) => s.upsert("observed_workers", { project: "fx", wt }, { state: "idle", since: at - 600, observed_at: at });
const row = (s: Store, id: number) => s.get("messages", { id }) as Row;
const ask = (s: Store, text = "why X?", role = "thinker") => Number(askCore(s, { project: "fx", squad: "demo", role, text }, "board").id);
const refusal = (fn: () => unknown): { status: number; message: string } => {
  try { fn(); } catch (e) { if (e instanceof OperatorRefusal) return { status: e.status, message: e.message }; throw e; }
  throw new Error("not refused");
};

describe("ask and answer (U1)", () => {
  test("a question is one row; the member's inbox and waiting list show it; its answer is accepted", () => {
    const s = imported();
    const id = ask(s, "why X?\nand Y?");
    expect(row(s, id)).toMatchObject({ kind: "question", from_role: "operator", from_member: null, from_squad: null, from_project: "fx", needs_reply: 1,
      project: "fx", squad: "demo", to_role: "thinker", subject: "why X?", body: "why X?\nand Y?" });
    expect((s.db.query("SELECT payload FROM events WHERE kind = 'message_sent' ORDER BY id DESC LIMIT 1").get() as Row).payload).toContain('"via":"board"');
    expect(inbox(s, thinker).map((m) => m.id)).toEqual([id]);
    expect(waitingFor(s, thinker).map((m) => m.id)).toEqual([id]);
    const r = reply(s, thinker, id, "because **Z**");
    expect("error" in r).toBe(false);
    expect(row(s, (r as { message: Message }).message.id)).toMatchObject({ kind: "reply", reply_to: id, to_role: "operator", squad: "demo", project: "fx", read_at: null, from_role: "thinker" });
    expect(waitingFor(s, thinker)).toEqual([]);
    const q = (askedJson({}, s.root) as { asked: any[]; new_answers: number });
    expect(q.new_answers).toBe(1);
    expect(q.asked).toHaveLength(1);
    expect(q.asked[0]).toMatchObject({ id, state: "new", seen: false, text: "why X?\nand Y?", to: "thinker", answers: [{ body: "because **Z**", seen: false }] });
  });

  test("seen marks the answers; the chip drops; a later reply makes the question new again", () => {
    const s = imported();
    const id = ask(s);
    reply(s, thinker, id, "first");
    expect(newAnswerCount(s)).toBe(1);
    expect(seenCore(s, { ids: [id] }, "board")).toEqual({ seen: [id], new_answers: 0 });
    expect(seenCore(s, { ids: [id] }, "board")).toEqual({ seen: [], new_answers: 0 });
    expect(askedList(s)).toMatchObject({ asked: [{ id, state: "answered", seen: true }] });
    reply(s, thinker, id, "second");
    const l = askedList(s) as { asked: any[] };
    expect(l.asked[0].answers.map((a: any) => [a.body, a.seen])).toEqual([["first", true], ["second", false]]);
    expect(l.asked[0].state).toBe("new");
    expect(newAnswerCount(s)).toBe(1);
    expect(seenCore(s, { project: "other", ids: [id] }, "board").seen).toEqual([]);
  });

  test("a question to a member that then ends reads ended; waiting leaves it out", () => {
    const s = imported();
    const id = ask(s);
    expect((askedList(s, { state: "waiting" }) as any).asked.map((q: any) => q.id)).toEqual([id]);
    s.db.run("UPDATE members SET status = 'gone' WHERE wt = ?", [THINKER]);
    expect((askedList(s, { state: "waiting" }) as any).asked).toEqual([]);
    expect(askedList(s)).toMatchObject({ asked: [{ id, state: "ended" }] });
    // An ended member cannot be asked at all.
    expect(refusal(() => ask(s))).toMatchObject({ status: 404 });
  });

  test("two questions to one Thinker, answered one at a time, stay one answered and one waiting", () => {
    const s = imported();
    const a = ask(s, "first?"), b = ask(s, "second?");
    reply(s, thinker, a, "one");
    const st = Object.fromEntries((askedList(s) as any).asked.map((q: any) => [q.id, q.state]));
    expect(st).toEqual({ [a]: "new", [b]: "waiting" });
    expect(waitingFor(s, thinker).map((m) => m.id)).toEqual([b]);
  });

  test("no chip, badge or alert counts the answer row; the Messages view says to the operator", async () => {
    const s = imported();
    asleep(s, THINKER);
    const id = ask(s);
    reply(s, thinker, id, "done");
    const m = messagesJson({ project: "fx", topic: "demo" }, s.root) as any;
    const ans = m.messages.find((x: any) => x.kind === "reply");
    expect(ans).toMatchObject({ to: "the operator", state: null });
    expect(m.ended).toBe(0);
    // A second, unanswered question never raises a msg-reply alert, however long it waits.
    const w = ask(s, "still open?");
    const { orca, tick } = rig(s);
    await tick(T);
    await tick(T + 7200);
    const f = join(s.root, "fx", "alerts.json");
    const alerts = existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts as Row[]).filter((a) => String(a.id).startsWith("loop-msg-reply")) : [];
    expect(alerts).toEqual([]);
    // The operator is never woken: only the Thinker got a poke, naming how to answer.
    const pokes = orca.of("poke");
    expect(pokes.map((p) => p.args[0])).not.toContain("operator");
    expect(pokeText([row(s, w) as Message])).toContain(`answer with ~/.dev-studio/bin/ds msg reply <id>`);
    expect(pokeText([row(s, w) as Message])).toContain("the operator reads only that, not your terminal");
    expect(pokeText([row(s, id) as Message])).toContain("the operator reads only that");
    expect(row(s, (s.db.query("SELECT id FROM messages WHERE kind = 'reply'").get() as Row).id as number).delivered_at).toBeNull();
  });

  test("a question asked while the squad is paused is stored and listed at once", () => {
    const s = imported();
    s.db.run("INSERT INTO pause_intents (scope, project, squad, role, suffix, source, generation, requested_at) VALUES ('squad', 'fx', 'demo', '', '', 'manual', 'g1', 1)");
    const id = ask(s);
    expect((askedList(s) as any).asked.map((q: any) => q.id)).toEqual([id]);
  });

  test("order is latest activity first and the cursor never skips or repeats a question that got a newer answer", () => {
    const s = imported();
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) ids.push(Number(sendMessage(s, { to: { project: "fx", squad: "demo", role: "thinker", suffix: "" }, from: { project: "fx", squad: null, role: "operator", suffix: "", member: null }, subject: `q${i}`, body: `q${i}`, kind: "question", needsReply: true, key: `k${i}` }, T + i * 10).message.id));
    expect((askedList(s) as any).asked.map((q: any) => q.id)).toEqual([...ids].reverse());
    const p1 = askedList(s, { limit: 2 }) as { asked: any[]; older: string };
    expect(p1.asked.map((q) => q.id)).toEqual([ids[4], ids[3]]);
    // The oldest question is answered after page one was read: it moves to the top, page two neither skips nor repeats.
    reply(s, thinker, ids[0], "late", T + 100);
    const p2 = askedList(s, { limit: 2, before: p1.older }) as { asked: any[]; older: string };
    expect(p2.asked.map((q) => q.id)).toEqual([ids[2], ids[1]]);
    // It is above the cursor now, so page two is the end and the question is never repeated below.
    expect(p2.older).toBeNull();
    expect((askedList(s) as any).asked[0].id).toBe(ids[0]);
    // Equal activity: the higher id first.
    const a = sendMessage(s, { to: { project: "fx", squad: "demo", role: "thinker", suffix: "" }, from: { project: "fx", squad: null, role: "operator", suffix: "", member: null }, subject: "tie", body: "tie", kind: "question", key: "tie" }, T + 100).message.id;
    expect((askedList(s) as any).asked.slice(0, 2).map((q: any) => q.id)).toEqual([a, ids[0]].sort((x, y) => y - x));
    expect(askedList(s, { before: "nope" })).toEqual({ error: expect.stringContaining("before") });
    expect(askedList(s, { state: "bogus" as any })).toEqual({ error: expect.stringContaining("state") });
  });

  test("filters: squad, project, state", () => {
    const s = imported();
    const id = ask(s);
    reply(s, thinker, id, "x");
    ask(s, "open");
    expect((askedList(s, { state: "new" }) as any).asked.map((q: any) => q.id)).toEqual([id]);
    expect((askedList(s, { state: "answered" }) as any).asked).toEqual([]);
    expect((askedList(s, { project: "nope" }) as any).asked).toEqual([]);
    expect((askedList(s, { squad: "nope" }) as any).asked).toEqual([]);
    expect((askedList(s, { project: "fx", squad: "demo" }) as any).asked).toHaveLength(2);
  });

  test("refusals: 4001 characters, empty, control character, unknown member, unknown squad, studio", () => {
    const s = imported();
    expect(refusal(() => ask(s, "x".repeat(4001)))).toEqual({ status: 400, message: "a question is at most 4000 characters; this one has 4001" });
    expect(ask(s, "x".repeat(4000))).toBeGreaterThan(0);
    expect(refusal(() => ask(s, "   "))).toMatchObject({ status: 400 });
    expect(refusal(() => ask(s, "bad\x07"))).toMatchObject({ status: 400 });
    expect(refusal(() => ask(s, "q", "reviewer"))).toMatchObject({ status: 404, message: "no running member 'reviewer' in squad 'demo'" });
    expect(refusal(() => ask(s, "q", "studio"))).toMatchObject({ status: 400 });
    expect(refusal(() => askCore(s, { project: "fx", squad: "nope", text: "q" }, "board"))).toMatchObject({ status: 404 });
    expect(() => askCore(s, { project: "fx", squad: "demo", text: "q" }, "carrier-pigeon")).toThrow();
  });

  test("an mcp via is recorded on the event", () => {
    const s = imported();
    askCore(s, { project: "fx", squad: "demo", text: "from mcp" }, "mcp:phone");
    expect((s.db.query("SELECT payload FROM events WHERE kind = 'message_sent' ORDER BY id DESC LIMIT 1").get() as Row).payload).toContain('"via":"mcp:phone"');
  });
});

describe("follow-ups (U5)", () => {
  const follow = (s: Store, answer: number, text = "yes, do that", b: Record<string, unknown> = {}) =>
    Number(askCore(s, { follow_up: answer, text, ...b }, "board").id);
  const answerOf = (s: Store, q: number, body: string, who = thinker, at?: number) =>
    ((at ? reply(s, who, q, body, at) : reply(s, who, q, body)) as { message: Message }).message.id;
  const list = (s: Store, o = {}) => askedList(s, o) as { asked: any[]; older: string | null; new_answers: number };

  test("a follow-up links to the answer, quotes it after the marker, reaches the same member and shows on one card", () => {
    const s = imported();
    const q = ask(s, "why X?\nsecond line");
    const a = answerOf(s, q, "because Z. Want me to ask the Lead?");
    expect(seenCore(s, { ids: [q] }, "board").new_answers).toBe(0);
    const f = follow(s, a);
    const m = row(s, f);
    expect(m).toMatchObject({ kind: "question", from_role: "operator", needs_reply: 1, reply_to: a, to_role: "thinker", project: "fx", squad: "demo", subject: "Follow-up: yes, do that" });
    expect(m.body).toBe(`yes, do that\n\n--- earlier in this thread: #${q} / #${a} ---\nThe operator asked (#${q}):\n> why X?\n> second line\n\n`
      + `thinker answered (#${a}):\n> because Z. Want me to ask the Lead?`);
    const ib = inbox(s, thinker);
    expect(ib.map((x) => x.id)).toEqual([f]);
    expect(line(ib[0])).toBe(`#${f} [question, needs reply, re #${a}] from operator — Follow-up: yes, do that`);
    // The root stays answered by its own answer; the card waits on the follow-up.
    expect(row(s, q).replied_at).not.toBeNull();
    expect(s.db.query(`SELECT ${ANSWERED_BY} AS by FROM messages m WHERE m.id = ?`).get(q)).toEqual({ by: a });
    let l = list(s);
    expect(l.asked).toHaveLength(1);
    expect(l.asked[0]).toMatchObject({ id: q, state: "waiting", answers: [{ id: a, seen: true }], follow_ups: [{ id: f, text: "yes, do that", state: "waiting", answers: [] }] });
    const b = answerOf(s, f, "asked the Lead: it says go");
    l = list(s);
    expect(l.asked.map((x) => x.id)).toEqual([q]);
    expect(l.asked[0]).toMatchObject({ state: "new", seen: false, follow_ups: [{ id: f, state: "new", answers: [{ id: b, body: "asked the Lead: it says go", seen: false }] }] });
    expect(l.new_answers).toBe(1);
    expect(newAnswerCount(s)).toBe(1);
    expect((askedList(s, { state: "new" }) as any).asked.map((x: any) => x.id)).toEqual([q]);
    // Seeing the card (its root id) clears the follow-up's answer; a follow-up id is no card.
    expect(seenCore(s, { ids: [f] }, "board")).toEqual({ seen: [], new_answers: 1 });
    expect(seenCore(s, { ids: [q] }, "board")).toEqual({ seen: [q], new_answers: 0 });
    expect(row(s, b).read_at).not.toBeNull();
    expect(list(s).asked[0]).toMatchObject({ state: "answered", seen: true, follow_ups: [{ state: "answered" }] });
  });

  test("a second follow-up quotes only the first follow-up's own text; a long answer is cut with where to read the rest", () => {
    const s = imported();
    const q = ask(s, "first?");
    const f1 = follow(s, answerOf(s, q, "one"), "second?");
    const long = "y".repeat(QUOTE_MAX + 200);
    const a1 = answerOf(s, f1, long);
    const f2 = follow(s, a1, "third?");
    const body = String(row(s, f2).body);
    expect(body.match(/--- earlier in this thread/g)).toHaveLength(1);
    expect(body).toContain(`--- earlier in this thread: #${f1} / #${a1} ---\nThe operator asked (#${f1}):\n> second?\n\n`);
    expect(body).not.toContain("first?");
    expect(body).toContain(`> ${"y".repeat(QUOTE_MAX)}\n> … (the rest: ds msg show ${a1})`);
    expect(body).not.toContain("y".repeat(QUOTE_MAX + 1));
    expect(askedText(body)).toBe("third?");
    expect(list(s).asked[0].follow_ups.map((x: any) => [x.id, x.text])).toEqual([[f1, "second?"], [f2, "third?"]]);
  });

  test("the card sorts by its newest question or answer; older › pages by cards, never by follow-ups", () => {
    const s = imported();
    const q1 = ask(s, "old"), q2 = ask(s, "middle"), q3 = ask(s, "new");
    s.db.run("UPDATE messages SET sent_at = ? WHERE id = ?", [T, q1]);
    s.db.run("UPDATE messages SET sent_at = ? WHERE id = ?", [T + 10, q2]);
    s.db.run("UPDATE messages SET sent_at = ? WHERE id = ?", [T + 20, q3]);
    const a = answerOf(s, q1, "answer", thinker, T + 30);
    const f = follow(s, a, "more?");
    s.db.run("UPDATE messages SET sent_at = ? WHERE id = ?", [T + 40, f]);
    expect(list(s).asked.map((x) => [x.id, x.activity])).toEqual([[q1, T + 40], [q3, T + 20], [q2, T + 10]]);
    answerOf(s, f, "more", thinker, T + 50);
    const p1 = list(s, { limit: 2 });
    expect(p1.asked.map((x) => x.id)).toEqual([q1, q3]);
    expect(p1.asked[0].activity).toBe(T + 50);
    const p2 = list(s, { limit: 2, before: p1.older });
    expect(p2.asked.map((x) => x.id)).toEqual([q2]);
    expect(p2.older).toBeNull();
  });

  test("refused: an older answer, a non-answer id, a thread still waiting, an ended member, another member; the limit counts only the text", () => {
    const s = imported();
    const q = ask(s, "why?");
    const a1 = answerOf(s, q, "one"), a2 = answerOf(s, q, "two");
    expect(refusal(() => follow(s, a1))).toEqual({ status: 409, message: `#${a1} is not the newest answer in its thread: follow up on #${a2}` });
    expect(refusal(() => follow(s, q))).toMatchObject({ status: 404 });
    expect(refusal(() => follow(s, 999999))).toMatchObject({ status: 404 });
    const other = sendMessage(s, { to: { project: "fx", squad: "demo", role: "lead", suffix: "" }, from: { project: "fx", squad: "demo", role: "thinker", suffix: "", member: THINKER }, subject: "s", body: "b" }).message.id;
    expect(refusal(() => follow(s, other))).toMatchObject({ status: 404 });
    expect(refusal(() => askCore(s, { follow_up: "x", text: "hi" }, "board"))).toMatchObject({ status: 400 });
    expect(refusal(() => follow(s, a2, "x", { role: "lead" }))).toMatchObject({ status: 409 });
    expect(refusal(() => follow(s, a2, "x", { squad: "other" }))).toMatchObject({ status: 409 });
    expect(refusal(() => follow(s, a2, "x".repeat(4001)))).toMatchObject({ status: 400 });
    const f = follow(s, a2, "y".repeat(4000), { project: "fx", squad: "demo", role: "thinker" });
    expect(String(row(s, f).body).length).toBeGreaterThan(4000);
    expect(refusal(() => follow(s, a2))).toMatchObject({ status: 409 });
    const b = answerOf(s, f, "three");
    s.db.run("UPDATE members SET status = 'gone' WHERE wt = ?", [THINKER]);
    expect(refusal(() => follow(s, b))).toMatchObject({ status: 404, message: "no running member 'thinker' in squad 'demo'" });
  });

  test("a follow-up on a builder's answer with no role given goes to that builder", () => {
    const s = imported();
    const bwt = (s.db.query("SELECT wt FROM members WHERE role = 'builder'").get() as Row).wt as string;
    const builder = { project: "fx", squad: "demo", role: "builder", suffix: "u1-spike-loop-as-coordinator", member: bwt };
    const q = ask(s, "status?", "builder-u1-spike-loop-as-coordinator");
    const a = answerOf(s, q, "half done", builder);
    const f = follow(s, a, "and now?");
    expect(row(s, f)).toMatchObject({ to_role: "builder", to_suffix: "u1-spike-loop-as-coordinator", reply_to: a });
    expect(String(row(s, f).body)).toContain(`builder-u1-spike-loop-as-coordinator answered (#${a}):`);
    expect(inbox(s, builder).map((x) => x.id)).toEqual([f]);
  });
});

describe("clear and restore (questions-pane-content-leak U2)", () => {
  const list = (s: Store, o = {}) => (askedList(s, o) as { asked: any[]; older: string | null }).asked.map((q) => q.id);
  const shownAnywhere = (s: Store, id: number) => ["all", "waiting", "new", "answered"].some((state) => list(s, { state }).includes(id));
  const sent = (s: Store, id: number, at: number) => s.db.run("UPDATE messages SET sent_at = ? WHERE id = ?", [at, id]);
  const count = (s: Store) => Number((s.db.query("SELECT COUNT(*) AS n FROM messages").get() as Row).n);

  test("clear hides a card from every state and the chip; cleared lists it; restore brings it back; nothing is deleted", () => {
    const s = imported();
    const id = ask(s), other = ask(s, "and Y?");
    reply(s, thinker, id, "first");
    expect(newAnswerCount(s)).toBe(1);
    const rows = count(s);
    expect(clearAsked(s, [id, id])).toEqual([id]);
    expect(shownAnywhere(s, id)).toBe(false);
    expect(list(s)).toEqual([other]);
    expect(newAnswerCount(s)).toBe(0);
    expect(newAnswerCount(s, { project: "fx" })).toBe(0);
    expect((askedList(s, { state: "cleared" }) as { asked: any[] }).asked).toMatchObject([{ id, state: "new" }]);
    expect(count(s)).toBe(rows);
    const ev = s.db.query("SELECT project, squad, payload FROM events WHERE kind = 'asked_cleared'").all() as Row[];
    expect(ev.map((e) => [e.project, e.squad, JSON.parse(String(e.payload))])).toEqual([["fx", "demo", { questions: [id] }]]);
    expect(restoreAsked(s, [id, other])).toEqual([id]); // `other` was never cleared
    expect(row(s, id).cleared_at).toBeNull();
    expect(list(s, { state: "new" })).toEqual([id]);
    expect(list(s, { state: "cleared" })).toEqual([]);
    expect(newAnswerCount(s)).toBe(1);
    expect(s.db.query("SELECT COUNT(*) AS n FROM events WHERE kind = 'asked_restored'").get()).toEqual({ n: 1 });
    expect(restoreAsked(s, [id])).toEqual([]);
  });

  test("a new answer or a follow-up after the clear shows the card again, a new answer as new", () => {
    const s = imported(), t0 = Math.floor(Date.now() / 1000) - 1000;
    const a = ask(s, "first?"), b = ask(s, "second?");
    sent(s, a, t0); sent(s, b, t0);
    reply(s, thinker, a, "yes", t0 + 10); reply(s, thinker, b, "no", t0 + 10);
    seenCore(s, { ids: [a, b] }, "board");
    expect(clearAsked(s, [a, b], {}, t0 + 20)).toEqual([a, b]);
    expect(list(s)).toEqual([]);
    reply(s, thinker, a, "and one more thing", t0 + 30);
    expect((askedList(s) as { asked: any[] }).asked).toMatchObject([{ id: a, state: "new" }]);
    expect(newAnswerCount(s)).toBe(1);
    const lastAnswer = (s.db.query("SELECT MAX(id) AS id FROM messages WHERE reply_to = ? AND kind = 'reply'").get(b) as Row).id;
    askCore(s, { follow_up: Number(lastAnswer), text: "really?" }, "board"); // sent now: after the clear
    expect((askedList(s, { state: "waiting" }) as { asked: any[] }).asked.map((q) => q.id)).toEqual([b]);
    expect(list(s, { state: "cleared" })).toEqual([]);
  });

  test("clear all answered clears every answered card past one page, never a waiting or new one, in its scope only", () => {
    const s = imported(), t0 = Math.floor(Date.now() / 1000) - 10_000;
    const old: number[] = [];
    for (let i = 0; i < 60; i++) { const id = ask(s, "old " + i); sent(s, id, t0 + i); reply(s, thinker, id, "a " + i, t0 + i + 1); old.push(id); }
    seenCore(s, { ids: old.slice(0, 50) }, "board"); seenCore(s, { ids: old.slice(50) }, "board");
    const fresh = ask(s, "new one?"); reply(s, thinker, fresh, "here");
    const waiting = ask(s, "still waiting?");
    expect(clearAnswered(s, { project: "fx", squad: "elsewhere" })).toEqual([]);
    expect(clearAnswered(s, { project: "other" })).toEqual([]);
    expect(clearAnswered(s, { project: "fx", squad: "demo" }, t0 + 5000)).toEqual(old);
    expect(list(s).sort()).toEqual([fresh, waiting].sort());
    expect(list(s, { state: "cleared", limit: 200 })).toHaveLength(60);
    expect(clearAnswered(s, {}, t0 + 5000)).toEqual([]); // nothing answered is left shown
  });

  test("clear all answered leaves the kept cards, the ones the board shows as new (U5)", () => {
    const s = imported(), a = ask(s, "first?"), b = ask(s, "second?");
    reply(s, thinker, a, "yes"); reply(s, thinker, b, "no");
    seenCore(s, { ids: [a, b] }, "board");
    expect(clearCore(s, { answered: true, keep: [a] }, "board")).toMatchObject({ cleared: [b] });
    expect(list(s)).toEqual([a]);
    expect(clearAnswered(s, {}, undefined, [a])).toEqual([]);
    for (const bad of [{ ids: [a], keep: [a] }, { answered: true, keep: a }, { answered: true, keep: ["1"] }, { answered: true, keep: [0] }])
      expect(refusal(() => clearCore(s, bad, "board")).status).toBe(400);
    expect(clearCore(s, { answered: true, keep: [] }, "board")).toMatchObject({ cleared: [a] });
  });

  test("a follow-up, an answer, another project's or squad's question and a role's own message are left alone", () => {
    const s = imported();
    const id = ask(s);
    const ans = (reply(s, thinker, id, "yes") as { message: Message }).message.id;
    const fu = Number(askCore(s, { follow_up: ans, text: "go on" }, "board").id);
    const mail = sendMessage(s, { to: { ...thinker, role: "lead", member: null }, from: thinker, subject: "hi", body: "hi" }).message.id;
    expect(clearAsked(s, [fu, ans, mail, 0, -1, 1e12])).toEqual([]);
    expect(clearAsked(s, [id], { project: "other" })).toEqual([]);
    expect(clearAsked(s, [id], { squad: "other" })).toEqual([]);
    expect(s.db.query("SELECT COUNT(*) AS n FROM messages WHERE cleared_at IS NOT NULL").get()).toEqual({ n: 0 });
    expect(s.db.query("SELECT COUNT(*) AS n FROM events WHERE kind = 'asked_cleared'").get()).toEqual({ n: 0 });
    expect(clearAsked(s, [id], { project: "fx", squad: "demo" })).toEqual([id]);
  });

  test("the board's write: one of ids or answered; restore takes ids; the response carries the chip", () => {
    const s = imported();
    const id = ask(s);
    reply(s, thinker, id, "yes");
    expect(refusal(() => clearCore(s, {}, "board")).status).toBe(400);
    expect(refusal(() => clearCore(s, { ids: [id], answered: true }, "board")).status).toBe(400);
    expect(refusal(() => clearCore(s, { answered: true, restore: true }, "board")).status).toBe(400);
    expect(refusal(() => clearCore(s, { ids: [] }, "board")).status).toBe(400);
    expect(refusal(() => clearCore(s, { ids: ["1"] }, "board")).status).toBe(400);
    expect(refusal(() => clearCore(s, { ids: [id], restore: "yes" }, "board")).status).toBe(400);
    expect(refusal(() => clearCore(s, { ids: [id], squad: "../x" }, "board")).status).toBe(400);
    expect(newAnswerCount(s)).toBe(1);
    expect(clearCore(s, { project: "fx", ids: [id] }, "board")).toEqual({ cleared: [id], new_answers: 0 });
    expect(clearCore(s, { project: "fx", ids: [id], restore: true }, "board")).toEqual({ restored: [id], new_answers: 1 });
    seenCore(s, { ids: [id] }, "board");
    expect(clearCore(s, { answered: true, squad: "demo" }, "board")).toEqual({ cleared: [id], new_answers: 0 });
  });
});

describe("the commands", () => {
  async function cli(fn: (a: string[]) => Promise<number>, s: Store, args: string[], stdin?: string) {
    const was = process.env.DS_STATE_ROOT, log = console.log, err = console.error, out: string[] = [];
    process.env.DS_STATE_ROOT = s.root;
    console.log = (...a: unknown[]) => { out.push(a.join(" ")); };
    console.error = (...a: unknown[]) => { out.push(a.join(" ")); };
    const real = Bun.stdin.text;
    if (stdin !== undefined) (Bun.stdin as any).text = async () => stdin;
    try { return { rc: await fn(args), text: out.join("\n") }; }
    finally {
      console.log = log; console.error = err; (Bun.stdin as any).text = real;
      if (was === undefined) delete process.env.DS_STATE_ROOT; else process.env.DS_STATE_ROOT = was;
    }
  }

  // runs `fn` as the process whose identity is `env` alone
  async function as(env: Record<string, string>, fn: () => Promise<void>) {
    const was = ["DS_MEMBER", "DS_WT", "ORCA_TERMINAL_HANDLE", "CLAUDE_PROJECT_DIR"].map((k) => [k, process.env[k]] as const);
    try {
      for (const [k] of was) delete process.env[k];
      Object.assign(process.env, env);
      await fn();
    } finally {
      for (const [k, v] of was) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  }

  test("ds ask refuses a squad member, plain and follow-up, and writes no row", async () => {
    const s = imported();
    const q = Number(JSON.parse((await cli(askCli, s, ["demo", "thinker", "why X?", "--project", "fx"])).text).id);
    await cli(msgCli, s, ["reply", String(q), "because", "--as", "demo/thinker", "--project", "fx"]);
    const answer = Number((s.db.query("SELECT id FROM messages WHERE kind = 'reply'").get() as Row).id);
    const count = () => (s.db.query("SELECT COUNT(*) AS n FROM messages").get() as Row).n;
    const before = count();
    await as({ CLAUDE_PROJECT_DIR: THINKER.split("::")[1] }, async () => {
      for (const args of [["demo", "lead", "parked", "--project", "fx"], ["--follow-up", String(answer), "and now?"]]) {
        const r = await cli(askCli, s, args);
        expect(r.rc).toBe(2);
        expect(r.text).toContain("you are fx/demo/thinker");
        expect(r.text).toContain("~/.dev-studio/bin/role/orch.sh ask");
      }
      expect(count()).toBe(before);
    });
  });

  test("ds ask from the Studio writes the question", async () => {
    const s = imported();
    await as({ CLAUDE_PROJECT_DIR: `${WS}/ds-fx-studio` }, async () => {
      const r = await cli(askCli, s, ["demo", "thinker", "why X?", "--project", "fx"]);
      expect(r.rc).toBe(0);
      expect(row(s, JSON.parse(r.text).id)).toMatchObject({ kind: "question", from_role: "operator", to_role: "thinker", body: "why X?" });
    });
  });

  test("ds ask points a refused Lead to ask-operator.sh and a Builder to orch.sh ask", async () => {
    const s = imported();
    const count = () => (s.db.query("SELECT COUNT(*) AS n FROM messages").get() as Row).n;
    const before = count();
    for (const [role, hint, other] of [["lead", "ask-operator.sh", "orch.sh ask"], ["builder", "orch.sh ask", "ask-operator.sh"]]) {
      const wt = `${WS}/ds-fx-${role}-demo-refused`;
      s.upsert("members", { project: "fx", squad: "demo", role, suffix: "refused" }, { wt, observed_at: T, updated_at: T });
      await as({ CLAUDE_PROJECT_DIR: wt.split("::")[1] }, async () => {
        const r = await cli(askCli, s, ["demo", "thinker", "why X?", "--project", "fx"]);
        expect(r.rc).toBe(2);
        expect(r.text).toContain(`you are fx/demo/${role}-refused`);
        expect(r.text).toContain(hint);
        expect(r.text).toContain("ds msg send");
        expect(r.text).not.toContain(other);
      });
    }
    expect(count()).toBe(before);
  });

  test("ds ask stores one question; ds asked lists it; ds msg reply --body-file - answers it", async () => {
    const s = imported();
    const a = await cli(askCli, s, ["demo", "thinker", "why X?", "--project", "fx"]);
    expect(a.rc).toBe(0);
    const id = JSON.parse(a.text).id as number;
    expect(row(s, id).kind).toBe("question");
    expect((await cli(askCli, s, ["demo", "thinker", "x".repeat(4001), "--project", "fx"])).rc).toBe(2);
    const as = ["--as", "demo/thinker", "--project", "fx"];
    const inb = await cli(msgCli, s, ["inbox", ...as]);
    expect(inb.text).toContain(`waiting for your reply (1)`);
    expect(inb.text).toContain(`#${id} [question, needs reply] from operator — why X?`);
    const r = await cli(msgCli, s, ["reply", String(id), "--body-file", "-", ...as], "line one\nline two\n\n");
    expect(r.rc).toBe(0);
    expect((s.db.query("SELECT body FROM messages WHERE kind = 'reply'").get() as Row).body).toBe("line one\nline two");
    const f = join(s.root, "body.txt");
    writeFileSync(f, "from a file\n");
    const id2 = Number(JSON.parse((await cli(askCli, s, ["demo", "thinker", "again?", "--project", "fx"])).text).id);
    expect((await cli(msgCli, s, ["reply", String(id2), "--body-file", f, ...as])).rc).toBe(0);
    expect((await cli(msgCli, s, ["reply", String(id2), "x", "--body-file", f, ...as])).rc).toBe(2);
    const j = JSON.parse((await cli(askedCli, s, ["--json", "--squad", "demo"])).text);
    expect(j.new_answers).toBe(2);
    expect(j.asked.map((q: any) => q.state)).toEqual(["new", "new"]);
    expect((await cli(askedCli, s, ["--status", "answered"])).text).toBe("no questions asked");
  });

  test("ds asked prints each answer's id and the follow-ups under their root; ds ask --follow-up stores the board's row (U6)", async () => {
    const s = imported();
    const q = Number(JSON.parse((await cli(askCli, s, ["demo", "thinker", "why X?", "--project", "fx"])).text).id);
    // a follow-up on an id that is no answer, or on a thread that still waits, is refused as on the board
    const early = await cli(askCli, s, ["--follow-up", String(q), "and then?"]);
    expect(early.rc).toBe(2);
    expect(early.text).toContain("ds ask: ");
    const a = ((reply(s, thinker, q, "because Z") as { message: Message }).message.id);
    expect((await cli(askedCli, s, [])).text).toBe(`#${q} [new] fx/demo/thinker — why X?\n  answer #${a}\n    because Z`);
    const r = await cli(askCli, s, ["--follow-up", String(a), "yes, do that"]);
    expect(r.rc).toBe(0);
    const f = JSON.parse(r.text);
    expect(f).toEqual({ id: expect.any(Number), to: "fx/demo/thinker", follow_up: a });
    expect((s.db.query("SELECT payload FROM events WHERE kind = 'message_sent' ORDER BY id DESC LIMIT 1").get() as Row).payload).toContain('"via":"ds"');
    // the row the board's follow-up makes on an identical thread
    const q2 = Number(JSON.parse((await cli(askCli, s, ["demo", "thinker", "why X?", "--project", "fx"])).text).id);
    const a2 = ((reply(s, thinker, q2, "because Z") as { message: Message }).message.id);
    const board = Number(askCore(s, { follow_up: a2, text: "yes, do that" }, "board").id);
    for (const k of ["kind", "from_role", "needs_reply", "to_role", "to_suffix", "project", "squad", "subject"]) expect(row(s, f.id)[k]).toEqual(row(s, board)[k]);
    expect(row(s, f.id)).toMatchObject({ reply_to: a, kind: "question", needs_reply: 1, from_role: "operator" });
    expect(String(row(s, f.id).body)).toBe(String(row(s, board).body).replace(`#${q2} / #${a2}`, `#${q} / #${a}`).replace(`(#${q2})`, `(#${q})`).replace(`(#${a2})`, `(#${a})`));
    // not the newest answer any more once a second answer exists; the root's text shows the follow-up under it, oldest first
    const b = ((reply(s, thinker, f.id, "then Y") as { message: Message }).message.id);
    expect((await cli(askedCli, s, ["--squad", "demo"])).text).toContain(
      `#${q} [new] fx/demo/thinker — why X?\n  answer #${a}\n    because Z\n  follow-up #${f.id} [new] — yes, do that\n  answer #${b}\n    then Y`);
    const stale = await cli(askCli, s, ["--follow-up", String(a), "again"]);
    expect(stale.rc).toBe(2);
    expect(stale.text).toContain("not the newest answer");
    expect((await cli(askCli, s, ["--follow-up", "x", "again"])).rc).toBe(2);
    expect((await cli(askCli, s, ["--follow-up", String(b), "again", "extra"])).rc).toBe(2);
    expect((await cli(askCli, s, ["--follow-up", String(b), "x".repeat(4001)])).rc).toBe(2);
  });

  test("ds asked --status cleared lists the cards cleared on the board; the other states leave them out (U2)", async () => {
    const s = imported();
    const id = ask(s, "clear me");
    clearAsked(s, [id]);
    expect((await cli(askedCli, s, [])).text).toBe("no questions asked");
    expect(JSON.parse((await cli(askedCli, s, ["--json", "--status", "cleared"])).text).asked.map((q: any) => q.id)).toEqual([id]);
    const bad = await cli(askedCli, s, ["--status", "gone"]);
    expect(bad.rc).toBe(2);
    expect(bad.text).toContain("--status is one of");
  });

  test("bin/ds asked: the global --state picks the state root, --status filters (U5)", () => {
    const s = imported(), id = ask(s, "clear me");
    clearAsked(s, [id]);
    const cwd = mkdtempSync(join(tmpdir(), "zzasked-cwd-"));
    temps.push(cwd);
    const env: Record<string, string | undefined> = { ...process.env };
    for (const k of ["DS_STATE_ROOT", "DS_MAIN_URL", "DS_MEMBER"]) delete env[k];
    const r = Bun.spawnSync([join(ROOT, "bin", "ds"), "--state", s.root, "asked", "--status", "cleared"], { cwd, env });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString()).toContain(`#${id} [`);
    expect(readdirSync(cwd)).toEqual([]);
  });
});

describe("Ask the Studio (ask-the-studio)", () => {
  const SWT = `${WS}/ds-fx-studio`;
  const studio = { project: "fx", squad: "_studio", role: "studio", suffix: "", member: SWT };
  async function adopted(): Promise<Store> {
    const s = imported();
    const seen = FakeObserved.recorded(join(ROOT, "tests", "fixtures", "loop", "orca"));
    seen.tabs = [{ handle: "term_s1", worktreeId: SWT, title: "claude", agentIdentity: "claude", connected: true, writable: true, lastOutputAt: (T - 600) * 1000 }];
    seen.screens.set("term_s1", "│ ❯ │\n");
    const loop = new Loop(s, { observers: [orcaObserver(seen)], reconcilers: [] }, { act() {} }, { projects: () => ["fx"] });
    loop.boot(T);
    await loop.tick(T);
    await loop.tick(T + 30);
    s.db.run("UPDATE requests SET done_at = ? WHERE project = 'fx' AND (kind = 'studio' OR key LIKE 'file:fx/_studio/%')", [T]);
    return s;
  }
  const askStudio = (s: Store, text = "what is next?", o: object = {}) => Number(askCore(s, { project: "fx", squad: "_studio", text, ...o }, "board").id);

  test("the running, adopted Studio takes a question; role defaults to studio", async () => {
    const s = await adopted();
    expect(row(s, askStudio(s))).toMatchObject({ kind: "question", from_role: "operator", project: "fx", squad: "_studio", to_role: "studio", to_suffix: "", needs_reply: 1 });
    expect(refusal(() => askStudio(s, "q", { role: "thinker" }))).toEqual({ status: 400, message: "the Studio is asked as role 'studio', not 'thinker'" });
    expect(refusal(() => askStudio(s, "q", { project: "nope" }))).toEqual({ status: 404, message: "project 'nope' has no Studio" });
    expect(refusal(() => ask(s, "q", "studio"))).toMatchObject({ status: 400 });
  });

  test("a Studio that does not run, or runs without an adopted terminal, is refused and no row is kept", async () => {
    const s = await adopted();
    const rows = () => (s.db.query("SELECT COUNT(*) AS n FROM messages").get() as Row).n, before = rows();
    s.db.run("UPDATE members SET handle = NULL WHERE squad = '_studio'");
    expect(refusal(() => askStudio(s))).toEqual({ status: 409, message: "the Studio of 'fx' is running but the loop has not adopted its terminal: see its card under Needs you, or ask again in a minute" });
    s.db.run("DELETE FROM observed_terminals WHERE wt = ?", [SWT]);
    expect(refusal(() => askStudio(s))).toEqual({ status: 409, message: "the Studio of 'fx' is not running: start it, then ask again" });
    s.db.run("UPDATE members SET handle = 'term_s1', status = 'gone' WHERE squad = '_studio'");
    expect(refusal(() => askStudio(s))).toMatchObject({ status: 409 });
    expect(rows()).toBe(before);
  });

  test("the Studio is poked while idle and not while it works; its reply answers that question; counts, follow-up, filter and clear", async () => {
    const s = await adopted();
    const id = askStudio(s, "what is next?");
    const other = ask(s, "why X?");
    s.db.run("UPDATE messages SET read_at = ?, delivered_at = ? WHERE id = ?", [T, T, other]);
    const orca = new FakeOrca();
    const act = new LoopActuator({ orca, fulfillers: [pokeFulfiller] });
    const loop = new Loop(s, { observers: [], reconcilers: [messages] }, act, { projects: () => ["fx"] });
    loop.boot(T + 40);
    const screen = (tail: string) => s.db.run("UPDATE observed_terminals SET tail = ? WHERE handle = 'term_s1'", [tail]);
    const tick = async (at: number) => { process.env.DS_NOW = String(at); try { await loop.tick(at); await act.drain(); } finally { delete process.env.DS_NOW; } };
    screen("│ ❯ │\n");
    s.db.run("UPDATE observed_terminals SET tail_at = ?, doc = json_set(doc, '$.last_output_at', ?) WHERE handle = 'term_s1'", [T + 190, T + 190]);
    await tick(T + 200);
    expect(orca.of("poke-terminal")).toEqual([]);
    expect(row(s, id).delivered_at).toBeNull();
    await tick(T + 400);
    expect(orca.of("poke-terminal").map((c) => c.args[0])).toEqual(["term_s1"]);
    expect(String(orca.of("poke-terminal")[0].args[1])).toContain(`#${id} [question, needs reply] from operator — what is next?`);

    let answered = -1;
    const was = { root: process.env.DS_STATE_ROOT, dir: process.env.CLAUDE_PROJECT_DIR, member: process.env.DS_MEMBER, log: console.log };
    process.env.DS_STATE_ROOT = s.root; process.env.CLAUDE_PROJECT_DIR = SWT.split("::")[1]; delete process.env.DS_MEMBER;
    console.log = () => {};
    try { answered = await msgCli(["reply", String(id), "the release"]); }
    finally {
      console.log = was.log;
      for (const [k, v] of [["DS_STATE_ROOT", was.root], ["CLAUDE_PROJECT_DIR", was.dir], ["DS_MEMBER", was.member]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    expect(answered).toBe(0);
    const list = (o: object = {}) => (askedList(s, o) as { asked: any[] }).asked;
    expect(list({ squad: "_studio" })).toMatchObject([{ id, state: "new", to: "studio", answers: [{ body: "the release" }] }]);
    expect(list({ project: "fx", state: "new" }).map((q) => q.id)).toEqual([id]);
    expect(list({ project: "other" })).toEqual([]);
    expect(list({ state: "waiting" }).map((q) => q.id)).toEqual([other]);
    expect(newAnswerCount(s)).toBe(1);

    const answer = Number(list({ squad: "_studio" })[0].answers[0].id);
    const fu = Number(askCore(s, { follow_up: answer, text: "and after that?" }, "board").id);
    expect(row(s, fu)).toMatchObject({ squad: "_studio", to_role: "studio" });
    reply(s, studio, fu, "docs");
    expect(seenCore(s, { ids: [id] }, "board").new_answers).toBe(0);
    expect(clearCore(s, { squad: "_studio", answered: true }, "board")).toMatchObject({ cleared: [id] });
    expect(list({ squad: "_studio" })).toEqual([]);
  });

  test("an ask to an idle Studio whose terminal shows unread mail is still delivered (ask 12137 stayed undelivered for 12 hours)", async () => {
    const s = await adopted();
    const id = askStudio(s, "Random question for testing");
    const orca = new FakeOrca();
    const act = new LoopActuator({ orca, fulfillers: [pokeFulfiller] });
    const loop = new Loop(s, { observers: [], reconcilers: [messages] }, act, { projects: () => ["fx"] });
    loop.boot(T + 40);
    s.db.run("UPDATE observed_terminals SET tail = ?, tail_at = ?, doc = json_set(doc, '$.last_output_at', ?, '$.unread', 1) WHERE handle = 'term_s1'", ["│ ❯ │\n", T + 190, T + 190]);
    process.env.DS_NOW = String(T + 400);
    try { await loop.tick(T + 400); await act.drain(); } finally { delete process.env.DS_NOW; }
    expect(orca.of("poke-terminal").map((c) => c.args[0])).toEqual(["term_s1"]);
    expect(row(s, id).delivered_at).not.toBeNull();
  });

  test("ds ask _studio finds the project; ds asked calls it Studio", async () => {
    const s = await adopted();
    const was = { root: process.env.DS_STATE_ROOT, dir: process.env.CLAUDE_PROJECT_DIR, member: process.env.DS_MEMBER, log: console.log }, out: string[] = [];
    s.db.run("UPDATE projects SET studio_wt = NULL WHERE label != 'fx'");
    process.env.DS_STATE_ROOT = s.root; process.env.CLAUDE_PROJECT_DIR = SWT.split("::")[1]; delete process.env.DS_MEMBER;
    console.log = (...a: unknown[]) => { out.push(a.join(" ")); };
    try {
      expect(await askCli(["_studio", "studio", "what is next?"])).toBe(0);
      expect(await askedCli([])).toBe(0);
    } finally {
      console.log = was.log;
      for (const [k, v] of [["DS_STATE_ROOT", was.root], ["CLAUDE_PROJECT_DIR", was.dir], ["DS_MEMBER", was.member]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    expect(out.join("\n")).toContain("fx/Studio — what is next?");
    expect(out.filter((l) => l.startsWith("#")).join()).not.toContain("_studio");
  });
});
