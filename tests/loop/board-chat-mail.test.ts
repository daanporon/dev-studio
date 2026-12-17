// The chat's Team tab: GET api/team (teamJson over loop.db) and the mail bubbles the page draws from it.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chatJson, messagesJson, teamJson } from "../../bin/board/board-data.ts";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { mount } from "./board-mount";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

const T0 = 1_800_000_000;
function seed() {
  const d = mkdtempSync(join(tmpdir(), "zzchatmail-")); temps.push(d);
  const s = open(d); stores.push(s);
  s.db.run("INSERT INTO members (project, squad, wt, role, suffix, agent, status, observed_at, updated_at) VALUES ('demo', 'sq', 'wt-lead', 'lead', '', 'claude', 'running', 1, 1)");
  s.db.run("INSERT INTO members (project, squad, wt, role, suffix, agent, status, observed_at, updated_at) VALUES ('demo', 'sq', 'wt-thinker', 'thinker', '', 'claude', 'running', 1, 1)");
  s.db.run("INSERT INTO observed_chat (project, wt, agent, source, turns, updated_at) VALUES ('demo', 'wt-lead', 'claude', 'transcript', ?, 1)", [JSON.stringify([{ role: "assistant", text: "reply", at: T0 }])]);
  let n = 0;
  const mail = (from: string, to: string, at: number, over: Record<string, unknown> = {}) => {
    const split = (v: string) => { const [role, ...rest] = v.split("-"); return { role, suffix: rest.join("-") }; };
    const f = split(from), t = split(to);
    const cols: Record<string, any> = { key: "k" + ++n, project: "demo", squad: "sq", to_role: t.role, to_suffix: t.suffix, from_project: "demo", from_squad: "sq",
      from_role: f.role, from_suffix: f.suffix || null, subject: "subject " + n, body: "body " + n, sent_at: at, ...over };
    const k = Object.keys(cols);
    return Number(s.db.run(`INSERT INTO messages (${k.join(", ")}) VALUES (${k.map(() => "?").join(", ")})`, k.map((x) => cols[x])).lastInsertRowid);
  };
  const team = () => (teamJson({ project: "demo", topic: "sq" }, d) as any).mail as any[];
  return { d, s, mail, team };
}

