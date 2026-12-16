// Agents' mail as bubbles in the chat: GET api/chat's `mail` (chatJson over loop.db) and the bubbles the page draws.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chatJson, messagesJson } from "../../bin/board/board-data.ts";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { mount } from "./board-mount";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

const T0 = 1_800_000_000;
const LEAD = "wt-lead", THINKER = "wt-thinker", B1 = "wt-b1", B2 = "wt-b2";
function seed(turns: unknown[] = [{ role: "assistant", text: "first", at: T0 }], source = "transcript") {
  const d = mkdtempSync(join(tmpdir(), "zzchatmail-")); temps.push(d);
  const s = open(d); stores.push(s);
  for (const [wt, role, suffix] of [[LEAD, "lead", ""], [THINKER, "thinker", ""], [B1, "builder", "u1-a"], [B2, "builder", "u2-b"]])
    s.db.run("INSERT INTO members (project, squad, wt, role, suffix, agent, status, observed_at, updated_at) VALUES ('demo', 'sq', ?, ?, ?, 'claude', 'running', 1, 1)", [wt, role, suffix]);
  for (const wt of [LEAD, THINKER, B1, B2])
    s.db.run("INSERT INTO observed_chat (project, wt, agent, source, turns, updated_at) VALUES ('demo', ?, 'claude', ?, ?, 1)", [wt, source, JSON.stringify(turns)]);
  let n = 0;
  const mail = (from: string, to: string, at: number, over: Record<string, unknown> = {}) => {
    const split = (v: string) => { const [role, ...rest] = v.split("-"); return { role, suffix: rest.join("-") }; };
    const f = split(from), t = split(to);
    const cols: Record<string, any> = { key: "k" + ++n, project: "demo", squad: "sq", to_role: t.role, to_suffix: t.suffix, from_project: "demo", from_squad: "sq",
      from_role: f.role, from_suffix: f.suffix || null, subject: "subject " + n, body: "body " + n, sent_at: at, ...over };
    const k = Object.keys(cols);
    return Number(s.db.run(`INSERT INTO messages (${k.join(", ")}) VALUES (${k.map(() => "?").join(", ")})`, k.map((x) => cols[x])).lastInsertRowid);
  };
  const chat = (wt = LEAD) => (chatJson({ project: "demo", topic: "sq", wt }, d) as any).mail as any[];
  return { d, s, mail, chat };
}

