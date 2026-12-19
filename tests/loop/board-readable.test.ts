// board-readable.test.ts — the board, the chat and Settings read at a glance: the two greys are at least 4.5:1 on every
// background they sit on, no text is smaller than 11px or faded with opacity, and interface icons are drawn from one
// line set (ICONS, icon()) rather than emoji, each icon-only button still named for a screen reader.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const page = readFileSync(join(import.meta.dir, "../../web/board.html"), "utf8");
const css = page.match(/<style>([\s\S]*?)<\/style>/)![1];
const script = page.slice(page.indexOf("</style>"));
// Comments may name an emoji or an old size; only code counts. A comment starts its line here.
const code = (s: string) => s.replace(/^\s*\/\*[\s\S]*?\*\//gm, "").replace(/^\s*\/\/.*$/gm, "");

const rootVars = Object.fromEntries([...css.match(/:root\{([\s\S]*?)\}/)![1].matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]));
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("Dim and Muted are each at least 4.5:1 on Night, Panel and Panel 2", () => {
  for (const fg of ["dim", "mut"]) for (const bg of ["bg", "panel", "panel2"]) {
    expect(rootVars[fg]).toMatch(/^#/);
    expect({ fg, bg, ratio: ratio(rootVars[fg], rootVars[bg]) >= 4.5 }).toEqual({ fg, bg, ratio: true });
  }
  // The old Dim fails, so the check above can.
  expect(ratio("#5d6573", rootVars.bg)).toBeLessThan(4.5);
});

test("no font size under 11px, in the stylesheet or in an inline style", () => {
  const sizes = [
    ...[...code(css).matchAll(/font-size\s*:\s*([\d.]+)(px|em|rem|%)?/g)].map((m) => m[0]),
    ...[...code(css).matchAll(/font\s*:[^;}]*?([\d.]+)(px|em|rem|%)/g)].map((m) => m[0]),
    ...[...code(script).matchAll(/fontSize\s*:\s*"?([\d.]+)(px|em|rem|%)?/g)].map((m) => m[0]),
    ...[...code(script).matchAll(/font-size\s*:\s*([\d.]+)(px|em|rem|%)?/g)].map((m) => m[0]),
  ];
  expect(sizes.length).toBeGreaterThan(100);
  const small = sizes.filter((s) => {
    const [, n, unit = "px"] = s.match(/([\d.]+)(px|em|rem|%)?$/)!;
    // font-size:0 hides a dot's text; it shows no letters at all.
    return Number(n) !== 0 && (unit !== "px" || Number(n) < 11);
  });
  expect(small).toEqual([]);
});

test("text is not faded: opacity below 1 is only on disabled controls and chart bars", () => {
  // A working robot's bulb, rays, spark and bubbles, a limited robot's battery, and the Studio's halo, are drawings with no text: they dim and vanish on purpose.
  const text = code(css).replace(/@keyframes rb-(bulb|rays|spark|bub|halo|hf|batt)\{(?:[^{}]*\{[^}]*\})*\}/g, "").replace(".rb-rays,.rb-spark,.rb-bub>*{opacity:0}", "")
    .replace(/\.rb-halo\{[^}]*\}/, "");
  const faded = [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => /(^|;)opacity:\s*(0?\.\d+|0)\b/.test(m[2]))
    .map((m) => m[1].trim())
    .filter((sel) => !sel.split(",").every((s) => /:disabled|\[disabled\]/.test(s)) && !/^\.flow-bars \.m$|^\.chat-sizer:hover/.test(sel));
  expect(faded).toEqual([]);
});

test("no emoji in the page's code: interface icons come from ICONS, drawn as lines", () => {
  // Two the loop writes into its own data are matched, not shown: a tier's ` ⚠…` suffix and the `⚠ settled` state.
  const shown = code(page).replace(/ ⚠\\S\+\$/g, "").replace(/"⚠ settled"/g, "");
  const left = [...shown.matchAll(/\p{Emoji}/gu)].map((m) => m[0]).filter((c) => !/^[0-9#*↗]$/.test(c));
  expect(left).toEqual([]);
  expect(page).toContain("const ICONS = {");
  expect(page).toMatch(/const setIcon = \(k\) => icon\(k, null, "set-ico"\);/);
  for (const k of [...page.matchAll(/\bicon\("([\w-]+)"/g)].map((m) => m[1])) expect(page).toMatch(new RegExp(`\\n  (${k}|"${k}"): '|ICONS\\.${k} = `));
});

test("every icon-only button or link has an aria-label", () => {
  const onlyIcon = [...script.matchAll(/\$\{icon\([^)]*\)\}(?=<\/button>|<\/a>|<span class="hlbl">)/g)];
  expect(onlyIcon.length).toBeGreaterThan(4);
  for (const m of onlyIcon) {
    const before = script.slice(0, m.index), open = Math.max(before.lastIndexOf("<button"), before.lastIndexOf("<a "));
    const tag = script.slice(open, m.index);
    expect({ at: tag.slice(0, 60), labelled: tag.includes("aria-label=") }).toEqual({ at: tag.slice(0, 60), labelled: true });
  }
});

test("the icon helper hides an icon from screen readers unless it is given a label", () => {
  const line = page.match(/const icon = [^\n]+/)![0];
  expect(line).toContain('aria-hidden=${label ? undefined : "true"}');
  expect(line).toContain('role=${label ? "img" : undefined}');
  expect(line).toContain("aria-label=${label || undefined}");
});