describe("GET api/team", () => {
  test("every mail between the agents once, also from a NULL suffix and between Builders with a suffix", () => {
    const { mail, team } = seed();
    const a = mail("thinker", "lead", T0 + 1), b = mail("lead", "thinker", T0 + 2), c = mail("builder-u1-a", "lead", T0 + 3), e = mail("thinker", "builder-u2-b", T0 + 4);
    expect(team().map((x) => [x.id, x.from.role, x.from.suffix, x.to.role, x.to.suffix])).toEqual([
      [a, "thinker", "", "lead", ""], [b, "lead", "", "thinker", ""], [c, "builder", "u1-a", "lead", ""], [e, "thinker", "", "builder", "u2-b"],
    ]);
  });

  test("mail to and from another squad carries that squad's name; another squad's own mail does not show", () => {
    const { mail, team } = seed();
    mail("lead", "lead", T0 + 1, { from_squad: "other-squad" });
    mail("lead", "lead", T0 + 2, { squad: "third" });
    mail("thinker", "lead", T0 + 3, { squad: "third", from_squad: "third" });
    mail("thinker", "lead", T0 + 4, { project: "elsewhere", from_project: "elsewhere" });
    expect(team().map((x) => [x.from.squad, x.to.squad])).toEqual([["other-squad", null], [null, "third"]]);
  });

  test("more than 100: the newest 100, oldest first, and `more`; 100 has no `more`", () => {
    const { d, mail } = seed();
    const ids = Array.from({ length: 100 }, (_, k) => mail("thinker", "lead", T0 + k));
    expect((teamJson({ project: "demo", topic: "sq" }, d) as any).more).toBe(false);
    ids.push(mail("thinker", "lead", T0 + 200));
    const r = teamJson({ project: "demo", topic: "sq" }, d) as any;
    expect([r.more, r.mail.map((x: any) => x.id)]).toEqual([true, ids.slice(1)]);
  });

  test("mail from or to the operator is left out; the loop's is marked and keeps its subject", () => {
    const { mail, team } = seed();
    mail("operator", "lead", T0 + 1, { from_project: null, from_squad: null });
    mail("lead", "operator", T0 + 2);
    const l = mail("loop", "lead", T0 + 3, { from_project: null, from_squad: null, subject: "review threads", body: "review threads on #7" });
    expect(team().map((x) => [x.id, x.loop, x.subject, x.from.squad])).toEqual([[l, true, "review threads", null]]);
  });

  test("a subject that repeats the body's start is dropped and the run-mail line is cut off", () => {
    const { mail, team } = seed();
    const body = "The build is green on the branch and the review found nothing that blocks a merge today";
    mail("thinker", "lead", T0 + 1, { subject: body.slice(0, 80), body });
    mail("builder-u1-a", "lead", T0 + 2, { subject: "Done", body: "[run mail · worker_done from term_x · id 9]\nMerge-ready.", kind: "run" });
    mail("thinker", "lead", T0 + 3, { subject: "Plan", body: "Something else" });
    expect(team().map((x) => [x.subject, x.body])).toEqual([["", body], ["Done", "Merge-ready."], ["Plan", "Something else"]]);
  });

  test("a body of 6,000 characters comes back as 4,000, marked cut", () => {
    const { mail, team } = seed();
    mail("thinker", "lead", T0 + 1, { body: "x".repeat(6000) });
    mail("thinker", "lead", T0 + 2, { body: "x".repeat(4000) });
    expect(team().map((x) => [x.body.length, x.cut])).toEqual([[4000, true], [4000, undefined]]);
  });

  test("a secret in the subject or the body is masked, also one the 4,000 cut would split", () => {
    const { mail, team } = seed();
    const secret = "ghp_" + "Ab1".repeat(12);
    mail("thinker", "lead", T0 + 1, { subject: "token " + secret, body: "use " + secret });
    mail("thinker", "lead", T0 + 2, { body: "x".repeat(3985) + " " + secret + " tail" });
    const out = JSON.stringify(team());
    expect(out).not.toContain(secret);
    expect(out).not.toContain("ghp_Ab1Ab1");
  });

  test("replied: a direct reply's time, replied_at without a row, a later mail back for a question only", () => {
    const { mail, team } = seed();
    const a = mail("thinker", "lead", T0 + 1);
    const r = mail("lead", "thinker", T0 + 20, { reply_to: a });
    const b = mail("thinker", "lead", T0 + 30, { replied_at: T0 + 35 });
    expect(team().map((x) => [x.id, x.replied_at])).toEqual([[a, T0 + 20], [r, null], [b, T0 + 35]]);
    const plain = mail("builder-u1-a", "lead", T0 + 40);
    mail("lead", "builder-u1-a", T0 + 45);
    const q = mail("builder-u2-b", "lead", T0 + 50, { needs_reply: 1 });
    mail("lead", "builder-u2-b", T0 + 57);
    const got = new Map(team().map((x) => [x.id, x.replied_at]));
    expect([got.get(plain), got.get(q)]).toEqual([null, T0 + 57]);
  });

  test("the state is the Inbox's, and read_at comes along", () => {
    const { d, s, mail, team } = seed();
    mail("lead", "thinker", T0 + 0); // first by id: a later-id mail back would answer the question below
    mail("thinker", "lead", T0 + 1);
    mail("thinker", "lead", T0 + 2, { read_at: T0 + 9, needs_reply: 1 });
    mail("thinker", "lead", T0 + 3, { read_at: T0 + 9, needs_reply: 1, replied_at: T0 + 10 });
    const inbox = (messagesJson({ project: "demo", topic: "sq", wt: "wt-lead" }, d) as any).messages.map((x: any) => [x.id, x.state]).reverse();
    expect(team().slice(1).map((x) => [x.id, x.state])).toEqual(inbox.map(([id, st]: any[]) => [id, st === "answered" ? null : st]));
    expect(team().map((x) => [x.state, x.read_at])).toEqual([["unread", null], ["unread", null], ["waiting", T0 + 9], [null, T0 + 9]]);
    s.db.run("INSERT INTO pause_members (project, squad, role, suffix, generation, state, requested_at) VALUES ('demo', 'sq', 'thinker', '', 'g1', 'paused', 1)");
    expect(team()[0].state).toBe("held");
  });

  test("reply_to is the answered mail's id or null; an answered mail among the rows brings no quote", () => {
    const { mail, team } = seed();
    const q = mail("lead", "thinker", T0 + 1), r = mail("thinker", "lead", T0 + 2, { reply_to: q });
    expect(team().map((x) => [x.id, x.reply_to, x.quote ?? null])).toEqual([[q, null, null], [r, q, null]]);
  });
  test("an answered mail outside the 100 comes as a quote: its sender and redacted subject, or the start of its redacted body", () => {
    const { mail, team } = seed();
    const token = "ghp_" + "a1B2".repeat(9);
    const a = mail("thinker", "lead", T0 - 3, { subject: `the key ${token}` });
    const b = mail("builder-u5", "lead", T0 - 2, { subject: "", body: "no subject here,\nonly a body" });
    for (let k = 0; k < 98; k++) mail("thinker", "lead", T0 + k);
    mail("lead", "thinker", T0 + 200, { reply_to: a });
    mail("lead", "builder-u5", T0 + 201, { reply_to: b });
    const rows = team(), [x, y] = rows.slice(-2);
    expect(rows.some((r) => r.id === a || r.id === b)).toBe(false);
    expect([x.reply_to, x.quote.from, y.reply_to, y.quote]).toEqual([a, { role: "thinker", suffix: "", squad: null },
      b, { from: { role: "builder", suffix: "u5", squad: null }, subject: "no subject here, only a body" }]);
    expect([x.quote.subject.includes(token), x.quote.subject.startsWith("the key ")]).toEqual([false, true]);
  });
  test("reading the tab leaves read_at and delivered_at as they were", () => {
    const { s, mail, team } = seed();
    mail("thinker", "lead", T0 + 1);
    expect(team().length).toBe(1);
    expect(s.db.query("SELECT read_at, delivered_at FROM messages").all()).toEqual([{ read_at: null, delivered_at: null }]);
  });

  test("a loop.db without a messages table gives an empty tab", () => {
    const { d, s } = seed();
    s.db.run("PRAGMA foreign_keys = OFF");
    s.db.run("ALTER TABLE messages RENAME TO messages_gone");
    expect(teamJson({ project: "demo", topic: "sq" }, d) as any).toEqual({ mail: [], more: false });
  });

  test("GET api/chat answers the same with mail as without, and mail sets no new-reply time", () => {
    const { d, mail } = seed();
    const before = chatJson({ project: "demo", topic: "sq", wt: "wt-lead" }, d) as any;
    mail("thinker", "lead", T0 + 500);
    const after = chatJson({ project: "demo", topic: "sq", wt: "wt-lead" }, d) as any;
    expect([after.turns, Object.keys(after), after.crew.map((x: any) => [x.wt, x.reply_at])]).toEqual([before.turns, Object.keys(before), before.crew.map((x: any) => [x.wt, x.reply_at])]);
    expect("mail" in after).toBe(false);
  });
});

