// hermes-dev-studio-mcp U1: the operator's answer, chat and Start squad rules (bin/board/operator-writes.ts), shared
// by the board (via "board") and the MCP server (via "mcp:<client>"). An MCP answer counts as an operator answer in
// every rule the board's had: closed at once, its unit held until delivered, reopened when delivery gives up.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OperatorRefusal, answerCore, chatCore, startCore } from "../../bin/board/operator-writes.ts";
import answerFulfiller from "../../bin/loop/fulfil/answer.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { open as ask, operatorVia, pressing, waiting } from "../../bin/loop/messages/questions.ts";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

const LEAD = "0a1b2c3d-0000-4000-8000-00000000e1a0::/w/ds-demo-lead", BUILDER = "0a1b2c3d-0000-4000-8000-00000000e1a0::/w/ds-demo-builder-a";
const VIA = "mcp:test";
function seed(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzopwrites-")); temps.push(d);
  const s = open(d); stores.push(s);
  s.upsert("projects", { label: "demo" }, { home_repo: "path:/fake", observed_at: 1 });
  for (const [wt, role, suffix] of [[LEAD, "lead", ""], [BUILDER, "builder", "a"]])
    s.db.run("INSERT INTO members (project, squad, wt, role, suffix, agent, status, observed_at, updated_at) VALUES ('demo', 'sq', ?, ?, ?, 'claude', 'running', 1, 1)", [wt, role, suffix]);
  s.db.run("INSERT INTO squads (project, topic, status, lead_wt, observed_at, updated_at, doc) VALUES ('demo', 'sq', 'running', ?, 1, 1, ?)",
    [LEAD, JSON.stringify({ status: "running", lead_wt: LEAD })]);
  return s;
}
const refusal = (fn: () => unknown): { status: number; message: string } => {
  try { fn(); } catch (e) { if (e instanceof OperatorRefusal) return { status: e.status, message: e.message }; throw e; }
  throw new Error("not refused");
};
const req = (s: Store, id: number) => s.db.query("SELECT * FROM requests WHERE id = ?").get(id) as Row;
const qrow = (s: Store, id: string) => s.db.query("SELECT * FROM questions WHERE project = 'demo' AND squad = 'sq' AND id = ? ORDER BY seq DESC LIMIT 1").get(id) as Row;
const picker = (s: Store, id: string, extra: Row = {}, closed: boolean | null = false) => {
  ask(s, "demo", "sq", { id, asker: "builder-a", question: "Which?", since: "2026-11-30T10:00:00Z", card_wt: BUILDER, source: "picker",
    picker_answerable: true, choices: [{ label: "Yes" }, { label: "No" }], transcript_path: "/fake/t.jsonl", tool_use_id: "toolu_1", ...extra });
  if (closed !== null) s.db.run("INSERT INTO observed_pickers (project, squad, id, doc, observed_at) VALUES ('demo', 'sq', ?, ?, 1)", [id, JSON.stringify({ closed })]);
};

test("operatorVia: board and mcp:* are the operator; terminal, picker and reality are not", () => {
  expect(["board", "mcp:test", "mcp:hermes"].map(operatorVia)).toEqual([true, true, true]);
  expect(["terminal", "picker", "reality", "mcp", null, undefined].map(operatorVia)).toEqual([false, false, false, false, false, false]);
});

test("an answer via mcp:test closes the question as mcp:test and files the answer request with that via", () => {
  const s = seed();
  ask(s, "demo", "sq", { id: "plan-x", asker: "thinker", question: "Approve?", since: "2026-11-30T10:00:00Z", blocking: true, unit: "u1" });
  const r = s.tx(() => answerCore(s, { project: "demo", topic: "sq", id: "plan-x", answer: "approved", since: "2026-11-30T10:00:00Z" }, VIA));
  expect(qrow(s, "plan-x")).toMatchObject({ status: "answered", answer: "approved", answered_via: VIA });
  const row = req(s, Number(r.id));
  expect(row).toMatchObject({ kind: "answer", project: "demo", squad: "sq", member: LEAD, requested_by: VIA });
  expect(JSON.parse(String(row.payload))).toMatchObject({ id: "plan-x", answer: "approved", via: VIA });
  // A second answer finds it closed.
  expect(refusal(() => answerCore(s, { project: "demo", topic: "sq", id: "plan-x", answer: "again" }, VIA)))
    .toEqual({ status: 409, message: "question plan-x is not open (already answered?)" });
});

