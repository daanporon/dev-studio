// mcp-tools.test.ts — hermes-dev-studio-mcp U3 (KTD5, KTD7): the nine MCP tools and the JSON-RPC handler, in
// process on a fixture state (tests/loop/mcp-fixture.ts). The reads come from the board's code, the writes file
// the board's requests with via mcp:<client>, a read-only client gets only the reads, and agent text is redacted.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Row, Store } from "../../bin/loop/core/store.ts";
import { askTarget, askText } from "../../bin/loop/messages/asked.ts";
import { askCore } from "../../bin/board/operator-writes.ts";
import { dismissProjectProposal, fileProjectProposal, projectProposal, startProjectProposal } from "../../bin/loop/squad/project-proposals.ts";
import { reply } from "../../bin/loop/messages/messages.ts";
import { callTool, listTools, TOOLS } from "../../bin/mcp/tools.ts";
import { handle, INTERNAL_ERROR, INVALID_PARAMS, INVALID_REQUEST, METHOD_NOT_FOUND, VERSIONS } from "../../bin/mcp/protocol.ts";
import { BUILDER, LEAD, SECRET, SINCE, STUDIO, THINKER, cleanTemps, fixture } from "./mcp-fixture.ts";

const stores: Store[] = [];
afterEach(() => { for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } } cleanTemps(); });
function fx() { const f = fixture(); stores.push(f.s); return f; }
const VIA = "mcp:hermes";
const call = (root: string, name: string, args: Record<string, unknown> = {}, readOnly = false) => callTool(name, args, { via: VIA, readOnly, root }) as any;
const req = (s: Store, id: number) => s.db.query("SELECT * FROM requests WHERE id = ?").get(id) as Row;