// ---- The page (web/board.html) in happy-dom. The Team tab's 5 s poll runs every 100 ms here.
const root = join(import.meta.dir, "../..");
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const now = Math.floor(Date.now() / 1000);
const unit = { state: "working", about: null, done_text: null, check_text: null, plan: null, plan_unit: null, deps: [], dependents: [], ext_deps: [], builder: { model_label: "m" }, tier: "std", pr: null, held: false };
const board = {
  ...empty, project: "fixture", page_version: "v1", as_of: { accounts: now },
  squads: [{
    label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [],
    members: [{ role: "builder", label: "builder-u6", wt: "wt-b", state: "working" }, { role: "lead", label: "lead", wt: "wt-l", state: "working" }],
    units: [{ ...unit, slug: "u6", title: "The chat's robot stays at the bottom", builder_wt: "wt-b" }],
  }],
  flow: { ...empty.flow, cards: [{ key: "fixture/sq/u6", project: "fixture", squad: "sq", slug: "u6", stage: "building", needs_you: false, ask: null, stuck: false, slow: false, group: null }] },
};
const crew = [{ wt: "wt-l", label: "lead", role: "lead", unread: 0, reply_due: 0, reply_at: null }, { wt: "wt-b", label: "builder-u6", role: "builder", unread: 0, reply_due: 0, reply_at: null }];
const served = (mail: any[], more = false) => ({ mail, more });
const who = (role: string, suffix = "", squad: string | null = null) => ({ role, suffix, squad });
const m = (id: number, at: number, over: Record<string, any> = {}) => ({ id, at, loop: false, from: who("lead"), to: who("thinker"),
  read_at: null, replied_at: null, state: "unread", subject: "Subject " + id, body: "Body " + id, ...over });
