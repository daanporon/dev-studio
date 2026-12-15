// board-self-review.test.ts — self-review U3: Settings → Self-review's row on the real board page in
// happy-dom: the off|on switch with its kind hint, the start button only while on, its states, and the 409 toast;
// U4: the weekly card's review_time and review_days in that row, and both forms of the card under Needs-you.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount, until } from "./board-mount";
import { keys } from "./board-settings-dom";

const ROOT = join(import.meta.dir, "..", "..");
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));

async function settings(self_review: Record<string, unknown>, answer: (url: string) => { status: number; body: unknown } = () => ({ status: 200, body: { ok: true } }), more: Record<string, unknown>[] = []) {
  const board = { ...JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8")), project: "p", page_version: "v1" };
  const row = { group: "Self-review", key: "self_review", comment: "weekly look back", value: self_review.on ? "on" : "off", allowed: ["off", "on"], source: "default", env: "" };
  const r = await mount(board, false, { "api/limits": { limits: [row, ...more], groups: ["Self-review"], self_review: { open: null, starting: false, ...self_review } } });
  const w = r.window, doc = w.document, posts: { url: string; body: unknown }[] = [], base = w.fetch;
  w.fetch = async (url: string, init?: any) => {
    if (init?.method !== "POST") return base(url, init);
    posts.push({ url, body: JSON.parse(init.body) });
    const a = answer(url);
    return { ok: a.status < 400, status: a.status, json: async () => a.body };
  };
  // A function waits for the element it finds, an element is clicked at once.
  const click = async (el: any) => { el = typeof el === "function" ? await until(el) : el; el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await tick(); };
  await click(() => [...doc.querySelectorAll("button")].find((b: any) => b.textContent.includes("Settings")));
  await click(() => [...doc.querySelectorAll("#settings .set-tab")].find((b: any) => b.textContent === "Self-review"));
  const el = (sel: string) => doc.querySelector("#settings " + sel) as any;
  await until(() => el('.srow[data-key="self_review"] .srow-ctl select'));   // the rows come with the limits read
  return { r, w, doc, posts, click, el };
}

test("off: the switch and its kind hint, no button", async () => {
  const p = await settings({ kind: "project", on: false });
  expect([...p.el('.srow[data-key="self_review"] .srow-ctl select').options].map((o: any) => o.textContent)).toEqual(["off", "on"]);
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

const weekly = [["review_time", "off", "off or HH:MM (24h), e.g. 08:30"], ["review_days", "mon", "daily, mon-fri, or mon,wed,fri"]]
  .map(([key, value, hint]) => ({ group: "Self-review", key, value, hint, comment: "", allowed: null, source: "default", env: "" }));

test("on: the weekly card's time and days are edited in the row and saved; off: not shown", async () => {
  const off = await settings({ kind: "project", on: false }, undefined, weekly);
  expect(off.el('input[aria-label="review_time"]')).toBeNull();
  expect(keys(off.doc)).toEqual(["self_review"]);
  const p = await settings({ kind: "project", on: true, next: null }, undefined, weekly);
  expect(keys(p.doc)).toEqual(["self_review"]);
  expect(p.el('.srow.block[data-key="self_review"] .self-review')).not.toBeNull();   // the card spans the row's width
  expect(p.el(".self-review .sr-next").textContent).toBe("no weekly card");
  for (const [key, value] of [["review_time", "08:30"], ["review_days", "mon,thu"], ["review_days", "mon"]]) {
    const input = p.el(`.self-review input[aria-label="${key}"]`);
    expect(input.type).toBe("text");
    input.value = value; input.dispatchEvent(new p.w.Event("input", { bubbles: true })); await tick();
    input.dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); await tick();
  }
  expect(p.posts.map((x) => x.body)).toEqual([{ project: "p", key: "review_time", value: "08:30" }, { project: "p", key: "review_days", value: "mon,thu" }, { project: "p", key: "review_days", value: "mon" }]);
  const next = await settings({ kind: "project", on: true, next: Math.floor(Date.now() / 1000) + 86_400 }, undefined, weekly);
  expect(next.el(".self-review .sr-next").textContent).toStartWith("next weekly card ");
  expect(p.r.errors).toEqual([]);
});

const needs = (options: string[]) => ({ squad: "_studio", label: "p", kind: "studio", card: "self-review", id: "sweep-review-2026-12-07-1", from: "Studio", title: "Self-review due", titled: true,
  text: "Self-review due: window 2026-11-30 to 2026-12-07.", options, choices: options.map((label) => ({ label, does: null })), acts_on_answer: true, when: null, age_min: 1, since: "2026-12-07T08:30:00Z", place: "needs" });

for (const [form, options, labels] of [["due", ["Start review", "Skip"], ["Start review", "Skip this week"]], ["refused", ["Skip"], ["Skip this week"]]] as const) {
  test(`Needs-you: the ${form} card shows ${labels.join(" and ")}, and a press answers it`, async () => {
    const board = { ...JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8")), project: "p", page_version: "v1", needs_you: [needs([...options])], needs_count: 1 };
    const r = await mount(board, false, {});
    const w = r.window, doc = w.document, posts: unknown[] = [], base = w.fetch;
    w.fetch = async (url: string, init?: any) => {
      if (init?.method !== "POST") return base(url, init);
      posts.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    const buttons = () => ([...doc.querySelectorAll("button")] as any[]).filter((b) => /^(Start review|Skip this week|Dismiss)$/.test(b.textContent.trim()));
    expect(buttons().map((b) => b.textContent.trim())).toEqual([...labels]);
    buttons()[0].dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await tick();
    expect(posts).toEqual([{ url: "api/answer", body: expect.objectContaining({ project: "p", topic: "_studio", id: "sweep-review-2026-12-07-1", answer: form === "due" ? "Start review" : "Skip" }) }]);
    expect(r.errors).toEqual([]);
  });
}