describe("mcp tools", () => {
  test("tools/list: nine tools for a full client, the four reads for a read-only one", () => {
    expect(listTools(false).map((t) => t.name)).toEqual(["overview", "questions", "squad", "answer", "chat", "start_squad", "propose_squad", "ask", "asked"]);
    expect(listTools(true).map((t) => t.name)).toEqual(["overview", "questions", "squad", "asked"]);
    for (const t of listTools(false)) expect(t.inputSchema.type).toBe("object");
    // The write tools tell the client to relay only the operator's words.
    expect(TOOLS.find((t) => t.name === "propose_squad")!.description).toContain("your own suggestion, which waits on the board for the operator");
    for (const t of TOOLS.filter((x) => x.write && x.name !== "propose_squad")) expect(t.description).toContain("Relay only what the operator told you in their own words");
  });

  test("overview: projects, squads with units left and questions, questions open in total", () => {
    const { root } = fx();
    const r = call(root, "overview");
    expect(r.isError).toBeUndefined();
    expect(r.content[0].text).toBe(JSON.stringify(r.structuredContent));
    const o = r.structuredContent;
    expect(o.projects.map((p: any) => p.project)).toEqual(["demo", "other"]);
    expect(o.projects[0].squads).toEqual([expect.objectContaining({ squad: "sq", units_left: 1, units_total: 2, questions: 2 })]);
    expect(o.questions_open).toBe(2);
    expect(call(root, "overview", { project: "other" }).structuredContent.projects).toEqual([expect.objectContaining({ project: "other", squads: [] })]);
    expect(call(root, "overview", { project: "nope" })).toMatchObject({ isError: true });
  });

  test("questions: the open questions, redacted, and a safety-check prompt is not answerable", () => {
    const { root } = fx();
    const qs = call(root, "questions", { project: "demo" }).structuredContent.questions;
    const plan = qs.find((q: any) => q.id === "plan-x"), perm = qs.find((q: any) => q.id === "perm-1");
    expect(plan).toMatchObject({ project: "demo", squad: "sq", kind: "blocking", title: "Approve plan x?", recommendation: "approved", since: SINCE, answerable: true });
    expect(plan.options).toEqual(["approved", "changes"]);
    expect(plan.question).not.toContain(SECRET);
    expect(perm).toMatchObject({ answerable: false });
    expect(call(root, "questions", { squad: "sq" })).toMatchObject({ isError: true }); // squad needs project
    expect(call(root, "questions", { project: "other" }).structuredContent.questions).toEqual([]);
  });

  test("questions: a spend card carries its unit's facts, and another question none", () => {
    const { s, root } = fx();
    s.upsert("units", { project: "demo", squad: "sq", slug: "u-spend" }, { status: "dispatched", observed_at: 1, updated_at: 1 });
    const doc = { id: "sweep-unit-stop.sq.u-spend-1", asker: "sweep", title: "sq: Builder paused for spend", question: "The loop paused it.", since: SINCE, kind: "runaway_pause", squad: "sq", unit: "u-spend", suffix: "u-spend", options: ["Resume", "Keep paused"] };
    s.db.query("INSERT INTO observed_alerts (project, id, doc, observed_at) VALUES ('demo', ?, ?, 1)").run(doc.id, JSON.stringify(doc));
    mkdirSync(join(root, "demo", "journals"), { recursive: true });
    const step = "parsed half the file" + " and a row".repeat(25);
    writeFileSync(join(root, "demo", "journals", "sq-builder-u-spend.md"), `- ${new Date().toISOString()} [decision] ${step}\n`);
    const qs = call(root, "questions", { project: "demo" }).structuredContent.questions;
    const card = qs.find((q: any) => q.id === doc.id);
    expect(card.facts).toContain("PR: no PR yet");
    expect(card.facts).toContain(`Last step in full: ${step}`);
    expect(qs.find((q: any) => q.id === "plan-x").facts).toBeUndefined();
  });

  test("squad: units, open questions and the last messages, bodies redacted", () => {
    const { root } = fx();
    const sq = call(root, "squad", { project: "demo", squad: "sq" }).structuredContent;
    expect(sq.units.map((u: any) => [u.slug, u.tier])).toEqual([["u1-core", "hard"], ["u2-front", "std"]]);
    expect(sq.questions.map((q: any) => q.id).sort()).toEqual(["perm-1", "plan-x"]);
    expect(sq.messages).toHaveLength(1);
    expect(sq.messages[0]).toMatchObject({ from: "builder-a", subject: "status" });
    expect(sq.messages[0].body).toContain("pushed with");
    expect(sq.messages[0].body).not.toContain(SECRET);
    expect(call(root, "squad", { project: "demo", squad: "nope" })).toMatchObject({ isError: true, content: [{ text: "no squad demo/nope" }] });
  });

  test("answer: closes the question as mcp:hermes and files the board's answer request", () => {
    const { root, s } = fx();
    const r = call(root, "answer", { project: "demo", squad: "sq", id: "plan-x", answer: "approved", since: SINCE }).structuredContent;
    expect(r).toMatchObject({ ok: true, via: VIA });
    expect(req(s, r.request)).toMatchObject({ kind: "answer", squad: "sq", member: LEAD, requested_by: VIA });
    expect(s.db.query("SELECT status, answered_via FROM questions WHERE id = 'plan-x' ORDER BY seq DESC LIMIT 1").get()).toEqual({ status: "answered", answered_via: VIA });
    // Answered once: the second is a refusal, as on the board.
    expect(call(root, "answer", { project: "demo", squad: "sq", id: "plan-x", answer: "again" })).toMatchObject({ isError: true });
    // A safety-check prompt is answered on the board or in the terminal only.
    expect(call(root, "answer", { project: "demo", squad: "sq", id: "perm-1", answer: "Yes" }))
      .toMatchObject({ isError: true, content: [{ text: "a permission prompt is answered on the board or in the terminal" }] });
  });

  test("answer: a reset card's Use now that cannot run is a refusal, and files nothing", () => {
    const { root, s } = fx();
    const useBy = Math.floor(Date.now() / 1000) + 20 * 3600;
    const resets = (usable_now: boolean) => s.upsert("observed_accounts", { agent: "claude", account: "acc1" },
      { resets: JSON.stringify({ state: "reported", grants: [{ id: "g1", label: "monthly", left: 1, total: 1, use_by: useBy, refills: ["weekly"], usable_now }] }), observed_at: useBy });
    s.upsert("observed_alerts", { project: "demo", id: "reset-1" }, { doc: JSON.stringify({ id: "reset-1", reset: { agent: "claude", account: "acc1", grant: "g1", use_by: useBy } }), observed_at: useBy });
    const use = () => call(root, "answer", { project: "demo", squad: "_studio", id: "reset-1", answer: "Use now" });
    resets(false);
    expect(use()).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("free reset not used: ") }] });
    expect(s.db.query("SELECT count(*) AS n FROM requests WHERE kind = 'dismiss'").get()).toEqual({ n: 0 });
    resets(true);
    expect(use().structuredContent).toMatchObject({ ok: true, via: VIA });
  });

  test("chat: to the Studio, a Lead and a Thinker, as the board's chat request", () => {
    const { root, s } = fx();
    const to = (squad: string, role: string) => req(s, call(root, "chat", { project: "demo", squad, role, text: "hello" }).structuredContent.request);
    expect(to("_studio", "studio")).toMatchObject({ kind: "chat", squad: "_studio", member: STUDIO, requested_by: VIA });
    expect(to("sq", "lead")).toMatchObject({ kind: "chat", member: LEAD });
    const th = to("sq", "thinker");
    expect(th).toMatchObject({ member: THINKER });
    expect(JSON.parse(String(th.payload))).toEqual({ text: "hello", via: VIA });
    expect(call(root, "chat", { project: "demo", squad: "sq", role: "builder", text: "x" })).toMatchObject({ isError: true });
    expect(call(root, "chat", { project: "demo", squad: "_studio", role: "lead", text: "x" })).toMatchObject({ isError: true });
    expect(call(root, "chat", { project: "other", squad: "_studio", role: "studio", text: "x" })).toMatchObject({ isError: true });
    expect(BUILDER).toBeTruthy();
    // Add to turn (message-delivery-status-mismatch U1): live true files it; a non-boolean is refused.
    const live = call(root, "chat", { project: "demo", squad: "sq", role: "lead", text: "and this", live: true });
    expect(JSON.parse(String(req(s, live.structuredContent.request).payload))).toEqual({ text: "and this", via: VIA, live: true });
    expect(call(root, "chat", { project: "demo", squad: "sq", role: "lead", text: "x", live: "yes" })).toMatchObject({ isError: true });
  });

  test("start_squad: a squad-start request by mcp:hermes that overview lists as starting; lfg refused", () => {
    const { root, s } = fx();
    const r = call(root, "start_squad", { project: "demo", text: "make the thing", slug: "thing" }).structuredContent;
    expect(r).toMatchObject({ ok: true, status: "starting", by: VIA });
    const row = req(s, r.request);
    expect(row).toMatchObject({ kind: "squad-start", project: "demo", requested_by: VIA });
    expect(JSON.parse(String(row.payload))).toMatchObject({ framing: "make the thing", slug: "thing", by: VIA });
    expect(call(root, "overview", { project: "demo" }).structuredContent.projects[0].starting)
      .toEqual([{ request: r.request, slug: "thing", by: VIA, since: expect.any(Number) }]);
    // Same brief again, lfg and a backend are refused.
    expect(call(root, "start_squad", { project: "demo", text: "make the thing" })).toMatchObject({ isError: true, content: [{ text: "already starting a squad with this brief" }] });
    expect(call(root, "start_squad", { project: "demo", text: "other", autonomy: "lfg" }))
      .toMatchObject({ isError: true, content: [{ text: "an lfg squad (no plan approval) can only be started on the board" }] });
  });

  test("squad lists open proposals; start_squad with one files the ref; one the squad does not hold is refused, naming it", () => {
    const { root, s } = fx();
    expect(call(root, "start_squad", { project: "demo", text: "fix it", proposal: { topic: "sq", id: "p1" } }))
      .toMatchObject({ isError: true, content: [{ text: "squad sq has no proposal p1 in demo" }] });
    const doc = { status: "running", proposed_squads: [{ id: "p1", topic: "fix-it", repo: "demo", framing: "fix it", status: "proposed" }] };
    s.db.run("UPDATE squads SET doc = ?, status = 'running' WHERE project = 'demo' AND topic = 'sq'", [JSON.stringify(doc)]);
    expect(call(root, "squad", { project: "demo", squad: "sq" }).structuredContent.proposals).toEqual([{ id: "p1", topic: "fix-it" }]);
    const r = call(root, "start_squad", { project: "demo", text: "fix it", proposal: { topic: "sq", id: "p1" } }).structuredContent;
    expect(JSON.parse(String(req(s, r.request).payload))).toMatchObject({ proposal: { topic: "sq", id: "p1" }, by: VIA });
  });

  test("propose_squad files a proposal from mcp:hermes and starts nothing; a bad field is a refusal", () => {
    const { root, s } = fx();
    const r = call(root, "propose_squad", { project: "demo", text: "tidy the logs", slug: "tidy-logs", start: "fix" });
    expect(r.structuredContent).toEqual({ ok: true, id: "c1", status: "proposed", note: "nothing starts until the operator presses Start on the board" });
    expect(projectProposal(s.db, "demo", "c1")).toMatchObject({ from: VIA, slug: "tidy-logs", framing: "tidy the logs", type: "feature", start: "fix", autonomy: "checkpoints", status: "proposed" });
    expect(s.db.query("SELECT COUNT(*) AS n FROM requests").get()).toEqual({ n: 0 });
    for (const [args, why] of [[{ project: "nope", text: "x" }, "no project nope"], [{ project: "demo", text: "  " }, "empty"],
      [{ project: "demo", text: "x", slug: "Not A Slug" }, "Not A Slug"], [{ project: "demo", text: "x", type: "chore" }, "type must be one of"],
      [{ project: "demo", text: "x", type: "testing", start: "fix" }, "a testing squad has no start"],
      [{ project: "demo", text: "x", slug: "sq" }, "squad sq already exists in demo; pick another name, or leave it blank"]] as const) {
      const bad = call(root, "propose_squad", args);
      expect(bad.isError).toBe(true);
      expect(bad.content[0].text).toContain(why);
    }
    // A project-level proposal is started on the board only.
    expect(call(root, "start_squad", { project: "demo", text: "tidy the logs", proposal: { topic: "", id: "c1" } })).toMatchObject({ isError: true });
    expect(s.db.query("SELECT COUNT(*) AS n FROM project_proposals").get()).toEqual({ n: 1 });
  });

  test("overview lists the client's own proposals: open ones however old, started and dismissed ones for 7 days", () => {
    const { root, s } = fx();
    const mine = (args: Record<string, unknown>) => call(root, "propose_squad", { project: "demo", ...args }).structuredContent.id as string;
    const listed = (via = VIA) => (callTool("overview", {}, { via, readOnly: false, root }) as any).structuredContent.projects
      .map((p: any) => [p.project, p.proposals]);
    const a = mine({ text: "one", slug: "one" }), b = mine({ text: "two" }), old = mine({ text: "three" });
    fileProjectProposal(s, "demo", { framing: "theirs" }, "mcp:other");
    s.db.run("UPDATE project_proposals SET created_at = 1, updated_at = 1 WHERE id = ?", [old]);
    const open = (id: string, slug: string | null) => ({ id, slug, status: "proposed", spawned_as: null, why: null });
    expect(listed()).toEqual([["demo", [open(a, "one"), open(b, null), open(old, null)]], ["other", []]]);
    startProjectProposal(s, "demo", a, "one-squad");
    dismissProjectProposal(s, "demo", b, "not this week");
    expect(listed()[0][1]).toEqual([{ id: a, slug: "one", status: "spawned", spawned_as: "one-squad", why: null },
      { id: b, slug: null, status: "dismissed", spawned_as: null, why: "not this week" }, open(old, null)]);
    expect(listed("mcp:other")[0][1]).toEqual([expect.objectContaining({ status: "proposed" })]);
    expect(listed("mcp:other")[0][1]).toHaveLength(1);
    // Eight days after the operator acted, only the open one is left.
    s.db.run("UPDATE project_proposals SET updated_at = updated_at - ? WHERE id IN (?, ?)", [8 * 86400, a, b]);
    expect(listed()[0][1]).toEqual([open(old, null)]);
  });

  test("a read-only client is refused every write tool", () => {
    const { root, s } = fx();
    for (const [name, args] of [["answer", { project: "demo", squad: "sq", id: "plan-x", answer: "ok" }], ["chat", { project: "demo", squad: "sq", role: "lead", text: "x" }],
      ["start_squad", { project: "demo", text: "x" }], ["propose_squad", { project: "demo", text: "x" }], ["ask", { project: "demo", squad: "sq", text: "x" }]] as const)
      expect(call(root, name, args, true)).toMatchObject({ isError: true, content: [{ text: "this client is read-only: it can't answer, chat, ask, or start or propose a squad" }] });
    expect(s.db.query("SELECT COUNT(*) AS n FROM requests").get()).toEqual({ n: 0 });
    expect(s.db.query("SELECT COUNT(*) AS n FROM project_proposals").get()).toEqual({ n: 0 });
    expect(s.db.query("SELECT COUNT(*) AS n FROM messages WHERE kind = 'question'").get()).toEqual({ n: 0 });
    expect(call(root, "overview", {}, true).isError).toBeUndefined();
  });

  test("ask and asked take the running, adopted Studio as squad _studio", () => {
    const { s, root } = fx();
    s.upsert("projects", { label: "demo" }, { studio_wt: STUDIO, observed_at: 1 });
    s.db.run("UPDATE members SET handle = 'term_studio', status = 'running' WHERE squad = '_studio'");
    const a = call(root, "ask", { project: "demo", squad: "_studio", text: "what is next?" }).structuredContent;
    expect(a).toMatchObject({ ok: true, to: "_studio/studio" });
    expect(call(root, "asked", { squad: "_studio" }).structuredContent).toMatchObject({ asked: [{ id: a.id, squad: "_studio", to: "studio", state: "waiting" }] });
  });

  test("ask and asked: a question to the Thinker by mcp:hermes, its answer read later and marked seen", () => {
    const { root, s } = fx();
    const th = { project: "demo", squad: "sq", role: "thinker", suffix: "", member: THINKER };
    const a = call(root, "ask", { project: "demo", squad: "sq", text: "why X?" }).structuredContent;
    expect(a).toMatchObject({ ok: true, to: "sq/thinker", via: VIA });
    expect(Number.isInteger(a.id)).toBe(true);
    expect(s.get("messages", { id: a.id })).toMatchObject({ kind: "question", from_role: "operator", to_role: "thinker", body: "why X?" });
    expect((s.db.query("SELECT payload FROM events WHERE kind = 'message_sent' ORDER BY id DESC LIMIT 1").get() as Row).payload).toContain(`"via":"${VIA}"`);
    expect(call(root, "asked", { project: "demo" }).structuredContent).toMatchObject({ asked: [{ id: a.id, state: "waiting", answers: [] }], older: null, new_answers: 0 });
    reply(s, th, a.id, `because Z ${SECRET}`);
    // A read-only client reads the answer and leaves it unseen.
    const ro = call(root, "asked", { state: "new" }, true).structuredContent;
    expect(ro).toMatchObject({ new_answers: 1, asked: [{ id: a.id, state: "new", seen: false }] });
    expect(ro.asked[0].answers[0].body).toContain("because Z");
    expect(ro.asked[0].answers[0].body).not.toContain(SECRET);
    expect(call(root, "asked", {}, true).structuredContent.new_answers).toBe(1);
    // A client that may write marks it seen: the page keeps its new mark, the count drops.
    expect(call(root, "asked", { state: "new" }).structuredContent).toMatchObject({ new_answers: 0, asked: [{ id: a.id, state: "new" }] });
    expect(call(root, "asked", {}).structuredContent).toMatchObject({ new_answers: 0, asked: [{ id: a.id, state: "answered", seen: true }] });
    expect(call(root, "asked", { state: "bogus" })).toMatchObject({ isError: true });
    expect(call(root, "asked", { before: "x" })).toMatchObject({ isError: true });
  });

  test("ask with follow_up goes to the thread's member through the board's resolver, and its refusals read as on the board (U6)", () => {
    const { root, s } = fx();
    const th = { project: "demo", squad: "sq", role: "thinker", suffix: "", member: THINKER };
    const q = call(root, "ask", { project: "demo", squad: "sq", text: "why X?" }).structuredContent.id;
    const early = call(root, "ask", { follow_up: q, text: "and then?" });
    expect(early).toMatchObject({ isError: true });
    expect(early.content[0].text).toContain(`#${q}`);
    const a = (reply(s, th, q, "because Z") as any).message.id;
    const r = call(root, "ask", { follow_up: a, text: "yes, do that" });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toEqual({ ok: true, id: expect.any(Number), to: "sq/thinker", via: VIA });
    const f = r.structuredContent.id;
    expect(s.db.query("SELECT reply_to, to_role, body FROM messages WHERE id = ?").get(f)).toMatchObject({ reply_to: a, to_role: "thinker" });
    expect((s.db.query("SELECT body FROM messages WHERE id = ?").get(f) as Row).body).toContain(`--- earlier in this thread: #${q} / #${a} ---`);
    expect((s.db.query("SELECT payload FROM events WHERE kind = 'message_sent' ORDER BY id DESC LIMIT 1").get() as Row).payload).toContain('"via":"mcp:hermes"');
    // a project or squad that differs from the thread's is refused; one that matches is fine
    expect(call(root, "ask", { follow_up: a, project: "demo", squad: "other", text: "x" })).toMatchObject({ isError: true });
    expect(call(root, "ask", { follow_up: a, project: "demo", squad: "sq", text: "again" }).isError).toBe(true); // a is no longer the newest... it waits on f
    expect(call(root, "ask", { follow_up: 0, text: "x" })).toMatchObject({ isError: true });
    expect(call(root, "ask", { text: "x" })).toMatchObject({ isError: true });
    expect(listTools(false).find((t) => t.name === "ask")!.inputSchema.required).toEqual(["text"]);
  });

  test("asked: a follow-up's answer makes its card new, and a client that may write marks it seen (U5)", () => {
    const { root, s } = fx();
    const th = { project: "demo", squad: "sq", role: "thinker", suffix: "", member: THINKER };
    const q = call(root, "ask", { project: "demo", squad: "sq", text: "why X?" }).structuredContent.id;
    const a = (reply(s, th, q, "because Z") as any).message.id;
    call(root, "asked", {});   // seen
    const f = Number(askCore(s, { follow_up: a, text: "and then?" }, VIA).id);
    const b = (reply(s, th, f, "then Y") as any).message.id;
    const ro = call(root, "asked", {}, true).structuredContent;
    expect(ro).toMatchObject({ new_answers: 1, asked: [{ id: q, state: "new", answers: [{ id: a, seen: true }], follow_ups: [{ id: f, text: "and then?", answers: [{ id: b, seen: false }] }] }] });
    expect(call(root, "asked", {}).structuredContent.new_answers).toBe(0);
    expect(s.get("messages", { id: b })?.read_at).not.toBeNull();
    expect(call(root, "asked", {}).structuredContent.asked[0]).toMatchObject({ state: "answered", follow_ups: [{ state: "answered" }] });
  });

  test("ask: a long text and an unknown member are refused as the board refuses them", () => {
    const { root, s } = fx();
    const long = call(root, "ask", { project: "demo", squad: "sq", text: "x".repeat(4001) });
    expect(long.isError).toBe(true);
    expect(long.content[0].text).toBe(askText("x".repeat(4001)).error);
    const gone = call(root, "ask", { project: "demo", squad: "sq", role: "reviewer", text: "hi" });
    expect(gone.isError).toBe(true);
    expect(gone.content[0].text).toBe((askTarget(s, "demo", "sq", "reviewer") as { error: string }).error);
    expect(call(root, "ask", { project: "demo", squad: "sq", text: "" })).toMatchObject({ isError: true });
    expect(s.db.query("SELECT COUNT(*) AS n FROM messages WHERE kind = 'question'").get()).toEqual({ n: 0 });
  });
});