const clock = (at: number) => new Date(at * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

async function openChat(mail: any[], more = false) {
  const routes: Record<string, any> = {
    "api/chat": { agent: "claude", source: "transcript", working: false, updated_at: 1, sends: [], crew, turns: [{ role: "assistant", text: "one", at: now - 100 }] },
    "api/team": served(mail, more),
  };
  const r = await mount(board, false, routes, (w) => {
    const si = w.setInterval.bind(w);
    w.setInterval = (f: any, ms: number) => si(f, ms === 5000 || ms === 3000 ? 100 : ms);   // the Team poll and the chat poll
  });
  const w = r.window, doc = w.document;
  const wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(30); };
  const until = async (f: () => any) => { for (let i = 0; i < 200 && !f(); i++) await wait(25); if (!f()) throw new Error("page never showed it"); return f(); };
  (await until(() => doc.getElementById("flow"))).open = true;
  await click(await until(() => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === "u6")));
  await click(await until(() => doc.querySelector(".ud-chat")));
  await until(() => doc.querySelector("#chat-tab-team") && doc.querySelector(".chat-log .chat-turn"));
  const tab = () => doc.querySelector("#chat-tab-team") as any;
  const openTeam = async () => { await click(tab()); await until(() => { const t = doc.querySelector(".chat-team")?.textContent || ""; return t.trim() && !/Loading/.test(t); }); };
  const bubble = (id: number) => doc.querySelector(`.chat-team [data-mail="${id}"]`) as any;
  const top = (id: number) => bubble(id).querySelector("button") as any;
  return { r, w, doc, wait, click, until, routes, tab, openTeam, bubble, top };
}
const page = (name: string, mail: any[], f: (t: Awaited<ReturnType<typeof openChat>>) => Promise<void>, more = false) => test(name, async () => {
  const t = await openChat(mail, more);
  try { await f(t); } finally { await t.r.window.happyDOM.close(); }
}, 20_000);

