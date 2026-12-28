// hermes-dev-studio-mcp U1: the operator's answer, chat and Start squad rules (bin/board/operator-writes.ts), shared
// by the board (via "board") and the MCP server (via "mcp:<client>"). An MCP answer counts as an operator answer in
// every rule the board's had: closed at once, its unit held until delivered, reopened when delivery gives up.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OperatorRefusal, answerCore, chatCore, startCore, startFields } from "../../bin/board/operator-writes.ts";
import { sameRepo } from "../../bin/board/needs-rules.ts";
import answerFulfiller from "../../bin/loop/fulfil/answer.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { open as ask, operatorVia, pressing, waiting } from "../../bin/loop/messages/questions.ts";
import { dismissProjectProposal, fileProjectProposal, startProjectProposal, withdrawProjectProposal } from "../../bin/loop/squad/project-proposals.ts";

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

// squad-proposal-handoff U2: a Start that answers a proposal, refused before anything is filed unless it can start.
function proposals(s: Store) {
  const p = (id: string, status: string, repo = "path:/fake/") => ({ id, topic: `fix-${id}`, repo, framing: "Fix it", status, since: "2026-12-02T10:00:00Z" });
  const doc = { status: "running", lead_wt: LEAD, repo: "demo",
    proposed_squads: [p("p1", "proposed"), p("p2", "spawned"), p("p3", "dismissed"), p("p4", "proposed", "other/repo"), p("p5", "approved", "demo"), p("p6", "proposed", "-")] };
  s.db.run("UPDATE squads SET repo = 'demo', doc = ? WHERE project = 'demo' AND topic = 'sq'", [JSON.stringify(doc)]);
}

test("startCore with a proposal ref files it on the request, by the board or mcp:*; each refusal names why, nothing is filed", () => {
  const s = seed();
  proposals(s);
  const count = () => (s.db.query("SELECT COUNT(*) AS n FROM requests WHERE kind = 'squad-start'").get() as Row).n;
  const start = (proposal: unknown, text = "Fix it", via = "board") => s.tx(() => startCore(s, { project: "demo", text, proposal }, via));
  const st = (proposal: unknown, via = "board") => refusal(() => startCore(s, { project: "demo", text: `brief ${count()}`, proposal }, via));
  const r = start({ topic: "sq", id: "p1" });
  expect(JSON.parse(String(req(s, Number(r.id)).payload))).toMatchObject({ framing: "Fix it", proposal: { topic: "sq", id: "p1" }, by: "board" });
  const m = start({ topic: "sq", id: "p5" }, "via mcp", VIA);   // `approved` is still open; a bare `demo` repo is this project's
  expect(JSON.parse(String(req(s, Number(m.id)).payload))).toMatchObject({ proposal: { topic: "sq", id: "p5" }, by: VIA });
  const before = count();
  expect(st({ topic: "sq", id: "p1" })).toEqual({ status: 409, message: "already starting proposal p1" });
  expect(st({ topic: "sq", id: "p1" }, VIA)).toEqual({ status: 409, message: "already starting proposal p1" });
  expect(st({ topic: "sq", id: "nope" })).toEqual({ status: 409, message: "squad sq has no proposal nope in demo" });
  expect(st({ topic: "other", id: "p1" })).toEqual({ status: 409, message: "squad other has no proposal p1 in demo" });
  expect(st({ topic: "sq", id: "p2" })).toEqual({ status: 409, message: "proposal p2 is already spawned" });
  expect(st({ topic: "sq", id: "p3" })).toEqual({ status: 409, message: "proposal p3 is already dismissed" });
  expect(st({ topic: "sq", id: "p4" })).toEqual({ status: 409, message: "proposal p4 is for another repo (other/repo): start it from a terminal" });
  s.requestAny("proposal-dismiss", { id: "p6", why: "no" }, { project: "demo", squad: "sq", by: "board" });
  expect(st({ topic: "sq", id: "p6" })).toEqual({ status: 409, message: "proposal p6 is being dismissed" });
  // A closed squad has no proposals the board can start.
  s.db.run("UPDATE squads SET status = 'closed' WHERE project = 'demo' AND topic = 'sq'");
  expect(st({ topic: "sq", id: "p6" })).toEqual({ status: 409, message: "squad sq has no proposal p6 in demo" });
  expect(count()).toBe(before);
});

test("startFields: a proposal ref is {topic, id}; any other shape is a 400 on the board and over MCP", () => {
  for (const via of ["board", VIA]) {
    for (const bad of ["p1", [], {}, { topic: "sq" }, { id: "p1" }, { topic: "../x", id: "p1" }, { topic: "sq", id: "" }, { topic: "sq", id: 3 }, { topic: "sq", id: "x".repeat(201) }]) {
      expect(refusal(() => startFields({ project: "demo", text: "x", proposal: bad }, via)))
        .toEqual({ status: 400, message: "proposal needs the proposing squad's topic, or \"\" for the project's own proposal, and the proposal's id" });
    }
    expect(startFields({ project: "demo", text: "x", proposal: { topic: "sq", id: "p1", extra: 1 } }, via).proposal).toEqual({ topic: "sq", id: "p1" });
    expect(startFields({ project: "demo", text: "x", proposal: null }, via)).not.toHaveProperty("proposal");
  }
});

