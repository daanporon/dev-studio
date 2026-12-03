// board-self-review.test.ts — self-review U3: Settings → General's Self-review row on the real board page in
// happy-dom: the off|on switch with its kind hint, the start button only while on, its states, and the 409 toast.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const ROOT = join(import.meta.dir, "..", "..");
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));

async function settings(self_review: Record<string, unknown>, answer: (url: string) => { status: number; body: unknown } = () => ({ status: 200, body: { ok: true } })) {
  const board = { ...JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8")), project: "p", page_version: "v1" };
  const row = { group: "Self-review", key: "self_review", comment: "weekly look back", value: self_review.on ? "on" : "off", allowed: ["off", "on"], source: "default", env: "" };
  const r = await mount(board, false, { "api/limits": { limits: [row], groups: ["Self-review"], self_review: { open: null, starting: false, ...self_review } } });
  const w = r.window, doc = w.document, posts: { url: string; body: unknown }[] = [], base = w.fetch;
  w.fetch = async (url: string, init?: any) => {
    if (init?.method !== "POST") return base(url, init);
    posts.push({ url, body: JSON.parse(init.body) });
    const a = answer(url);
    return { ok: a.status < 400, status: a.status, json: async () => a.body };
  };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await tick(); };
  await click([...doc.querySelectorAll("button")].find((b: any) => b.textContent.includes("Settings")));
  const cat = doc.querySelector("#settings details.set-cat") as any;
  cat.open = true; cat.dispatchEvent(new w.Event("toggle")); await tick();
  const el = (sel: string) => doc.querySelector("#settings " + sel) as any;
  return { r, w, doc, posts, click, el };
}

test("off: the switch and its kind hint, no button", async () => {
  const p = await settings({ kind: "project", on: false });
  expect([...p.el("tbody select").options].map((o: any) => o.textContent)).toEqual(["off", "on"]);
  expect(p.el(".self-review").textContent).toBe("reviews this project");
  expect(p.el(".sr-start")).toBeNull();
  expect(p.r.errors).toEqual([]);
});

test("on: the start button posts, and a 409 refusal shows as a toast", async () => {
  const why = "a self-review is already starting: p/self-review-2026-12-03";
  const p = await settings({ kind: "dev-studio", on: true }, () => ({ status: 409, body: { error: why } }));
  expect(p.el(".self-review .set-note").textContent).toBe("reviews dev-studio");
  expect(p.el(".sr-start").textContent).toBe("Start a self-review now");
  expect(p.el(".sr-start").disabled).toBe(false);
  await p.click(p.el(".sr-start"));
  expect(p.posts).toEqual([{ url: "api/self-review", body: { project: "p" } }]);
  expect(p.doc.body.textContent).toContain(why);
  expect(p.r.errors).toEqual([]);
});

test("starting, then an open round: the button is disabled and names it, with a link", async () => {
  const s = await settings({ kind: "dev-studio", on: true, starting: true });
  expect([s.el(".sr-start").textContent, s.el(".sr-start").disabled]).toEqual(["starting…", true]);
  const o = await settings({ kind: "dev-studio", on: true, open: { project: "p", topic: "self-review-2026-12-03" } });
  expect([o.el(".sr-start").textContent, o.el(".sr-start").disabled]).toEqual(["review open: self-review-2026-12-03", true]);
  await o.click(o.el(".sr-show"));
  expect(o.doc.querySelector("#settings")).toBeNull();
  expect(o.r.errors).toEqual([]);
});
