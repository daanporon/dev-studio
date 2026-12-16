// The focus squad's row has a moving rainbow: on that row only, still when the squad is paused or suspended or the
// device asks for reduced motion, and dark enough under the text. The class on the real page in happy-dom, the rest from the CSS.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const ROOT = join(import.meta.dir, "..", "..");
const empty = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8"));
const page = readFileSync(join(ROOT, "web/board.html"), "utf8");
const squad = (topic: string, over: any = {}) => ({ label: "fixture", topic, status: "running", display_status: "running", topic_plan: null, plans: [], members: [], units: [], ...over });

async function classes(squads: any[]) {
  const r = await mount({ ...empty, project: "fixture", projects: [{ label: "fixture" }], squads });
  try {
    expect(r.errors).toEqual([]);
    return Object.fromEntries(([...r.window.document.querySelectorAll("#squads .row.squad")] as any[])
      .map((e) => [e.id.replace("sq-fixture/", ""), ["focusrow", "still"].filter((c) => e.classList.contains(c)).join(" ")]));
  } finally { r.window.happyDOM.close(); }
}

test("only the focus squad's row has the rainbow", async () => {
  expect(await classes([squad("a", { focus: true }), squad("b")])).toEqual({ a: "focusrow", b: "" });
});

test("with no focus squad no row has it", async () => {
  expect(await classes([squad("a"), squad("b", { display_status: "paused" })])).toEqual({ a: "", b: "" });
});

for (const [name, over] of Object.entries({
  paused: { display_status: "paused", pause: { state: "paused" } },
  pausing: { display_status: "pausing", pause: { state: "pausing" } },
  "paused behind another state": { pause: { state: "paused" } },
  suspended: { status: "suspended", display_status: "suspended" },
  "on hold": { status: "on-hold", display_status: "on-hold" },
})) test(`the rainbow stands still when the squad is ${name}`, async () => {
  expect(await classes([squad("a", { focus: true, ...over })])).toEqual({ a: "focusrow still" });
});

test("a still row and reduced motion stop the animation", () => {
  expect(page).toContain(".row.focusrow.still::before{animation:none}");
  expect(page).toContain("@media (prefers-reduced-motion:reduce){.row.focusrow::before{animation:none}}");
});

test("only transform is animated, on a pseudo-element that takes no clicks", () => {
  expect(page.match(/@keyframes rainbow\{((?:[^{}]*\{[^}]*\})*)\}/)![1]).toBe("from{transform:translateX(-50%)}to{transform:none}");
  const rule = page.match(/\n\.row\.focusrow::before\{([^}]*)\}/)![1];
  expect(rule).toContain("pointer-events:none");
  expect(rule).not.toContain("filter");
});

test("the rainbow is faint, loops in 10 s, with no veil and no bright edges", () => {
  const rule = page.match(/\n\.row\.focusrow::before\{([^}]*)\}/)![1];
  expect(rule).toContain("background:linear-gradient(90deg,#ff3b5c1c,#ff8a1f1c,#f5c5181c,#2fc7741c,#1fa8f01c,#7a5cff1c,#d04cff1c,#ff3b5c1c) 0 0/50% 100%");
  expect(rule.match(/gradient/g)!.length).toBe(1);
  expect(rule).toContain("animation:rainbow 10s linear infinite");
  expect(page).not.toContain("rb-veil");
});

test("every text colour keeps 4.5:1 on every colour of the rainbow, at rest, hovered and opened", () => {
  const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const lum = (c: number[]) => c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
  const stops = page.match(/linear-gradient\(90deg,(#ff3b5c1c[^)]*)\) 0 0\/50% 100%/)![1].split(",");
  const a = 0x1c / 255;
  expect(stops.every((s) => /^#[0-9a-f]{6}1c$/.test(s))).toBe(true);
  const root = page.match(/\n:root\{([^}]*)\}/)![1];
  const own = page.match(/\n\.row\.focusrow\{([^}]*)\}/)![1];
  const colour = (name: string) => (own.match(new RegExp(`--${name}:(#[0-9a-f]{6})`)) ?? root.match(new RegExp(`--${name}:(#[0-9a-f]{6})`)))![1];
  const rows = [colour("panel"), page.match(/\n\.row\.squad:hover\{background:(#[0-9a-f]{6})/)![1], page.match(/\n\.row\.open\{[^}]*background:(#[0-9a-f]{6})/)![1]];
  expect(page).toMatch(/\.row\.focusrow\{[^}]*--dim:var\(--mut\)/);
  // Luminance is convex in sRGB, so no point between two stops is lighter than the lighter stop.
  const worst = Math.max(...rows.flatMap((bg) => stops.map((s) => lum(hex(s).map((v, i) => hex(bg)[i] * (1 - a) + v * a)))));
  for (const name of ["fg", "mut", "amber", "red", "blue", "green", "purple"]) {
    expect([name, (lum(hex(colour(name))) + 0.05) / (worst + 0.05) >= 4.5]).toEqual([name, true]);
  }
});