describe("the chat's Team tab", () => {
  page("it is the first tab, before the members; open, the message box and the member's log are gone and the header says Team; a member's tab brings the chat and its draft back", [m(1, now - 50)], async (t) => {
    expect([...t.doc.querySelectorAll(".chat-tabs [role=tab]")][0].id).toBe("chat-tab-team");
    const box = t.doc.querySelector(".chat-modal textarea") as any;
    box.value = "half a sentence";
    box.dispatchEvent(new t.w.Event("input", { bubbles: true }));
    await t.wait(400);
    const tabs = [...t.doc.querySelectorAll('.chat-tabs [role="tab"]')] as any[];
    expect(tabs.length).toBe(3);
    expect(tabs[0].id).toBe("chat-tab-team");
    await t.openTeam();
    expect([t.tab().getAttribute("aria-selected"), t.doc.querySelectorAll('.chat-tabs [aria-selected="true"]').length]).toEqual(["true", 1]);
    expect([t.doc.querySelectorAll(".chat-modal textarea").length, t.doc.querySelectorAll(".chat-modal .chat-dock").length, t.doc.querySelectorAll('.chat-log[role="log"]').length]).toEqual([0, 0, 0]);
    expect(t.doc.querySelector(".chat-who").textContent).toBe("Team");
    const drag = new t.w.Event("dragover", { bubbles: true, cancelable: true }) as any;
    drag.dataTransfer = { types: ["Files"], files: [] };
    t.doc.querySelector(".mbox.chat").dispatchEvent(drag);
    await t.wait(60);
    expect(t.doc.querySelectorAll(".mbox.chat.drop").length).toBe(0);
    await t.click(tabs.find((e) => e.getAttribute("title") === "builder-u6"));
    await t.until(() => t.doc.querySelector(".chat-modal textarea"));
    expect([t.doc.querySelectorAll(".chat-team").length, (t.doc.querySelector(".chat-modal textarea") as any).value]).toEqual([0, "half a sentence"]);
  });

  page("the tab row stays under an open Team when the crew drops to one; the member's tab then ends Team for good", [m(1, now - 50)], async (t) => {
    const box = () => t.doc.querySelector(".chat-modal textarea") as any;
    const tabs = () => [...t.doc.querySelectorAll('.chat-tabs [role="tab"]')] as any[];
    box().value = "half a sentence";
    box().dispatchEvent(new t.w.Event("input", { bubbles: true }));
    await t.wait(400);
    await t.openTeam();
    const chat = t.routes["api/chat"];
    t.routes["api/chat"] = { ...chat, crew: [crew[1]] };
    await t.until(() => tabs().filter((e) => e.getAttribute("title") === "lead").length === 0);
    expect(tabs().map((e) => [e.getAttribute("title"), e.getAttribute("aria-selected")])).toEqual([["Mail between the agents", "true"], ["builder-u6", "false"]]);
    expect(t.doc.querySelectorAll(".chat-team").length).toBe(1);
    await t.click(tabs()[1]);
    await t.until(() => box());
    expect([tabs().length, t.doc.querySelectorAll(".chat-team").length, box().value]).toEqual([0, 0, "half a sentence"]);
    t.routes["api/chat"] = chat;
    await t.until(() => tabs().length === 3);
    expect([tabs().find((e) => e.getAttribute("aria-selected") === "true").getAttribute("title"), t.doc.querySelectorAll(".chat-team").length, box().value]).toEqual(["builder-u6", 0, "half a sentence"]);
  });

  page("the arrow keys reach it", [], async (t) => {
    const tabs = [...t.doc.querySelectorAll('.chat-tabs [role="tab"]')] as any[];
    tabs.at(-1).dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(t.doc.activeElement === t.tab()).toBe(true);
  });

  page("the poll runs only while the tab is open", [m(1, now - 50)], async (t) => {
    const asked = () => t.r.urls.filter((u) => u.includes("api/team")).length;
    await t.wait(400);
    expect(asked()).toBe(0);
    await t.openTeam();
    await t.until(() => asked() >= 3);
    expect(t.r.urls.find((u) => u.includes("api/team"))).toBe("api/team?project=fixture&topic=sq");
    await t.click(t.doc.querySelectorAll('.chat-tabs [role="tab"]')[1]);
    await t.wait(250);
    const n = asked();
    await t.wait(700);
    expect(asked()).toBe(n);
  });

  page("a squad without mail says so", [], async (t) => {
    await t.openTeam();
    expect(t.doc.querySelector(".chat-team .empty").textContent).toBe("No mail between the agents yet.");
    expect(t.doc.querySelectorAll(".chat-older").length).toBe(0);
  });

  page("older mail is named in one line at the top", [m(1, now - 50)], async (t) => {
    await t.openTeam();
    expect(t.doc.querySelectorAll(".chat-team .chat-older").length).toBe(1);
    expect(t.doc.querySelector(".chat-team").firstElementChild.textContent).toBe("Older mail is in each member's Inbox");
  }, true);

  page("a question sits above its answer, and another day gets a day line", [m(1, now - 3 * 86400, { subject: "question" }), m(2, now, { subject: "answer" })], async (t) => {
    await t.openTeam();
    const rows = [...t.doc.querySelector(".chat-team").children].map((e: any) => e.getAttribute("data-mail") || e.className);
    expect(rows).toEqual(["chat-day", "1", "chat-day", "2"]);
  });

  page("from and to, the robot or the mail icon, and the state words", [
    m(1, now - 50, { from: who("thinker"), to: who("lead"), state: "waiting", read_at: now - 20 }),
    m(2, now - 40, { state: "held" }),
    m(3, now - 30, { from: who("lead", "", "other-squad"), to: who("lead"), state: null, read_at: now - 20, replied_at: now - 15 }),
    m(4, now - 20, { from: who("worker"), to: who("builder", "u6"), state: null }),
  ], async (t) => {
    await t.openTeam();
    const ids = [1, 2, 3, 4];
    expect(ids.map((id) => t.bubble(id).querySelector("b").textContent)).toEqual(["Thinker → Lead", "Lead → Thinker", "Lead · other-squad → Lead", "Worker → Builder U6"]);
    expect(ids.map((id) => t.bubble(id).querySelector(".chat-mst")?.textContent ?? "")).toEqual(["no answer yet", "waits until Thinker resumes", "", ""]);
    expect(ids.map((id) => t.bubble(id).querySelector(".chat-mrep")?.textContent ?? "")).toEqual(["", "", "replied " + clock(now - 15), ""]);
    expect(t.bubble(3).querySelectorAll(".chat-mrep svg").length).toBe(1);
    expect(ids.map((id) => t.bubble(id).querySelectorAll(".robot:not(.chat-mic) svg").length)).toEqual([1, 1, 1, 0]);
    expect(t.bubble(4).querySelectorAll(".chat-mic").length).toBe(1);
  });

  page("closed it is one button with a plain preview; open, the body is markdown outside the button, HTML as text, a cut one says so", [m(1, now - 50, { subject: "", body: "**bold** <img src=x onerror=alert(1)>", cut: true })], async (t) => {
    await t.openTeam();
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
    expect(body.querySelector(".chat-cut").textContent).toBe("The board shows the first 4,000 characters; the receiver's Inbox has all of it.");
  });

  page("an open bubble is still open after the next poll", [m(2, now - 50)], async (t) => {
    await t.openTeam();
    await t.click(t.top(2));
    t.routes["api/team"] = served([m(1, now - 70), m(2, now - 50)]);
    await t.until(() => t.bubble(1));
    expect([t.top(1).getAttribute("aria-expanded"), t.top(2).getAttribute("aria-expanded")]).toEqual(["false", "true"]);
  });

  page("an unread mail shows one tick and, after the poll that follows its read mark, two; the open bubble says when it was read", [m(1, now - 50)], async (t) => {
    await t.openTeam();
    const tick = () => t.bubble(1).querySelector(".chat-tick");
    expect([tick().getAttribute("data-read"), tick().getAttribute("title"), tick().getAttribute("aria-label"), tick().querySelectorAll("path").length]).toEqual(["no", "Not read yet", "Not read yet", 1]);
    t.routes["api/team"] = served([m(1, now - 50, { read_at: now - 5, state: null })]);
    await t.until(() => tick().getAttribute("data-read") === "yes");
    expect([tick().getAttribute("title"), tick().querySelectorAll("path").length]).toEqual(["Read " + clock(now - 5), 2]);
    expect(t.bubble(1).querySelectorAll(".chat-mread").length).toBe(0);
    await t.click(t.top(1));
    expect(t.bubble(1).querySelector(".chat-mread").textContent).toBe("Read " + clock(now - 5));
  });

  page("a mail from the loop is one folded line with its receiver and subject, and opens", [m(1, now - 50, { loop: true, from: who("loop"), to: who("lead"), subject: "Review threads on #7", body: "Two threads wait." })], async (t) => {
    await t.openTeam();
    expect(t.bubble(1).classList.contains("mail")).toBe(false);
    expect([t.top(1).querySelector(".chat-fkind").textContent, t.top(1).querySelector(".chat-peek").textContent]).toEqual(["Loop → Lead", "Review threads on #7"]);
    await t.click(t.top(1));
    expect(t.bubble(1).querySelector(".chat-fbody").textContent).toBe("Two threads wait.");
  });
});

