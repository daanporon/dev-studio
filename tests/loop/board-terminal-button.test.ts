// board-terminal-button.test.ts — the board header's Terminal link (plan U4): shown when board.json says the web
// terminal is on and the page was not opened on the server itself (where the access check refuses every attach),
// a 44 px header icon like its neighbours, and nothing else on the page changes. The real page runs in happy-dom.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount, until } from "./board-mount";

const ROOT = join(import.meta.dir, "..", "..");
const PAGE = readFileSync(join(ROOT, "web/board.html"), "utf8");

async function start(terminal: boolean, url = "http://laptop.tail.example:8080/") {
  const board = { ...JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8")), project: "p", page_version: "v1", terminal };
  const r = await mount(board, false, {}, (w) => w.happyDOM.setURL(url));
  await until(() => r.root.querySelector(".set-open"));
  return r;
}
const link = (r: Awaited<ReturnType<typeof start>>) => r.root.querySelector(".bhdr > a.term-btn") as any;
// The header's other controls, by their class and label.
const others = (r: Awaited<ReturnType<typeof start>>) =>
  [...r.root.querySelectorAll(".bhdr > *")].filter((e: any) => !e.classList.contains("term-btn")).map((e: any) => `${e.tagName}.${e.className} ${e.getAttribute("aria-label") ?? ""}`);

test("on, from a laptop: a Terminal header icon that opens the terminal page", async () => {
  const r = await start(true);
  const a = link(r);
  expect(a).toBeTruthy();
  expect(a.getAttribute("href")).toBe("terminal");
  expect(a.getAttribute("aria-label")).toBe("Terminal");
  // The header's icon size: `.bhdr>.btn.sm.ico` is 44 by 44 px.
  expect(a.className.split(" ")).toEqual(expect.arrayContaining(["btn", "sm", "ico"]));
  expect(PAGE).toMatch(/\.bhdr>\.btn\.sm\.ico\{[^}]*width:44px;height:44px/);
  expect(r.errors).toEqual([]);
});

test("off, or opened on the server itself: no Terminal link", async () => {
  expect(link(await start(false))).toBeNull();
  for (const url of ["http://127.0.0.1:8080/", "http://localhost:8080/", "http://[::1]:8080/"]) expect(link(await start(true, url))).toBeNull();
});

test("the header's other controls are the same with the terminal on or off", async () => {
  const on = await start(true), off = await start(false);
  expect(link(on)).toBeTruthy();
  expect(others(on)).toEqual(others(off));
  expect(others(on).length).toBeGreaterThan(2);
});
