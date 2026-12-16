// The Start squad brief box starts at 5 rows and its height follows its text, on the real page mounted in happy-dom.
// happy-dom lays nothing out, so scrollHeight is stubbed from the line count; the 16-line / 45% maximum is the CSS max-height
// pinned here, and tests/browser/board-phone.ts (start-squad-long) measures it in a real browser.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const page = readFileSync(join(root, "web/board.html"), "utf8");
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const board = { ...empty, project: "fixture", page_version: "v1", projects: [{ label: "fixture", studio_backend: "orca" }] };

test("the brief box is small when empty, takes its text's height, and shrinks when text is deleted", async () => {
  const r = await mount(board, false);
  const w = r.window, doc = w.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  w.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "{}" });
  try {
    Object.defineProperty(w.HTMLTextAreaElement.prototype, "scrollHeight", { configurable: true, get() { return 20 * Math.max(5, String((this as any).value).split("\n").length); } });
    const until = async (f: () => any) => { for (let i = 0; i < 200 && !f(); i++) await wait(25); if (!f()) throw new Error("page never showed it"); return f(); };
    const open = await until(() => [...doc.querySelectorAll("button")].find((b: any) => b.textContent.trim() === "Start squad")) as any;
    open.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    const box = await until(() => doc.querySelector(".start-text")) as any;
    const set = async (v: string) => { box.value = v; box.dispatchEvent(new w.Event("input", { bubbles: true })); await wait(40); return box.style.height; };
    await wait(40);
    expect(box.getAttribute("rows")).toBe("5");
    expect(box.style.height).toBe("102px");
    expect(await set(Array(30).fill("x").join("\n"))).toBe("602px");
    expect(await set("x")).toBe("102px");
  } finally { w.happyDOM.close(); }
});

test("the brief box stops at 16 lines or 45% of the visible screen, scrolls, and has no resize handle", () => {
  const rule = page.split("\n").find((l) => l.startsWith("textarea.pf-in.start-text{"))!;
  expect(rule).toContain("max-height:min(calc(16 * 1.45em + 14px),calc(var(--vvh,100dvh) * .45))");
  expect(rule).toContain("overflow-y:auto");
  expect(rule).toContain("resize:none");
});
