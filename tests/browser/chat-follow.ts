// chat-follow.ts — chat-log-follows-growth proof: on the tests/lib/board-setup.sh fixture board, a chat's log at the bottom keeps its
// newest row in view when that row grows after the render (an image loads, a row expands); after a scroll up, growth leaves the view
// alone and ↓ still jumps to the newest. Not part of tests/ci.sh (no browser there).
//
//   bun tests/browser/chat-follow.ts [--url <running board>]
//
// Needs playwright-core and Chromium (PLAYWRIGHT_CORE=<path to playwright-core/index.mjs>, else the bunx cache). Exit 1 on a break.
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const arg = (k: string, d = "") => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };

async function loadPlaywright() {
  const found: string[] = [];
  if (process.env.PLAYWRIGHT_CORE) found.push(process.env.PLAYWRIGHT_CORE);
  found.push("playwright-core");
  for (const root of ["/tmp", join(homedir(), ".bun/install/cache")]) {
    try { for (const d of readdirSync(root)) if (/playwright/.test(d)) found.push(join(root, d, "node_modules/playwright-core/index.mjs"), join(root, d, "index.mjs")); } catch {}
  }
  for (const f of found) { if (f.startsWith("/") && !existsSync(f)) continue; try { return await import(f); } catch {} }
  throw new Error("playwright-core not found: set PLAYWRIGHT_CORE=<path>/playwright-core/index.mjs");
}
const freePort = () => new Promise<number>((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => ok(p)); }); });

let url = arg("--url"); let fixture: ReturnType<typeof spawn> | null = null;
if (!url) {
  const port = await freePort();
  fixture = spawn("bash", [join(ROOT, "tests/browser/fixture-board.sh"), String(port)], { stdio: "ignore" });
  url = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(url + "board.json")).ok) break; } catch {} await Bun.sleep(300); }
}
const { chromium } = await loadPlaywright();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const breaks: string[] = [];
const need = (ok: boolean, why: string) => { console.log(`${ok ? "ok  " : "FAIL"} ${why}`); if (!ok) breaks.push(why); };

const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const p = await ctx.newPage();
await p.route("**/api/**", (r: any) => (r.request().method() === "GET" ? r.continue() : r.abort()));
// A conversation long enough to scroll.
await p.route("**/api/chat?*", async (r: any) => {
  const res = await r.fetch(), j = await res.json();
  j.turns = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? "user" : "assistant", text: `turn ${i + 1}`, at: 1700000000 + i }));
  await r.fulfill({ response: res, json: j });
});
await p.goto(url!, { waitUntil: "networkidle" }); await p.waitForTimeout(1200);
const click = async (sel: string) => { const l = p.locator(sel).first(); if (!(await l.count())) return false; await l.click(); await p.waitForTimeout(500); return true; };
const ok1 = await click(".qrow, .qnote"), ok2 = await click(".modal .chat-btn"); 
const ok3 = await click(".chat-tab[title=\"builder-platform\"]");
if (!(ok1 && ok2 && ok3)) { console.error("the chat did not open"); process.exit(1); }
await p.waitForTimeout(800);

const gap = () => p.evaluate(() => { const l = document.querySelector(".chat-log") as any; return Math.round(l.scrollHeight - l.scrollTop - l.clientHeight); });
const grow = (by: number) => p.evaluate((n: number) => { const l = document.querySelector(".chat-log") as any, k = l.lastElementChild as any; k.style.minHeight = k.getBoundingClientRect().height + n + "px"; }, by);
const top = () => p.evaluate(() => (document.querySelector(".chat-log") as any).scrollTop);

const log: any = await p.evaluate(() => { const l = document.querySelector(".chat-log") as any; return { role: l.getAttribute("role"), live: l.getAttribute("aria-live"), over: l.scrollHeight > l.clientHeight }; });
need(log.over, "the log scrolls");
need(log.role === "log" && log.live === "polite", `the log is a polite live region ${JSON.stringify(log)}`);
need((await gap()) < 24, "the log opens at the bottom");
await grow(400); await p.waitForTimeout(300);
need((await gap()) < 24, `a row that grows 400 px after the render keeps the newest message in view (gap ${await gap()})`);
// A move up leaves the bottom: growth no longer moves the view.
const box = await p.locator(".chat-log").boundingBox();
await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
await p.mouse.wheel(0, -600); await p.waitForTimeout(400);
const t0 = await top();
need(t0 > 0 && (await gap()) > 24, `scrolled up (scrollTop ${t0})`);
await grow(400); await p.waitForTimeout(300);
need((await top()) === t0, `growth after a scroll up leaves scrollTop alone (${t0} -> ${await top()})`);
need((await p.locator(".chat-down").count()) === 1, "↓ is shown");
await click(".chat-down");
need((await gap()) < 24, "↓ jumps to the newest");
await grow(400); await p.waitForTimeout(300);
need((await gap()) < 24, "following again after ↓");

await browser.close(); fixture?.kill();
if (breaks.length) { console.error(`${breaks.length} break(s)`); process.exit(1); }