test("an answer with ESC and a newline is stored as one plain line", () => {
  const s = seed();
  ask(s, "demo", "sq", { id: "q1", asker: "thinker", question: "Which?", since: "2026-11-30T10:00:00Z" });
  s.tx(() => answerCore(s, { project: "demo", topic: "sq", id: "q1", answer: "use \x1b[31mred\nthen blue\r\n" }, VIA));
  expect(qrow(s, "q1").answer).toBe("use  [31mred then blue");
});

test("refusals: empty or long answer, bad names, a stale since, an unanswerable picker, a closed picker", () => {
  const s = seed();
  ask(s, "demo", "sq", { id: "q1", asker: "thinker", question: "Which?", since: "2026-11-30T10:00:00Z" });
  const a = (b: Row) => refusal(() => answerCore(s, { project: "demo", topic: "sq", id: "q1", answer: "ok", ...b }, VIA));
  expect(a({ answer: "  " })).toEqual({ status: 400, message: "answer is empty or longer than 4000 characters" });
  expect(a({ answer: "x".repeat(4001) }).status).toBe(400);
  expect(a({ project: "../x" })).toEqual({ status: 400, message: "need project, topic and id" });
  expect(a({ since: "2026-11-30T11:00:00Z" })).toEqual({ status: 409, message: "question q1 was answered or asked again; the board has updated" });
  picker(s, "pk-multi", { picker_answerable: false });
  expect(refusal(() => answerCore(s, { project: "demo", topic: "sq", id: "pk-multi", answer: "Yes" }, VIA))).toEqual({ status: 409, message: "answer it in the terminal" });
  picker(s, "pk-closed", {}, true);
  expect(refusal(() => answerCore(s, { project: "demo", topic: "sq", id: "pk-closed", answer: "Yes" }, VIA))).toEqual({ status: 409, message: "that picker is already closed" });
  expect(qrow(s, "q1").status).toBe("open");
});

test("a permission prompt is refused for mcp:* only; the board still answers it Yes", () => {
  const s = seed();
  picker(s, "perm-1", { picker_kind: "permission", tool: "Bash", shown: "git push origin work" });
  expect(refusal(() => answerCore(s, { project: "demo", topic: "sq", id: "perm-1", answer: "Yes" }, VIA)))
    .toEqual({ status: 409, message: "a permission prompt is answered on the board or in the terminal" });
  expect(qrow(s, "perm-1").status).toBe("open");
  const r = s.tx(() => answerCore(s, { project: "demo", topic: "sq", id: "perm-1", answer: "Yes" }, "board"));
  expect(req(s, Number(r.id))).toMatchObject({ kind: "answer", member: BUILDER, requested_by: "board" });
  expect(pressing(s, "demo", "sq").map((q) => q.id)).toEqual(["perm-1"]);
});

test("waiting() holds the unit while the mcp:test answer request is open; a failed delivery reopens the question", () => {
  const s = seed();
  ask(s, "demo", "sq", { id: "plan-x", asker: "thinker", question: "Approve?", since: "2026-11-30T10:00:00Z", blocking: true, unit: "u1" });
  const r = s.tx(() => answerCore(s, { project: "demo", topic: "sq", id: "plan-x", answer: "approved" }, VIA));
  expect(waiting(s, "demo", "sq").map((q) => q.id)).toEqual(["plan-x"]);
  const payload = JSON.parse(String(req(s, Number(r.id)).payload));
  const action = { project: "demo", squad: "sq", member: LEAD, subject: `req:${r.id}`, kind: "answer", episode: `req:${r.id}`, payload: { ...payload, request: Number(r.id) } };
  answerFulfiller.giveUp!(action as any, { store: s, now: 2, tick: 1 } as any, "never landed");
  expect(qrow(s, "plan-x")).toMatchObject({ status: "open", answered_via: null });
  expect(waiting(s, "demo", "sq").map((q) => q.id)).toEqual(["plan-x"]);
});

