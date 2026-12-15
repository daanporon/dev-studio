// Every https:// script and stylesheet the board pages load is pinned: an exact version, a sha384 `integrity` that matches
// the same file under node_modules (the dev dependencies pin the same versions), and `crossorigin`. A script loaded from
// code (`import("https://…")`, or a script element made by the page) is held to the same rule.
// Update a hash: docs/scripts.md, "Verify detail", "Pinned CDN scripts".
import { test, expect } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");
const web = join(root, "web");
const pages = readdirSync(web).filter((f) => f.endsWith(".html"));

// CDN URL -> the file under node_modules that holds the same bytes.
const LOCAL: Record<string, string> = {
  "react": "react/umd/react.production.min.js",
  "react-dom": "react-dom/umd/react-dom.production.min.js",
  "htm": "htm/dist/htm.umd.js",
  "markdown-it": "markdown-it/dist/browser/markdown-it.umd.min.js",
  "mermaid": "mermaid/dist/mermaid.min.js",
  // A package the pages load more than one file of: keyed by package and path.
  "@xterm/xterm/lib/xterm.js": "@xterm/xterm/lib/xterm.js",
  "@xterm/xterm/css/xterm.css": "@xterm/xterm/css/xterm.css",
  "@xterm/addon-fit": "@xterm/addon-fit/lib/addon-fit.js",
};
// The one exemption: the font service answers with CSS that depends on the browser, so no hash can fit it. A stylesheet
// restyles the page but runs no code.
const EXEMPT = (url: string) => url.startsWith("https://fonts.googleapis.com/");

const sri = (file: string) => "sha384-" + createHash("sha384").update(readFileSync(join(root, "node_modules", file))).digest("base64");
const pkgOf = (url: string) => /^https:\/\/(?:unpkg\.com|cdn\.jsdelivr\.net\/npm)\/((?:@[^/@]+\/)?[^/@]+)@([^/]+)\/(.+)$/.exec(url);

export type Pin = { page: string; line: number; url: string; tag: string };

