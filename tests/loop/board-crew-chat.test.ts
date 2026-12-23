// The crew row's chat button, left of its ⋯, opens the Chat panel on that member; mounted on the real page.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const members = [
  { wt: "wt-lead", label: "lead", role: "lead", state: "working", unread: 0, reply_due: 0, reply_at: null },
  { wt: "wt-b", label: "builder-u1", role: "builder", state: "working", unread: 0, reply_due: 0, reply_at: null },
  { wt: null, label: "gone", role: "tester", state: "working", unread: 0, reply_due: 0, reply_at: null },
];
const board = {
  ...empty, project: "fixture", page_version: "v1", as_of: { accounts: Math.floor(Date.now() / 1000) },
  squads: [{ label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [], members, units: [] }],
};
const key = (wt: string) => "api/chat?project=fixture&topic=sq&wt=" + wt;
const chat = (who: string) => ({ agent: "claude", source: "transcript", working: false, updated_at: 1, turns: [{ role: "assistant", text: who + " says hi", at: 1 }], sends: [], crew: members.filter((m) => m.wt) });

async function open() {
  const r = await mount(board, false, { [key("wt-lead")]: chat("lead"), [key("wt-b")]: chat("builder") });
  const w = r.window, doc = w.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  w.matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} });
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(40); };
  const until = async (f: () => any) => { for (let i = 0; i < 200 && !f(); i++) await wait(25); if (!f()) throw new Error("page never showed it"); return f(); };
  const sec = await until(() => doc.getElementById("squads"));
  if (!sec.open) { sec.open = true; sec.dispatchEvent(new w.Event("toggle")); await wait(40); }
  await click(await until(() => doc.querySelector(".row.squad")));
  await until(() => doc.querySelector(".crew .m:not(.head)"));
  const row = (label: string) => [...doc.querySelectorAll(".crew .m:not(.head)")].find((x: any) => x.querySelector(".nm").getAttribute("title") === label) as any;
  const buttons = (label: string) => [...row(label).querySelectorAll(".ovr > button, .ovr > .acts > button")].map((b: any) => b.getAttribute("aria-label"));
  return { r, w, doc, click, until, row, buttons, close: () => w.happyDOM.close() };
}

test("a crew row has chat then ⋯, and no chat button without a worktree", async () => {
  const t = await open();
  try {
    expect(t.buttons("lead")).toEqual(["Chat with lead", "Actions for lead"]);
    expect(t.buttons("builder-u1")).toEqual(["Chat with builder-u1", "Actions for builder-u1"]);
    expect(t.row("gone").querySelectorAll(".member-chat").length).toBe(0);
  } finally { await t.close(); }
});

test("one click opens the chat on that member with the focus in the panel", async () => {
  const t = await open();
  try {
    const btn = t.row("builder-u1").querySelector(".member-chat");
    expect(btn?.getAttribute("title")).toBe("Chat with builder-u1");
    await t.click(btn);
    await t.until(() => t.doc.querySelector(".chat-turn.agent")?.textContent.includes("builder says hi"));
    expect(t.r.urls).toContain(key("wt-b"));
    expect(t.r.urls).not.toContain(key("wt-lead"));
    expect(t.doc.querySelector(".chat-modal").contains(t.doc.activeElement)).toBe(true);
  } finally { await t.close(); }
});

test("the ⋯ menu of a crew row has no chat item", async () => {
  const t = await open();
  try {
    await t.click(t.row("builder-u1").querySelector('[aria-label="Actions for builder-u1"]'));
    const items = [...t.row("builder-u1").querySelectorAll('[role="menuitem"]')].map((x: any) => x.textContent.trim());
    expect(items.length).toBeGreaterThan(0);
    expect(items.filter((x) => x === "chat").length).toBe(0);
  } finally { await t.close(); }
});
