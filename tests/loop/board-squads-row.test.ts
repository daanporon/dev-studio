// The Squads row (move-questions-drop-filters U1): no squad filters, and Questions with its "N new" chip sits there
// instead of in the top bar. The real page mounted in happy-dom on a fixture board.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const ROOT = join(import.meta.dir, "..", "..");
const empty = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8"));
const squad = (topic: string, status: string) => ({ label: "fixture", topic, status, display_status: status, topic_plan: null, plans: [], members: [], units: [] });
const item = { squad: "asking", label: "fixture", kind: "question", card_squad: null, id: "q1", title: "T", titled: true, text: "T", choices: [], options: [], act: null, age_min: 3, about: null, from: "lead" };
const board = (project: string, needs: any[]) => ({ ...empty, project, new_answers: 1, projects: [{ label: "fixture" }],
  header: { ...empty.header, needs: needs.length, blocking: 0, quiet: 1 }, needs_you: needs, loop_notes: [],
  squads: [squad("asking", "waiting-on-you"), squad("busy", "running")] });
const wait = (ms: number) => new Promise((x) => setTimeout(x, ms));

async function page(b: any) {
  const r = await mount(b, false, { "api/asked?": { rows: [], more: null } }, (w) => {
    w.sessionStorage.setItem("b:filter", JSON.stringify("needs"));
    w.localStorage.setItem("b:filter", JSON.stringify("needs"));
  });
  const w = r.window, doc = w.document;
  const scrolled: string[] = [];
  w.HTMLElement.prototype.scrollIntoView = function (this: any) { scrolled.push(this.id); };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(60); };
  const q = (sel: string) => doc.querySelector(sel), qa = (sel: string) => [...doc.querySelectorAll(sel)] as any[];
  const tile = () => qa(".tiles .tile").find((t) => t.querySelector(".tl").textContent === "Needs you");
  const rows = () => qa("#squads .row.squad").map((e) => e.id);
  return { r, w, doc, q, qa, click, tile, rows, scrolled, close: () => w.happyDOM.close() };
}

test("Questions sits in the Squads row, there are no filter chips, and an old stored filter hides no squad", async () => {
  const t = await page(board("fixture", [item]));
  try {
    expect(t.q('.hdr [data-q="open"]')).toBeNull();
    expect(t.q('.sqctl [data-q="open"] [data-q="chip"]').textContent).toBe("1 new");
    expect(t.qa(".sqctl .chip").length).toBe(0);
    expect(t.rows()).toEqual(["sq-fixture/asking", "sq-fixture/busy"]);
    await t.click(t.q('.sqctl [data-q="open"]'));
    expect(t.q("#questions")).not.toBeNull();
    expect(t.r.errors).toEqual([]);
  } finally { t.close(); }
});

test("the Needs-you tile scrolls to the list and keeps every squad; the tile details are plain text", async () => {
  const t = await page(board("fixture", [item]));
  try {
    expect(t.tile().getAttribute("title")).toBe("Jump to the questions that need you");
    expect(t.tile().hasAttribute("aria-pressed")).toBe(false);
    await t.click(t.tile());
    expect(t.scrolled).toEqual(["needs"]);
    expect(t.rows().length).toBe(2);
    expect(t.qa(".tiles .lnk").length).toBe(0);
    expect(t.tile().querySelector(".td .red").textContent).toBe("1 Leads stuck");
  } finally { t.close(); }
});

test("with nothing in the list the Needs-you tile is not a button", async () => {
  const t = await page(board("fixture", []));
  try { expect(t.tile().tagName).not.toBe("BUTTON"); } finally { t.close(); }
});

test("folded, the Squads line says the new answers", async () => {
  const t = await page(board("fixture", [item]));
  try {
    const d = t.q("#squads");
    expect(t.q("#squads > summary").textContent).not.toContain("new answer");
    d.open = false; d.dispatchEvent(new t.w.Event("toggle")); await wait(60);
    expect(t.q("#squads > summary").textContent).toContain("1 new answer");
  } finally { t.close(); }
});

test("the all-projects board has Questions in the Squads row too, without the project buttons", async () => {
  const t = await page(board("", [item]));
  try {
    expect(t.q('.sqctl [data-q="open"]')).not.toBeNull();
    expect(t.q('.sqctl [data-q="open"]').parentElement.querySelectorAll("button").length).toBe(1);
  } finally { t.close(); }
});
