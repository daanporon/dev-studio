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

test("every text colour keeps 4.5:1 on every colour of the veiled rainbow", () => {
  const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const lum = (c: number[]) => c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
  const stops = page.match(/linear-gradient\(90deg,(#ff3b5c[^)]*)\) 0 0\/50% 100%/)![1].split(",");
  const veils = [...page.matchAll(/--rb-veil:rgba\((\d+),(\d+),(\d+),(\.\d+)\)/g)].map((m) => m.slice(1).map(Number));
  expect(veils.length).toBe(2);
  const root = page.match(/\n:root\{([^}]*)\}/)![1];
  expect(page).toMatch(/\.row\.focusrow\{[^}]*--dim:var\(--mut\)/);
  // Luminance is convex in sRGB, so no point between two stops is lighter than the lighter stop.
  const worst = Math.max(...veils.flatMap(([r, g, b, a]) => stops.map((s) => lum(hex(s).map((v, i) => [r, g, b][i] * a + v * (1 - a))))));
  for (const name of ["fg", "mut", "amber", "red", "blue", "green", "purple"]) {
    const l = lum(hex(root.match(new RegExp(`--${name}:(#[0-9a-f]{6})`))![1]));
    expect([name, (l + 0.05) / (worst + 0.05) >= 4.5]).toEqual([name, true]);
  }
});