describe("the Team tab's answers", () => {
  const noon = Math.floor(new Date().setHours(12, 0, 0, 0) / 1000);
  const n = (id: number, over: Record<string, any> = {}) => m(id, noon + id * 60, over);
  const re = (id: number, to: number, over: Record<string, any> = {}) => n(id, { reply_to: to, subject: "re: Subject " + to, from: who("thinker"), to: who("lead"), ...over });
  const replied = (id: number, by: number, over: Record<string, any> = {}) => n(id, { replied_at: noon + by * 60, ...over });
  const order = (t: any) => [...t.doc.querySelectorAll(".chat-team [data-mail]")].map((e: any) => e.getAttribute("data-mail") + (e.classList.contains("kid") ? "+" : ""));
  const count = (t: any, id: number, sel: string) => t.bubble(id).querySelectorAll(sel).length;

  page("an answer right after its mail sits under it, without the re: title, a quote or a replied line", [replied(1, 2), re(2, 1)], async (t) => {
    await t.openTeam();
    expect(order(t)).toEqual(["1", "2+"]);
    expect([count(t, 2, ".chat-ms"), count(t, 2, ".chat-mq"), count(t, 1, ".chat-mgo"), count(t, 1, ".chat-mrep")]).toEqual([0, 0, 0, 0]);
  });
  page("an answer under its mail keeps a subject of its own", [n(1), re(2, 1, { subject: "New plan" })], async (t) => {
    await t.openTeam();
    expect(t.bubble(2).querySelector(".chat-ms")?.textContent).toBe("New plan");
  });
  page("two mails in between: the answer still sits under its mail, above them", [n(1), n(2), n(3), re(4, 1)], async (t) => {
    await t.openTeam();
    expect(order(t)).toEqual(["1", "4+", "2", "3"]);
  });
  page("three mails in between: the answer keeps its place and shows a quote with the sender and the title", [n(1), n(2), n(3), n(4), re(5, 1)], async (t) => {
    await t.openTeam();
    expect(order(t)).toEqual(["1", "2", "3", "4", "5"]);
    expect(t.bubble(5).querySelector("button.chat-mq").textContent.trim()).toBe("Lead Subject 1");
    expect([count(t, 5, ".chat-ms"), count(t, 5, "button button")]).toEqual([0, 0]);
  });
  page("two answers to one mail sit under it in time order", [n(1), re(2, 1), n(3), re(4, 1)], async (t) => {
    await t.openTeam();
    expect(order(t)).toEqual(["1", "2+", "4+", "3"]);
  });
  page("an answer to an answer joins the same group", [n(1), re(2, 1), n(3), re(4, 2)], async (t) => {
    await t.openTeam();
    expect(order(t)).toEqual(["1", "2+", "4+", "3"]);
  });
  page("an answer to an answer with three mails in between is a late answer, though the first mail has a group", [n(1), re(2, 1), n(3), n(4), n(5), re(6, 2)], async (t) => {
    await t.openTeam();
    expect(order(t)).toEqual(["1", "2+", "3", "4", "5", "6"]);
    expect(count(t, 6, "button.chat-mq")).toBe(1);
  });
  page("an answer to a mail of another day is a late answer", [m(1, noon - 2 * 86400), re(2, 1)], async (t) => {
    await t.openTeam();
    expect(order(t)).toEqual(["1", "2"]);
    expect(count(t, 2, "button.chat-mq")).toBe(1);
  });
  page("lines from the loop do not count as mails in between", [n(1), n(2, { loop: true }), n(3, { loop: true }), n(4, { loop: true }), n(5), n(6), re(7, 1)], async (t) => {
    await t.openTeam();
    expect(order(t)).toEqual(["1", "7+", "2", "3", "4", "5", "6"]);
  });
  page("an answer to the loop is a late answer, also right after it", [n(1, { loop: true }), re(2, 1)], async (t) => {
    await t.openTeam();
    expect(order(t)).toEqual(["1", "2"]);
    expect(count(t, 2, "button.chat-mq")).toBe(1);
  });
  page("an answered mail that is not in the list gives a quote as text", [re(2, 1, { quote: { from: who("builder", "u5"), subject: "re: Old news" } })], async (t) => {
    await t.openTeam();
    expect(t.bubble(2).querySelector("div.chat-mq")?.textContent.trim()).toBe("Builder U5 Old news");
    expect(count(t, 2, "button.chat-mq")).toBe(0);
  });
  page("later mail does not move an answer that is shown", [n(1), n(2), n(3), re(4, 1)], async (t) => {
    await t.openTeam();
    t.routes["api/team"] = served([n(1), n(2), n(3), re(4, 1), n(5), n(6)]);
    await t.until(() => t.bubble(6));
    expect(order(t)).toEqual(["1", "4+", "2", "3", "5", "6"]);
  });
  page("a late answer still opens and closes on its top line, with the whole mail below the quote", [n(1), n(2), n(3), n(4), re(5, 1)], async (t) => {
    await t.openTeam();
    await t.click(t.top(5));
    expect([t.top(5).getAttribute("aria-expanded"), count(t, 5, ".chat-mbody"), count(t, 5, "button.chat-mq")]).toEqual(["true", 1, 1]);
    await t.click(t.top(5));
    expect([t.top(5).getAttribute("aria-expanded"), count(t, 5, ".chat-mbody")]).toEqual(["false", 0]);
  });
  page("the quote jumps to the answered mail: it is outlined and takes the focus, and the mail does not open", [replied(1, 5), n(2), n(3), n(4), re(5, 1)], async (t) => {
    await t.openTeam();
    await t.click(t.bubble(5).querySelector("button.chat-mq"));
    expect([t.bubble(1).hasAttribute("data-flash"), t.doc.activeElement === t.top(1), t.top(1).getAttribute("aria-expanded"), t.top(5).getAttribute("aria-expanded")]).toEqual([true, true, "false", "false"]);
  });
  page("replied jumps to the answer, from a button next to the open/close button", [replied(1, 5), n(2), n(3), n(4), re(5, 1)], async (t) => {
    await t.openTeam();
    const go = t.bubble(1).querySelector("button.chat-mgo");
    expect([go.textContent.trim(), count(t, 1, ".chat-mtop .chat-mgo"), count(t, 1, ".chat-mrep")]).toEqual(["replied " + clock(noon + 300), 0, 0]);
    await t.click(go);
    expect([t.bubble(5).hasAttribute("data-flash"), t.doc.activeElement === t.top(5), t.top(1).getAttribute("aria-expanded")]).toEqual([true, true, "false"]);
  });
  page("replied is left out only when its answer is the next row: an answer further down its group is linked", [replied(1, 2), re(2, 1, { replied_at: noon + 240 }), re(3, 1), re(4, 2)], async (t) => {
    await t.openTeam();
    expect([count(t, 1, ".chat-mgo"), count(t, 2, "button.chat-mgo")]).toEqual([0, 1]);
  });
  page("replied stays text when the answer is not a mail that answers it", [replied(1, 2), n(2)], async (t) => {
    await t.openTeam();
    expect([count(t, 1, ".chat-mrep"), count(t, 1, ".chat-mgo")]).toEqual([1, 0]);
  });
  page("a jump lets go of the bottom: the next poll does not scroll back down", [replied(1, 5), n(2), n(3), n(4), re(5, 1)], async (t) => {
    await t.openTeam();
    const log = t.doc.querySelector(".chat-team") as any;
    let top = 900;
    Object.defineProperty(log, "scrollHeight", { configurable: true, get: () => 1000 });
    Object.defineProperty(log, "scrollTop", { configurable: true, get: () => top, set: (v: number) => { top = v; } });
    log.scrollTo = () => { top = 977; log.dispatchEvent(new t.w.Event("scroll")); };
    await t.click(t.bubble(5).querySelector("button.chat-mq"));
    top = 500;
    t.routes["api/team"] = served([replied(1, 5), n(2), n(3), n(4), re(5, 1), n(6)]);
    await t.until(() => t.bubble(6));
    await t.wait(150);
    expect(top === 1000).toBe(false);
  });
});
