// chat-double-click.ts — on the tests/lib/board-setup.sh fixture board, a double click that opens the chat's question card
// or changes its
// size answers nothing, one click after the card's pause sends one answer, and paging to another question starts the pause again.
// Not part of tests/ci.sh (no browser there).
//
//   bun tests/browser/chat-double-click.ts [--url <running board>]
//
// Needs playwright-core and Chromium (PLAYWRIGHT_CORE=<path to playwright-core/index.mjs>, else the bunx cache). Exit 1 on a break.
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { click, close, load, openContext } from "./page";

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

// Enough choices that the opened card has one where the folded line was.
const question = (id: string) => ({ id, title: `Which one (${id})?`, question: "Pick one.", since: "2026-10-08T07:00:00Z", blocking: true, source: "lead", answerable: true,
  choices: Array.from({ length: 12 }, (_, i) => ({ label: `choice ${i + 1}`, does: "does a thing" })) });

for (const [name, viewport] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]] as const) {
  const ctx = await openContext(browser, { viewport });
  const p = await ctx.newPage();
  const sent: string[] = [];
  await p.route("**/api/**", (r: any) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  await p.route("**/api/answer", async (r: any) => { sent.push(r.request().postDataJSON().id); await r.fulfill({ json: { ok: true } }); });
  await p.route("**/api/chat?*", async (r: any) => {
    const res = await r.fetch(), j = await res.json();
    j.screen = null;
    j.questions = [question("first"), question("second")];
    await r.fulfill({ response: res, json: j });
  });
  await load(p, url!);
  if (!((await click(p, ".qrow, .qnote")) && (await click(p, ".modal .chat-btn")) && (await click(p, ".chat-dock.folded .chat-dline")))) { console.error(`${name}: the chat did not open`); process.exit(1); }
  // Fold it again: the double click below is what opens it.
  await click(p, ".chat-dfold");
  const line = await p.locator(".chat-dline").boundingBox();
  const x = line.x + line.width / 2, y = line.y + line.height / 2;
  await p.mouse.dblclick(x, y);
  await p.waitForTimeout(300);
  const under = () => p.evaluate(([px, py]: number[]) => !!document.elementFromPoint(px, py)?.closest(".chat-dock.open .chat-q .opt"), [x, y]);
  need((await p.locator(".chat-dock.open").count()) === 1 || sent.length > 0, `${name}: the double click opened the card`);
  need(sent.length === 0, `${name}: a double click on the folded question sends no answer (sent ${sent.length})`);
  if (!sent.length) {
    need(await under(), `${name}: a choice lies where the double click landed`);
    // ⤢ and ⤡ move the choices. To full size the second click lands on one; back to card size it lands above the card,
    // so that direction also clicks a choice from inside the page, before the pause can end.
    for (const to of ["full", "open"]) {
      await p.waitForTimeout(800);
      const b = await p.locator(".chat-dfull").boundingBox();
      const bx = b.x + b.width / 2, by = b.y + b.height / 2;
      await p.mouse.dblclick(bx, by);
      await p.waitForTimeout(100);
      if (to === "full") need(await p.evaluate(([px, py]: number[]) => !!document.elementFromPoint(px, py)?.closest(".chat-q .opt"), [bx, by]), `${name}: a choice lies where the full-size double click landed`);
      need(sent.length === 0, `${name}: a double click on the size button, to ${to}, sends no answer (sent ${sent.length})`);
      // The double click toggled once or twice, by what lay under its second click: put the card at the size under test.
      await p.evaluate(async (want: string) => {
        const dock = () => document.querySelector(".chat-dock") as any, size = () => (document.querySelector(".chat-dfull") as any).click();
        const wait = () => new Promise((ok) => setTimeout(ok, 50));
        if (dock().classList.contains(want)) { size(); await wait(); }
        size(); await wait();
        (document.querySelector(".chat-dock .chat-q .opt") as any).click();
      }, to);
      await p.waitForTimeout(300);
      need(sent.length === 0, `${name}: a click right after the change to ${to} sends no answer (sent ${sent.length})`);
    }
    // Paging starts the pause again. The two clicks run inside the page, so no round trip can outlast the pause.
    await p.waitForTimeout(800);
    await p.evaluate(async () => {
      (document.querySelector('[aria-label="Next question"]') as any).click();
      await new Promise((ok) => setTimeout(ok, 100));
      (document.querySelector(".chat-dock .chat-q .opt") as any).click();
    });
    await p.waitForTimeout(300);
    need(sent.length === 0, `${name}: a click right after paging sends no answer (sent ${sent.length})`);
    await p.waitForTimeout(800);
    await click(p, ".chat-dock .chat-q .opt");
    need(sent.join() === "second", `${name}: one click after the pause sends one answer (${sent.join() || "none"})`);
  }
  await close(ctx);
}

await browser.close();
fixture?.kill();
console.log(breaks.length ? `chat-double-click: ${breaks.length} failed` : "chat-double-click: all passed");
process.exit(breaks.length ? 1 : 0);