// Each pinned tag: an HTML <script src> / <link rel=stylesheet>, or the page code that makes a script element.
export function pins(page: string, text: string): { tags: Pin[]; problems: string[] } {
  const tags: Pin[] = [], problems: string[] = [];
  const lines = text.split("\n");
  lines.forEach((ln, i) => {
    const at = `${page}:${i + 1}`;
    if (/\bimport\(\s*["'`]https?:/.test(ln)) problems.push(`${at}: dynamic import() of a URL takes no integrity`);
    for (const m of ln.matchAll(/<(script|link)\b[^>]*>/g)) {
      const tag = m[0];
      const url = /(?:src|href)="(https?:\/\/[^"]+)"/.exec(tag)?.[1];
      if (!url) continue;
      if (m[1] === "link" && !/rel="stylesheet"/.test(tag)) continue;
      tags.push({ page, line: i + 1, url, tag });
    }
  });
  // A script element built in code: its src, integrity and crossOrigin sit together.
  for (const m of text.matchAll(/\.src\s*=\s*"(https?:\/\/[^"]+)"/g)) {
    const line = text.slice(0, m.index).split("\n").length;
    const near = text.slice(Math.max(0, m.index! - 300), m.index! + 600);
    tags.push({ page, line, url: m[1], tag: `src="${m[1]}"` + (/\.integrity\s*=\s*"(sha384-[^"]+)"/.exec(near) ? ` integrity="${/\.integrity\s*=\s*"(sha384-[^"]+)"/.exec(near)![1]}"` : "") + (/\.crossOrigin\s*=\s*"anonymous"/.test(near) ? ' crossorigin="anonymous"' : "") });
  }
  return { tags, problems };
}

export function check(t: Pin): string[] {
  const at = `${t.page}:${t.line} ${t.url}`;
  if (EXEMPT(t.url)) return [];
  const bad: string[] = [];
  const p = pkgOf(t.url);
  if (!p) return [`${at}: not an unpkg or jsdelivr package URL`];
  if (!/^\d+\.\d+\.\d+$/.test(p[2])) bad.push(`${at}: version "${p[2]}" is not exact`);
  const got = /integrity="(sha384-[^"]+)"/.exec(t.tag)?.[1];
  if (!got) bad.push(`${at}: no sha384 integrity`);
  if (!/crossorigin(="anonymous")?(\s|>|$)/.test(t.tag)) bad.push(`${at}: no crossorigin`);
  const local = LOCAL[`${p[1]}/${p[3]}`] ?? LOCAL[p[1]];
  if (!local) bad.push(`${at}: package ${p[1]} has no node_modules file in LOCAL`);
  else if (got && got !== sri(local)) bad.push(`${at}: integrity does not match node_modules/${local}`);
  return bad;
}

test("every https script and stylesheet in web/*.html is pinned and matches node_modules", () => {
  expect(pages.length).toBeGreaterThan(0);
  const all: string[] = [];
  let n = 0;
  for (const f of pages) {
    const { tags, problems } = pins(f, readFileSync(join(web, f), "utf8"));
    all.push(...problems);
    for (const t of tags) { n++; all.push(...check(t)); }
  }
  expect(all).toEqual([]);
  expect(n).toBeGreaterThanOrEqual(9); // four scripts, mermaid, the font stylesheet; the terminal's two scripts and stylesheet
});

test("the terminal page loads xterm and its fit addon pinned", () => {
  const { tags } = pins("terminal.html", readFileSync(join(web, "terminal.html"), "utf8"));
  expect(tags.map((t) => t.url)).toEqual([
    "https://unpkg.com/@xterm/xterm@6.0.0/css/xterm.css",
    "https://unpkg.com/@xterm/xterm@6.0.0/lib/xterm.js",
    "https://unpkg.com/@xterm/addon-fit@0.11.0/lib/addon-fit.js",
  ]);
  for (const t of tags) expect(check(t)).toEqual([]);
});

test("the node_modules versions are the CDN versions", () => {
  const tags = pages.flatMap((f) => pins(f, readFileSync(join(web, f), "utf8")).tags);
  for (const t of tags) {
    const p = pkgOf(t.url);
    if (!p) continue;
    const pkg = JSON.parse(readFileSync(join(root, "node_modules", p[1], "package.json"), "utf8"));
    expect(`${p[1]}@${pkg.version}`).toBe(`${p[1]}@${p[2]}`);
  }
});

test("a changed hash character, a missing integrity or a floating version fails", () => {
  const url = "https://unpkg.com/htm@3.1.1/dist/htm.umd.js";
  const good = sri(LOCAL.htm);
  const tag = (extra: string, u = url) => ({ page: "t.html", line: 1, url: u, tag: `<script src="${u}" ${extra}></script>` });
  expect(check(tag(`integrity="${good}" crossorigin`))).toEqual([]);
  const flipped = good.slice(0, -3) + (good.at(-3) === "A" ? "B" : "A") + good.slice(-2);
  expect(check(tag(`integrity="${flipped}" crossorigin`)).join()).toContain("does not match");
  expect(check(tag("crossorigin")).join()).toContain("no sha384 integrity");
  expect(check(tag(`integrity="${good}"`)).join()).toContain("no crossorigin");
  expect(check(tag(`integrity="${good}" crossorigin`, "https://unpkg.com/htm@3/dist/htm.umd.js")).join()).toContain("not exact");
});

test("a dynamic import of a URL is refused, naming the line", () => {
  const { problems } = pins("t.html", 'a\nconst m = await import("https://cdn.jsdelivr.net/npm/x@1.0.0/x.mjs");');
  expect(problems[0]).toContain("t.html:2");
});

test("the lazily loaded mermaid script element carries the hash of the node_modules file", async () => {
  const text = readFileSync(join(web, "board.html"), "utf8");
  const { tags } = pins("board.html", text);
  const m = tags.find((t) => t.url.includes("mermaid"));
  expect(m).toBeTruthy();
  expect(m!.tag).toContain(sri(LOCAL.mermaid));
});