describe("GET api/chat mail", () => {
  test("in and out both show, also for a sender with a NULL suffix and for a Builder with a suffix; another Builder's mail does not", () => {
    const { mail, chat } = seed();
    const a = mail("thinker", "lead", T0 + 1), b = mail("lead", "thinker", T0 + 2), c = mail("builder-u1-a", "lead", T0 + 3);
    const e = mail("lead", "builder-u1-a", T0 + 4);
    mail("thinker", "builder-u2-b", T0 + 5);
    expect(chat().map((x) => [x.id, x.out, x.role, x.suffix])).toEqual([[a, false, "thinker", ""], [b, true, "thinker", ""], [c, false, "builder", "u1-a"], [e, true, "builder", "u1-a"]]);
    expect(chat(B1).map((x) => [x.id, x.out, x.role])).toEqual([[c, true, "lead"], [e, false, "lead"]]);
  });

  test("a mail older than the oldest timed turn does not show; with more than 40, the newest 40 do, oldest first", () => {
    const { mail, chat } = seed([{ role: "marker", text: "new session", at: T0 - 500 }, { role: "assistant", text: "first", at: T0 }]);
    mail("thinker", "lead", T0 - 1);
    expect(chat()).toEqual([]);
    const ids = Array.from({ length: 45 }, (_, k) => mail("thinker", "lead", T0 + k));
    expect(chat().map((x) => x.id)).toEqual(ids.slice(5));
  });

  test("no timed turn, or a live-screen chat: no mail", () => {
    for (const x of [seed([]), seed([{ role: "assistant", text: "untimed" }]), seed([{ role: "screen", text: "$", at: T0 }], "screen")]) {
      x.mail("thinker", "lead", T0 + 1);
      expect(x.chat()).toEqual([]);
    }
  });

  test("mail from or to the operator is left out; the loop's is marked and keeps its subject", () => {
    const { mail, chat } = seed();
    mail("operator", "lead", T0 + 1, { from_project: null, from_squad: null });
    mail("lead", "operator", T0 + 2);
    const l = mail("loop", "lead", T0 + 3, { from_project: null, from_squad: null, subject: "review threads", body: "review threads on #7" });
    expect(chat().map((x) => [x.id, x.loop, x.subject])).toEqual([[l, true, "review threads"]]);
  });

  test("mail with another squad carries that squad, in and out", () => {
    const { mail, chat } = seed();
    mail("lead", "lead", T0 + 1, { from_squad: "other-squad" });
    mail("lead", "lead", T0 + 2, { squad: "third" });
    expect(chat().map((x) => [x.out, x.squad])).toEqual([[false, "other-squad"], [true, "third"]]);
  });

  test("a subject that repeats the body's start is dropped and the run-mail line is cut off", () => {
    const { mail, chat } = seed();
    const body = "The build is green on the branch and the review found nothing that blocks a merge today";
    mail("thinker", "lead", T0 + 1, { subject: body.slice(0, 80), body });
    mail("builder-u1-a", "lead", T0 + 2, { subject: "Done", body: "[run mail · worker_done from term_x · id 9]\nMerge-ready.", kind: "run" });
    mail("thinker", "lead", T0 + 3, { subject: "Plan", body: "Something else" });
    expect(chat().map((x) => [x.subject, x.body])).toEqual([["", body], ["Done", "Merge-ready."], ["Plan", "Something else"]]);
  });

  test("a body of 6,000 characters comes back as 4,000, marked cut", () => {
    const { mail, chat } = seed();
    mail("thinker", "lead", T0 + 1, { body: "x".repeat(6000) });
    mail("thinker", "lead", T0 + 2, { body: "x".repeat(4000) });
    expect(chat().map((x) => [x.body.length, x.cut])).toEqual([[4000, true], [4000, undefined]]);
  });

  test("a secret in the subject or the body is masked, also one the 4,000 cut would split", () => {
    const { mail, chat } = seed();
    const secret = "ghp_" + "Ab1".repeat(12);
    mail("thinker", "lead", T0 + 1, { subject: "token " + secret, body: "use " + secret });
    mail("thinker", "lead", T0 + 2, { body: "x".repeat(3985) + " " + secret + " tail" });
    const out = JSON.stringify(chat());
    expect(out).not.toContain(secret);
    expect(out).not.toContain("ghp_Ab1Ab1");
  });

  test("replied: a direct reply's time in both chats, replied_at without a row, a later mail back for a question only", () => {
    const { mail, chat } = seed();
    const a = mail("thinker", "lead", T0 + 1);
    const r = mail("lead", "thinker", T0 + 20, { reply_to: a });
    const b = mail("thinker", "lead", T0 + 30, { replied_at: T0 + 35 });
    const at = (wt: string) => chat(wt).map((x) => [x.id, x.replied_at]);
    expect(at(LEAD)).toEqual([[a, T0 + 20], [r, null], [b, T0 + 35]]);
    expect(at(THINKER)).toEqual(at(LEAD));
    const plain = mail("builder-u1-a", "lead", T0 + 40);
    mail("lead", "builder-u1-a", T0 + 45);
    const q = mail("builder-u2-b", "lead", T0 + 50, { needs_reply: 1 });
    mail("lead", "builder-u2-b", T0 + 57);
    const got = new Map(chat().map((x) => [x.id, x.replied_at]));
    expect([got.get(plain), got.get(q)]).toEqual([null, T0 + 57]);
  });

  test("the state is the Inbox's, and read_at comes along", () => {
    const { d, s, mail, chat } = seed();
    mail("lead", "thinker", T0 + 4); // first by id: a later-id mail back would answer the question below
    mail("thinker", "lead", T0 + 1);
    mail("thinker", "lead", T0 + 2, { read_at: T0 + 9, needs_reply: 1 });
    mail("thinker", "lead", T0 + 3, { read_at: T0 + 9, needs_reply: 1, replied_at: T0 + 10 });
    const inbox = (messagesJson({ project: "demo", topic: "sq", wt: LEAD }, d) as any).messages.map((x: any) => [x.id, x.state]).reverse();
    expect(chat().filter((x) => !x.out).map((x) => [x.id, x.state])).toEqual(inbox.map(([id, st]: any[]) => [id, st === "answered" ? null : st]));
    expect(chat().map((x) => [x.state, x.read_at])).toEqual([["unread", null], ["waiting", T0 + 9], [null, T0 + 9], ["unread", null]]);
    s.db.run("INSERT INTO pause_members (project, squad, role, suffix, generation, state, requested_at) VALUES ('demo', 'sq', 'thinker', '', 'g1', 'paused', 1)");
    expect(chat().at(-1)).toMatchObject({ state: "held", to: "thinker" });
  });

  test("reading the chat leaves read_at and delivered_at as they were", () => {
    const { s, mail, chat } = seed();
    mail("thinker", "lead", T0 + 1);
    expect(chat().length).toBe(1);
    expect(s.db.query("SELECT read_at, delivered_at FROM messages").all()).toEqual([{ read_at: null, delivered_at: null }]);
  });

  test("a loop.db without a messages table still gives the chat", () => {
    const { d, s } = seed();
    s.db.run("PRAGMA foreign_keys = OFF");
    s.db.run("ALTER TABLE messages RENAME TO messages_gone");
    const r = chatJson({ project: "demo", topic: "sq", wt: LEAD }, d) as any;
    expect([r.turns.length, r.mail]).toEqual([1, []]);
  });
});

