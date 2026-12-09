// board-squad-name.test.ts — rename-squads-option U2: the page shows a squad's display name wherever it names the squad
// (card, archived row, chat title, switcher, chat panel, Needs you, Questions), with the slug beside it or in a tooltip,
// and Rename… in the squad menu posts api/squad-name. The real page in happy-dom (board-mount).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const lead = { role: "lead", label: "lead", wt: "wt-lead", state: "working" };
const sq = (topic: string, name: string | null) => ({ label: "fixture", topic, name, status: "running", display_status: "running", topic_plan: null, plans: [], units: [], prs: [], notes: [], questions: [], members: [lead] });
const need = { squad: "named", label: "fixture", kind: "question", card_squad: null, id: "q1", title: "Which way?", titled: true, text: "Which way?", choices: [], options: [], age_min: 3 };
const board = (named: boolean) => ({ ...empty, project: "fixture", page_version: "v1", as_of: { accounts: Math.floor(Date.now() / 1000) },
  squads: [sq("named", named ? "Squad rename" : null), sq("plain", null)],
  archived: [{ label: "fixture", topic: "old", name: named ? "Old name" : null, framing: "an old squad", prs: [], units: [], progress: { done: 1, total: 1 }, leftovers: [], type: "feature", closed_at: "2026-12-01T00:00:00Z" }],
  needs_you: [need], needs_count: 1 });
const crew = [{ wt: "wt-lead", label: "lead", role: "lead", unread: 0, reply_due: 0, reply_at: null }];
const chat = { agent: "claude", source: "transcript", working: false, updated_at: 1, turns: [{ role: "assistant", text: "hi", at: 1 }], sends: [], crew };
const asked = { asked: [{ id: 5, project: "fixture", squad: "named", to: "lead", state: "new", text: "q?", answers: [], follow_ups: [], asked_at: 1, activity: 1 }], older: null };

async function open(named = true, reply: (url: string, init: any) => any = () => ({ ok: true, status: 200, json: async () => ({ id: 9 }) })) {
  const r = await mount(board(named), false, { "api/chat?": chat, "api/asked?": asked });
  const w = r.window, doc = w.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  w.matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} });
  const posts: any[] = [], base = w.fetch;
  w.fetch = async (url: string, init?: any) => {
    if (init && init.method === "POST") { posts.push({ url: String(url), ...JSON.parse(init.body) }); return reply(String(url), init); }
    return base(url, init);
  };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(40); };
  const until = async (f: () => any) => { for (let i = 0; i < 200 && !f(); i++) await wait(25); if (!f()) throw new Error("page never showed it"); return f(); };
  const sec = await until(() => doc.getElementById("squads"));
  if (!sec.open) { sec.open = true; sec.dispatchEvent(new w.Event("toggle")); await wait(40); }
  const rowOf = (slug: string) => [...doc.querySelectorAll(".row.squad")].find((e: any) => e.querySelector(".topic")?.textContent.includes(slug)) as any;
  return { r, w, doc, click, until, wait, posts, rowOf, close: () => w.happyDOM.close() };
}

test("a squad with a name shows it on its card and archived row with the slug beside it; one without looks as before", async () => {
  const t = await open();
  try {
    const topics = [...t.doc.querySelectorAll(".row.squad .topic")].map((e: any) => e.textContent.replace(/\s+/g, " ").trim());
    expect(topics.some((x) => x.startsWith("Squad rename") && x.includes("named"))).toBe(true);
    expect(topics).toContain("plain");
    expect(topics.some((x) => x.startsWith("Old name") && x.includes("old"))).toBe(true);
    expect(t.doc.querySelectorAll(".row.squad .sqslug").length).toBe(2);
    expect(t.r.errors).toEqual([]);
  } finally { t.close(); }
  const n = await open(false);
  try {
    const topics = [...n.doc.querySelectorAll(".row.squad .topic")].map((e: any) => e.textContent.trim());
    expect(topics).toEqual(expect.arrayContaining(["named", "plain", "old"]));
    expect(n.doc.querySelectorAll(".sqslug").length).toBe(0);
  } finally { n.close(); }
});

test("the Needs-you row shows the name with the slug beside it and in its tooltip", async () => {
  const t = await open();
  try {
    const row = await t.until(() => t.doc.querySelector(".qnote .sqn")) as any;
    expect(row.textContent).toBe("Squad rename");
    expect(row.getAttribute("title")).toBe("Squad rename · named");
    expect(row.parentElement.textContent).toContain("named");
  } finally { t.close(); }
});

test("the Questions row names the squad and keeps the slug in its tooltip", async () => {
  const t = await open();
  try {
    t.w.location.hash = "#questions"; t.w.dispatchEvent(new t.w.Event("hashchange"));
    const who = await t.until(() => t.doc.querySelector(".qa-who")) as any;
    expect(who.textContent).toBe("Squad rename / lead");
    expect(who.getAttribute("title")).toBe("named");
  } finally { t.close(); }
});

