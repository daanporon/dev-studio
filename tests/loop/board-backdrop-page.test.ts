// chat-mode-squad-switching-fullscreen U10: a box closes only on a click that starts and ends outside it, on the mounted page.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const board = { ...empty, project: "fixture", page_version: "v1", as_of: { accounts: Math.floor(Date.now() / 1000) },
  squads: [{ label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [], units: [],
    members: [{ role: "thinker", label: "thinker", wt: "wt-t", state: "working" }] }] };

async function open() {
  const r = await mount(board, false, { "api/chat?": { agent: "claude", source: "transcript", working: false, updated_at: 1, turns: [], sends: [], crew: [] },
    "api/asked?": { asked: [], older: null } });
  const w = r.window, doc = w.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  w.matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} });
  const fire = async (el: any, type: string) => { el.dispatchEvent(new w.MouseEvent(type, { bubbles: true })); await wait(40); };
  const until = async (f: () => any) => { for (let i = 0; i < 200 && !f(); i++) await wait(25); if (!f()) throw new Error("page never showed it"); return f(); };
  return { r, w, doc, fire, until, close: () => w.happyDOM.close() };
}
type Page = Awaited<ReturnType<typeof open>>;

const boxes: [string, string, string, (t: Page) => Promise<void>][] = [
  ["the chat", ".chat-modal", ".chat-modal .chat-in", async (t) => {
    const sec = await t.until(() => t.doc.getElementById("squads"));
    if (!sec.open) { sec.open = true; sec.dispatchEvent(new t.w.Event("toggle")); }
    await t.fire(await t.until(() => t.doc.querySelector("button.squad-chat")), "click");
  }],
  ["the Questions box", "#questions", "#questions .mbox", async (t) => { t.w.location.hash = "#questions"; t.w.dispatchEvent(new t.w.Event("hashchange")); }],
];

for (const [name, modal, inside, show] of boxes) {
  test(`${name}: a drag across the box's edge leaves it open; a press and release outside close it`, async () => {
    const t = await open();
    try {
      await show(t);
      await t.until(() => t.doc.querySelector(inside));
      const backdrop = t.doc.querySelector(modal), within = t.doc.querySelector(inside);
      // Pressed inside, released outside: the browser clicks the common ancestor, the backdrop.
      await t.fire(within, "pointerdown"); await t.fire(backdrop, "pointerup"); await t.fire(backdrop, "click");
      expect(t.doc.querySelector(modal)).not.toBeNull();
      // Pressed outside, released inside.
      await t.fire(backdrop, "pointerdown"); await t.fire(within, "pointerup"); await t.fire(backdrop, "click");
      expect(t.doc.querySelector(modal)).not.toBeNull();
      await t.fire(backdrop, "pointerdown"); await t.fire(backdrop, "pointerup"); await t.fire(backdrop, "click");
      expect(t.doc.querySelector(modal)).toBeNull();
      expect(t.r.errors).toEqual([]);
    } finally { await t.close(); }
  });
}

test("every .modal backdrop asks backdropHit", () => {   // the Settings page fills the window: it has no backdrop
  const page = readFileSync(join(root, "web/board.html"), "utf8");
  const opening = page.split("\n").filter((l) => /<div class="modal[ "]/.test(l));
  expect(opening.length).toBeGreaterThan(0);
  expect(opening.filter((l) => !l.includes("backdropHit(e)") && !l.includes('id="settings"'))).toEqual([]);
});