// ---- The page (web/board.html) in happy-dom.
const root = join(import.meta.dir, "../..");
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const now = Math.floor(Date.now() / 1000);
const board = {
  ...empty, project: "fixture", page_version: "v1", as_of: { accounts: now },
  squads: [{
    label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [],
    members: [{ role: "builder", label: "builder-u6", wt: "wt-b", state: "working" }],
    units: [{ slug: "u6", state: "working", title: "Building unit", about: null, done_text: null, check_text: null, plan: null, plan_unit: null, deps: [], dependents: [], ext_deps: [],
      builder_wt: "wt-b", builder: { model_label: "m" }, tier: "std", pr: null, held: false }],
  }],
  flow: { ...empty.flow, cards: [{ key: "fixture/sq/u6", project: "fixture", squad: "sq", slug: "u6", stage: "building", needs_you: false, ask: null, stuck: false, slow: false, group: null }] },
};
const served = (turns: any[], mail: any[]) => ({ agent: "claude", source: "transcript", working: false, updated_at: 1, sends: [], crew: [], turns, mail });
const m = (id: number, at: number, over: Record<string, any> = {}) => ({ id, at, out: false, loop: false, role: "lead", suffix: "", squad: null, to: "builder-u6",
  read_at: null, replied_at: null, state: "unread", subject: "Subject " + id, body: "Body " + id, ...over });
const wait = (ms: number) => new Promise((x) => setTimeout(x, ms));