test("a terminal answer is not held by waiting() once the question closed", () => {
  const s = seed();
  ask(s, "demo", "sq", { id: "q1", asker: "thinker", question: "Which?", since: "2026-11-30T10:00:00Z" });
  s.db.run("UPDATE questions SET status = 'answered', answered_via = 'terminal' WHERE id = 'q1'");
  expect(waiting(s, "demo", "sq")).toEqual([]);
});

test("chat via mcp:test files a chat request with that via; a paused member and files are refused", () => {
  const s = seed();
  const r = s.tx(() => chatCore(s, { project: "demo", topic: "sq", wt: LEAD, text: "ship it\r\nplease" }, VIA));
  const row = req(s, Number(r.id));
  expect(row).toMatchObject({ kind: "chat", project: "demo", squad: "sq", member: LEAD, requested_by: VIA });
  expect(JSON.parse(String(row.payload))).toEqual({ text: "ship it\nplease", via: VIA });
  expect(refusal(() => chatCore(s, { project: "demo", topic: "sq", wt: LEAD, text: "hi", files: ["a.png"] }, VIA)).status).toBe(403);
  expect(refusal(() => chatCore(s, { project: "demo", topic: "sq", wt: "nope::/w/x", text: "hi" }, VIA)).status).toBe(404);
  expect(refusal(() => chatCore(s, { project: "demo", topic: "sq", wt: LEAD, text: "  " }, VIA))).toEqual({ status: 400, message: "say something" });
  s.upsert("pause_members", { project: "demo", squad: "sq", role: "builder", suffix: "a" }, { state: "resuming", generation: "g-test", requested_at: 1 });
  expect(refusal(() => chatCore(s, { project: "demo", topic: "sq", wt: BUILDER, text: "hi" }, VIA)))
    .toEqual({ status: 409, message: "this member is paused or resuming; use Resume before chatting" });
});

test("startCore via mcp:test files squad-start by mcp:test; refuses lfg, files and a backend for mcp:* only", () => {
  const s = seed();
  const r = s.tx(() => startCore(s, { project: "demo", text: "Fix the banner\r\n", slug: "banner", start: "plan" }, VIA));
  const row = req(s, Number(r.id));
  expect(row).toMatchObject({ kind: "squad-start", project: "demo", requested_by: VIA });
  expect(JSON.parse(String(row.payload))).toEqual({ framing: "Fix the banner\n", slug: "banner", start: "plan", by: VIA });
  const st = (b: Row, via = VIA) => refusal(() => startCore(s, { project: "demo", text: "Another brief", ...b }, via));
  expect(st({ autonomy: "lfg" })).toEqual({ status: 403, message: "an lfg squad (no plan approval) can only be started on the board" });
  expect(st({ backend: "tmux" }).status).toBe(403);
  expect(st({ files: ["a.png"] })).toEqual({ status: 403, message: "files can only be attached on the board" });
  // The board may pick lfg.
  const b = s.tx(() => startCore(s, { project: "demo", text: "A board brief", autonomy: "lfg" }, "board"));
  expect(JSON.parse(String(req(s, Number(b.id)).payload))).toMatchObject({ autonomy: "lfg", by: "board" });
});

test("startCore refuses a taken slug, a brief already starting, an unknown project and a project being removed", () => {
  const s = seed();
  s.tx(() => startCore(s, { project: "demo", text: "Fix the banner", slug: "banner" }, VIA));
  const st = (b: Row) => refusal(() => startCore(s, { project: "demo", text: "Other", ...b }, VIA));
  expect(st({ text: "Fix the banner" })).toEqual({ status: 409, message: "already starting a squad with this brief" });
  expect(st({ slug: "banner" }).message).toContain("squad banner already exists in demo");
  expect(st({ slug: "sq" }).message).toContain("squad sq already exists in demo");
  expect(st({ project: "ghost" })).toEqual({ status: 409, message: "no project ghost on this board" });
  expect(st({ text: "" }).status).toBe(400);
  expect(st({ text: "bad \x07 bell" }).status).toBe(400);
  s.requestAny("remove-project", { label: "demo" }, { project: "demo", by: "operator" });
  expect(st({}).message).toContain("'demo' is being removed");
});