describe("mcp protocol", () => {
  const ctx = (root: string, readOnly = false) => ({ via: VIA, readOnly, root });
  test("initialize negotiates the version: both known ones, else the newest", () => {
    const { root } = fx();
    for (const v of VERSIONS)
      expect(handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: v } }, ctx(root))?.result).toMatchObject({ protocolVersion: v, capabilities: { tools: {} } });
    expect((handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } }, ctx(root))?.result as any).protocolVersion).toBe(VERSIONS[0]);
  });
  test("notifications get no reply; errors carry the JSON-RPC codes", () => {
    const { root } = fx();
    expect(handle({ jsonrpc: "2.0", method: "notifications/initialized" }, ctx(root))).toBeNull();
    expect(handle({ jsonrpc: "2.0", id: 2, method: "ping" }, ctx(root))).toEqual({ jsonrpc: "2.0", id: 2, result: {} });
    expect(handle({ jsonrpc: "2.0", id: 3, method: "resources/list" }, ctx(root))?.error?.code).toBe(METHOD_NOT_FOUND);
    expect(handle([{ jsonrpc: "2.0", id: 4, method: "ping" }], ctx(root))?.error?.code).toBe(INVALID_REQUEST);
    expect(handle({ id: 5, method: "ping" }, ctx(root))?.error?.code).toBe(INVALID_REQUEST);
    for (const params of [{ name: "nope" }, { name: "squad", arguments: { project: "demo" } }, { name: "overview", arguments: { project: 3 } }, { name: "overview", arguments: { extra: "x" } }, { name: "overview", arguments: [] }])
      expect(handle({ jsonrpc: "2.0", id: 6, method: "tools/call", params }, ctx(root))?.error?.code).toBe(INVALID_PARAMS);
  });
  test("an unexpected throw is -32603 and reaches onUnexpected", () => {
    // loop.db is a directory: opening it throws something that is not a refusal.
    const root = mkdtempSync(join(tmpdir(), "zzmcpbad-"));
    mkdirSync(join(root, "loop.db"));
    const seen: unknown[] = [];
    try {
      const r = handle({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "overview", arguments: {} } },
        { via: VIA, readOnly: false, root, onUnexpected: (e) => seen.push(e) });
      expect(r).toEqual({ jsonrpc: "2.0", id: 7, error: { code: INTERNAL_ERROR, message: "internal error" } });
      expect(seen).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