async function openChat(turns: any[], mail: any[]) {
  const routes: Record<string, any> = { "api/chat": served(turns, mail) };
  const r = await mount(board, false, routes);
  const w = r.window, doc = w.document;
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(30); };
  const until = async (f: () => any) => { for (let i = 0; i < 200 && !f(); i++) await wait(25); if (!f()) throw new Error("page never showed it"); return f(); };
  (await until(() => doc.getElementById("flow"))).open = true;
  await click(await until(() => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === "u6")));
  await click(await until(() => doc.querySelector(".ud-chat")));
  await until(() => doc.querySelectorAll(".chat-log .chat-turn").length >= turns.length + mail.length);
  const bubble = (id: number) => doc.querySelector(`.chat-log [data-mail="${id}"]`) as any;
  const top = (id: number) => bubble(id).querySelector("button") as any;
  return { r, doc, click, until, routes, bubble, top };
}

describe("the chat's mail bubbles", () => {
  test("a mail sits between the turns around its time, a question above its answer, and splits two replies into two groups", async () => {
    const turns = [{ role: "assistant", text: "one", at: now - 100 }, { role: "assistant", text: "two", at: now - 40 }];
    const t = await openChat(turns, [m(1, now - 80, { out: true }), m(2, now - 60), m(3, now - 10)]);
    try {
      const rows = [...t.doc.querySelectorAll(".chat-log .chat-turn")].map((e: any) => e.getAttribute("data-mail") || e.querySelector(".md").textContent.trim());
      expect(rows).toEqual(["one", "1", "2", "two", "3"]);
      expect([...t.doc.querySelectorAll(".chat-turn.agent")].map((e: any) => e.hasAttribute("data-cont"))).toEqual([false, false]);
    } finally { await t.r.window.happyDOM.close(); }
  });

  test("mail on another day gets the day line, also after the last turn", async () => {
    const t = await openChat([{ role: "assistant", text: "one", at: now - 3 * 86400 }], [m(1, now)]);
    try {
      expect(t.doc.querySelectorAll(".chat-log .chat-day").length).toBe(1);
      expect(t.doc.querySelector(".chat-log .chat-day").nextElementSibling.getAttribute("data-mail")).toBe("1");
    } finally { await t.r.window.happyDOM.close(); }
  });

  test("in and out, names, the robot or the mail icon, and the state words", async () => {
    const t = await openChat([{ role: "assistant", text: "one", at: now - 100 }], [
      m(1, now - 50, { role: "thinker", state: "waiting", read_at: now - 20 }), m(2, now - 40, { out: true, state: "held", to: "lead" }),
      m(3, now - 30, { squad: "other-squad", state: null, read_at: now - 20, replied_at: now - 15 }), m(4, now - 20, { role: "worker", state: null }),
    ]);
    try {
      expect([1, 2, 3, 4].map((id) => t.bubble(id).querySelector("b").textContent)).toEqual(["Thinker", "to Lead", "Lead · other-squad", "Worker"]);
      expect([1, 2, 3, 4].map((id) => t.bubble(id).classList.contains("out"))).toEqual([false, true, false, false]);
      expect([1, 2, 3, 4].map((id) => t.bubble(id).querySelector(".chat-mst")?.textContent ?? "")).toEqual(["no answer yet", "waits until Lead resumes", "", ""]);
      const at = new Date((now - 15) * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      expect([1, 2, 3, 4].map((id) => t.bubble(id).querySelector(".chat-mrep")?.textContent ?? "")).toEqual(["", "", "replied " + at, ""]);
      expect(t.bubble(3).querySelectorAll(".chat-mrep svg").length).toBe(1);
      expect([1, 2, 3, 4].map((id) => t.bubble(id).querySelectorAll(".robot:not(.chat-mic) svg").length)).toEqual([1, 1, 1, 0]);
      expect(t.bubble(4).querySelectorAll(".chat-mic").length).toBe(1);
    } finally { await t.r.window.happyDOM.close(); }
  });

  test("closed it is one button with a plain preview; open, the body is markdown outside the button, HTML as text, a cut one says so", async () => {
    const t = await openChat([{ role: "assistant", text: "one", at: now - 100 }], [m(1, now - 50, { subject: "", body: "**bold** <img src=x onerror=alert(1)>", cut: true })]);
    try {
      expect(t.top(1).getAttribute("aria-expanded")).toBe("false");
      expect(t.top(1).querySelector(".chat-mt").textContent).toBe("**bold** <img src=x onerror=alert(1)>");
      expect(t.bubble(1).querySelectorAll(".chat-ms").length).toBe(0);
      await t.click(t.top(1));
      expect(t.top(1).getAttribute("aria-expanded")).toBe("true");
      const body = t.bubble(1).querySelector(".chat-mbody");
      expect(body.closest("button") === null).toBe(true);
      expect(body.querySelector(".md strong").textContent).toBe("bold");
      expect(body.querySelectorAll("img").length).toBe(0);
      expect(body.textContent).toContain("<img src=x onerror=alert(1)>");
      expect(body.querySelector(".chat-cut").textContent).toBe("The chat shows the first 4,000 characters; the Inbox has all of it.");
    } finally { await t.r.window.happyDOM.close(); }
  });

  test("an open bubble is still open after the next poll", async () => {
    const turns = [{ role: "assistant", text: "one", at: now - 100 }];
    const t = await openChat(turns, [m(2, now - 50)]);
    try {
      await t.click(t.top(2));
      t.routes["api/chat"] = served(turns, [m(1, now - 70), m(2, now - 50)]);
      await t.until(() => t.bubble(1));
      expect([t.top(1).getAttribute("aria-expanded"), t.top(2).getAttribute("aria-expanded")]).toEqual(["false", "true"]);
    } finally { await t.r.window.happyDOM.close(); }
  });

  test("an unread mail shows one tick and, after the poll that follows its read mark, two; the open bubble says when it was read", async () => {
    const turns = [{ role: "assistant", text: "one", at: now - 100 }];
    const t = await openChat(turns, [m(1, now - 50)]);
    const tick = () => t.bubble(1).querySelector(".chat-tick");
    try {
      expect([tick().getAttribute("data-read"), tick().getAttribute("title"), tick().getAttribute("aria-label"), tick().querySelectorAll("path").length]).toEqual(["no", "Not read yet", "Not read yet", 1]);
      t.routes["api/chat"] = served(turns, [m(1, now - 50, { read_at: now - 5, state: null })]);
      await t.until(() => tick().getAttribute("data-read") === "yes");
      const at = new Date((now - 5) * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      expect([tick().getAttribute("title"), tick().querySelectorAll("path").length]).toEqual(["Read " + at, 2]);
      expect(t.bubble(1).querySelectorAll(".chat-mread").length).toBe(0);
      await t.click(t.top(1));
      expect(t.bubble(1).querySelector(".chat-mread").textContent).toBe("Read " + at);
    } finally { await t.r.window.happyDOM.close(); }
  });

  test("a mail from the loop is one folded line with its subject, and opens", async () => {
    const t = await openChat([{ role: "assistant", text: "one", at: now - 100 }], [m(1, now - 50, { loop: true, role: "loop", subject: "Review threads on #7", body: "Two threads wait." })]);
    try {
      expect(t.bubble(1).classList.contains("mail")).toBe(false);
      expect([t.top(1).querySelector(".chat-fkind").textContent, t.top(1).querySelector(".chat-peek").textContent]).toEqual(["Loop message", "Review threads on #7"]);
      await t.click(t.top(1));
      expect(t.bubble(1).querySelector(".chat-fbody").textContent).toBe("Two threads wait.");
    } finally { await t.r.window.happyDOM.close(); }
  });

  test("a new mail sets no new-reply dot: the dot's time is the agent's newest reply only", () => {
    const { d, mail } = seed([{ role: "assistant", text: "reply", at: T0 }]);
    mail("thinker", "lead", T0 + 500);
    const r = chatJson({ project: "demo", topic: "sq", wt: LEAD }, d) as any;
    expect(r.crew.find((x: any) => x.wt === LEAD).reply_at).toBe(T0);
  });
});