test("the chat title, switcher and squad panel name the squad, with the slug in the tooltip", async () => {
  const t = await open();
  try {
    await t.click(t.rowOf("Squad rename").querySelector("button.squad-chat"));
    const title = await t.until(() => t.doc.querySelector(".chat-sqbtn .chat-swlabel")) as any;
    expect(title.textContent).toBe("Squad rename");
    expect(title.getAttribute("title")).toBe("Squad rename · named");
    await t.click(t.doc.querySelector(".chat-sqbtn"));
    const items = [...t.doc.querySelectorAll(".chat-sqmenu .chat-mi")] as any[];
    const named = items.find((e) => e.textContent.includes("Squad rename"));
    expect(named.getAttribute("title")).toBe("Squad rename · named");
    expect(named.getAttribute("aria-label")).toBe("Squad rename");
    expect(items.map((e) => e.textContent.trim())).toContain("plain");
  } finally { t.close(); }
});

const openRename = async (t: Awaited<ReturnType<typeof open>>, slug = "Squad rename") => {
  const row = t.rowOf(slug), menu = row.querySelector("button.squad-menu");
  await t.click(menu);
  await t.click([...row.querySelectorAll('[role="menuitem"]')].find((b: any) => b.textContent === "Rename…"));
  return t.until(() => t.doc.querySelector(".mbox input.rename-name")) as any;
};
const type = async (t: any, input: any, v: string) => { input.value = v; input.dispatchEvent(new t.w.Event("input", { bubbles: true })); await t.wait(30); };

test("Rename… prefills the name, posts it with the slug as key, and a blank save posts an empty name", async () => {
  const t = await open();
  try {
    const input = await openRename(t);
    expect(input.value).toBe("Squad rename");
    expect(input.getAttribute("placeholder")).toBe("named");
    await type(t, input, "  New name ");
    await t.click(t.doc.querySelector(".rename-go"));
    expect(t.posts).toEqual([{ url: "api/squad-name", project: "fixture", topic: "named", name: "New name" }]);
    await t.until(() => !t.doc.querySelector(".mbox input.rename-name"));
    expect(t.doc.body.textContent).toContain("renamed — the loop applies it");
    const again = await openRename(t);
    await type(t, again, "");
    await t.click(t.doc.querySelector(".rename-go"));
    expect(t.posts[1]).toEqual({ url: "api/squad-name", project: "fixture", topic: "named", name: "" });
  } finally { t.close(); }
});

test("Enter saves, and a refused post says not sent: <reason> and keeps the dialog open with the typed text", async () => {
  const t = await open(true, () => ({ ok: false, status: 409, json: async () => ({ error: "a rename is already waiting" }) }));
  try {
    const input = await openRename(t);
    await type(t, input, "Typed");
    input.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await t.wait(80);
    expect(t.posts.length).toBe(1);
    expect(t.doc.body.textContent).toContain("not sent: a rename is already waiting");
    const still = t.doc.querySelector(".mbox input.rename-name") as any;
    expect(still).toBeTruthy();
    expect(still.value).toBe("Typed");
  } finally { t.close(); }
});

test("the Archive confirm names the squad the way the card does: name with the slug in parentheses, the slug alone without a name", async () => {
  const t = await open();
  try {
    const asks: string[] = [];
    t.w.confirm = (m: string) => { asks.push(m); return false; };
    for (const slug of ["Squad rename", "plain"]) {
      const row = t.rowOf(slug);
      await t.click(row.querySelector("button.squad-menu"));
      const arch = [...row.querySelectorAll("button")].find((b: any) => b.textContent.trim() === "Archive squad");
      await t.click(arch);
    }
    expect(asks[0].startsWith("Archive Squad rename (named)? ")).toBe(true);
    expect(asks[1].startsWith("Archive plain? ")).toBe(true);
  } finally { t.close(); }
});

test("the Questions squad filter lists display names but keeps the slug as the value; a slug in two projects stays plain", async () => {
  const t = await open();
  try {
    await t.click(t.doc.querySelector("button.q-btn"));
    const sel = await t.until(() => t.doc.querySelector("select.qf-squad")) as any;
    const opts = [...sel.querySelectorAll("option")].map((o: any) => [o.value, o.textContent]);
    expect(opts).toContainEqual(["named", "Squad rename"]);
    expect(opts).toContainEqual(["plain", "plain"]);
  } finally { t.close(); }
  const d = board(true) as any;
  d.projects = [{ label: "fixture" }, { label: "other" }];
  d.squads.push({ ...sq("named", "Other name"), label: "other" });
  const r = await mount(d, false, { "api/chat?": chat, "api/asked?": asked });
  try {
    const doc = r.window.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
    for (let i = 0; i < 100 && !doc.querySelector("button.q-btn"); i++) await wait(25);
    doc.querySelector("button.q-btn").dispatchEvent(new r.window.MouseEvent("click", { bubbles: true }));
    for (let i = 0; i < 100 && !doc.querySelector("select.qf-squad"); i++) await wait(25);
    const opts = [...doc.querySelectorAll("select.qf-squad option")].map((o: any) => [o.value, o.textContent]);
    expect(opts).toContainEqual(["named", "named"]);
  } finally { r.window.happyDOM.close(); }
});