// squad-proposal-handoff U10: the project's own proposal (an MCP client's), ref {topic: "", id}.
test("startFields: the empty-topic ref passes on the board; over MCP it is refused, so only the board's Start box starts it", () => {
  expect(startFields({ project: "demo", text: "x", proposal: { topic: "", id: "c1" } }, "board").proposal).toEqual({ topic: "", id: "c1" });
  expect(refusal(() => startFields({ project: "demo", text: "x", proposal: { topic: "", id: "c1" } }, VIA)))
    .toEqual({ status: 403, message: "proposal c1 is the project's own proposal: only the board's Start box starts it" });
});

test("startCore with a project-level ref: filed when open; unknown, spawned, dismissed, withdrawn, starting or being dismissed is refused; no message", () => {
  const s = seed();
  for (const f of ["one", "two", "three", "four"]) fileProjectProposal(s, "demo", { framing: f }, "mcp:hermes");
  startProjectProposal(s, "demo", "c2", "taken");
  dismissProjectProposal(s, "demo", "c3", "no");
  fileProjectProposal(s, "demo", { framing: "Linear ticket PRD-5", slug: "prd-5" }, "linear");
  withdrawProjectProposal(s, "demo", "c5", "PRD-5 is gone");
  const count = () => (s.db.query("SELECT COUNT(*) AS n FROM requests WHERE kind = 'squad-start'").get() as Row).n;
  const st = (id: string) => refusal(() => startCore(s, { project: "demo", text: `brief ${count()}`, proposal: { topic: "", id } }, "board"));
  const r = s.tx(() => startCore(s, { project: "demo", text: "one", proposal: { topic: "", id: "c1" } }, "board"));
  expect(JSON.parse(String(req(s, Number(r.id)).payload))).toMatchObject({ framing: "one", proposal: { topic: "", id: "c1" }, by: "board" });
  const before = count();
  expect(st("c1")).toEqual({ status: 409, message: "already starting proposal c1" });
  expect(st("c2")).toEqual({ status: 409, message: "proposal c2 is already spawned" });
  expect(st("c3")).toEqual({ status: 409, message: "proposal c3 is already dismissed" });
  expect(st("c5")).toEqual({ status: 409, message: "proposal c5 is already withdrawn" });
  expect(st("c9")).toEqual({ status: 409, message: "demo has no project proposal c9" });
  s.requestAny("proposal-dismiss", { id: "c4", why: "no" }, { project: "demo", squad: "", by: "board" });
  expect(st("c4")).toEqual({ status: 409, message: "proposal c4 is being dismissed" });
  expect(count()).toBe(before);
  expect(s.db.query("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: 0 });
});

test("sameRepo: home_repo, the label or the squad's repo, without path: or a trailing /; - is the squad's; empty is none", () => {
  const o = { home: "path:/src/demo", label: "demo", squadRepo: "path:/src/sq/" };
  expect(["/src/demo", "path:/src/demo/", "demo", "/src/sq", "-"].map((r) => sameRepo(r, o))).toEqual([true, true, true, true, true]);
  expect(["other/repo", "", null, undefined, 3, "/src"].map((r) => sameRepo(r, o))).toEqual([false, false, false, false, false, false]);
  expect(sameRepo("-", { label: "demo" })).toBe(false);
});

test("a bare /login is refused with the repair and nothing is filed; a message that mentions it is sent", () => {
  const s = seed();
  const chat = (text: string) => chatCore(s, { project: "demo", topic: "sq", wt: BUILDER, text }, "board");
  const filed = () => (s.db.query("SELECT COUNT(*) AS n FROM requests WHERE kind = 'chat'").get() as Row).n;
  for (const text of ["/login", "  /LOGIN \n"]) {
    const r = refusal(() => chat(text));
    expect(r.status).toBe(409);
    expect(r.message).toContain("`ds account login system`");
  }
  expect(filed()).toBe(0);
  chat("how do I use /login");
  expect(filed()).toBe(1);
  s.db.run("INSERT INTO episodes (project, subject, kind, squad, started_at, episode_key, state, source, observed_at) VALUES ('demo', ?, 'limited', 'sq', 1, 'claude/work|x', 'login', 'loop', 1)", [BUILDER]);
  expect(refusal(() => chat("/login")).message).toContain("`ds account login work`");
  s.db.run("UPDATE episodes SET state = 'keychain' WHERE subject = ?", [BUILDER]);
  const kc = refusal(() => chat("/login")).message;
  expect(kc).toContain("cannot reach the Mac's login keychain");
  expect(kc).not.toContain("ds account login");
});
