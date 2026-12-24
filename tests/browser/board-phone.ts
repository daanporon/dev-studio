// board-phone.ts — the phone proof for the web board: opens each popup at 375x812 and 414x896 (touch) and at 1280x800 on the
// tests/lib/board-setup.sh fixture board and checks the phone rules. Not part of tests/ci.sh (no browser there).
//
//   bun tests/browser/board-phone.ts [--out <dir>] [--base <git ref, default origin/main>] [--url <running board>] [--desktop-report]
//                                    [--part <i>/<n>] [--list]
// --part runs every n-th view and check, from the i-th: board-phone.yml runs four side by side. --list names them and starts
// no browser. A new check after the RUNS loop asks mine() first (tests/board-phone-parts.sh fails on one that does not).
//
// The terminal page (/terminal) is checked too: the phone input at 375 and 414 wide, the keyboard, the copy sheet.
// Strict at 375/414: the popup box is the viewport, its close ✕ and primary button are on screen and >= 44 px, every input is
// >= 16 px, nothing sticks out past the right edge. The keyboard views (phone only) stub window.visualViewport 300 px shorter, as an
// iPhone keyboard leaves it, focus the question's text box / the chat input and need the sheet to fit above it with Send and the
// field inside and kb-open set, then the full sheet back once the stub's height is restored. Under an open sheet the page must have
// nothing to scroll; the paste views fill the chat box with 30 lines first. At 1280 each view's measures must equal the same page from the base ref
// (the base html is served through a route);
// a difference is a break, or with --desktop-report only printed (an intended desktop change, as on the board-phone CI check). Every non-GET /api call is aborted: nothing is sent. Needs playwright-core and a
// Chromium (PLAYWRIGHT_CORE=<path to playwright-core/index.mjs>, else the bunx cache or node_modules). Exit 1 on a break.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { alertView } from "../../bin/board/alert-view";
import { appears, click, clickIfThere, close, failed, load, noBrowser, openContext, reload, shown, type Ready } from "./page";

const ROOT = resolve(import.meta.dir, "../..");
const arg = (k: string, d = "") => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const OUT = resolve(arg("--out", join(ROOT, ".scratch/board-phone")));
const BASE = arg("--base", "origin/main");
const DESKTOP_REPORT = process.argv.includes("--desktop-report");
const LIST = process.argv.includes("--list");
const [PART, PARTS] = arg("--part", "1/1").split("/").map(Number);
if (!(Number.isInteger(PART) && Number.isInteger(PARTS) && PART >= 1 && PART <= PARTS)) { console.error("--part wants <i>/<n> with 1 <= i <= n"); process.exit(2); }
let seen = 0, ran = 0;
// Each view and each check asks once, in file order: true when this part runs it.
const mine = (key: string) => { if (seen++ % PARTS !== PART - 1) return false; ran++; if (LIST) console.log(key); return !LIST; };
if (!LIST) mkdirSync(OUT, { recursive: true });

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

let url = arg("--url") || (LIST ? "http://list.invalid/" : ""); let fixture: ReturnType<typeof spawn> | null = null;
if (!url) {
  const port = await freePort();
  fixture = spawn("bash", [join(ROOT, "tests/browser/fixture-board.sh"), String(port)], { stdio: "ignore" });
  url = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(url + "board.json")).ok) break; } catch {} await Bun.sleep(300); }
}
const baseHtml = LIST ? { status: 0, stdout: "", stderr: "" } : spawnSync("git", ["-C", ROOT, "show", `${BASE}:web/board.html`], { encoding: "utf8", maxBuffer: 1 << 26 });
if (baseHtml.status !== 0) { console.error(`cannot read web/board.html at ${BASE}: ${baseHtml.stderr}`); process.exit(2); }

const browser: any = LIST
  ? noBrowser
  : await (await loadPlaywright()).chromium.launch({ executablePath: process.env.CHROMIUM || undefined });

// What a view measures, run in the page. `popup` is the topmost .modal .mbox.
const MEASURE = `(() => {
  const vw = innerWidth, vh = innerHeight, r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(), g = e.closest(".chat-card") && b.width < 44 ? (44 - b.width) / 2 : 0; return { x: Math.round(b.left - g), y: Math.round(b.top - g), w: Math.round(b.width + 2 * g), h: Math.round(b.height + 2 * g) }; }; // a chat-card circle reports its 44px hit area
  const boxes = [...document.querySelectorAll(".modal .mbox")], box = boxes[boxes.length - 1] || null, root = box || document.body;
  const vis = (e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return b.width > 0 && b.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
  const scrolls = (e) => { for (let p = e.parentElement; p && p !== root.parentElement; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === "auto" || o === "scroll" || o === "hidden") return true; if (p === root) break; } return false; };
  const inputs = [...root.querySelectorAll("input:not([type=checkbox]):not([type=radio]):not([type=hidden]),textarea,select")].filter(vis);
  const small = inputs.filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16).length;
  const btns = [...root.querySelectorAll("button")].filter(vis);
  const hit = (e) => { const b = e.getBoundingClientRect(); if (!e.closest(".chat-card") || (b.width >= 44 && b.height >= 44)) return b.width >= 44 && b.height >= 44; const cx = b.left + b.width / 2, cy = b.top + b.height / 2; return [[-19, -19], [19, -19], [-19, 19], [19, 19], [0, 0]].every(([dx, dy]) => { const t = document.elementFromPoint(cx + dx, cy + dy); return t && (t === e || e.contains(t)); }); };
  const tiny = btns.filter((e) => !hit(e)).length;
  const out = [...root.querySelectorAll("*")].filter((e) => vis(e) && e.getBoundingClientRect().right > vw + 1 && !scrolls(e)).slice(0, 5).map((e) => e.tagName.toLowerCase() + "." + String(e.className).slice(0, 30));
  // The Settings page: with its drawer shut (under 900px) the control on screen is ☰.
  const nav = box && box.querySelector(".set-nav"), burger = box && box.querySelector(".set-burger"), shut = !!nav && !vis(nav);
  const settings = nav ? { total: nav.querySelectorAll(".set-tab,.set-link").length, drawer: !shut, burger: vis(burger) ? r(burger) : null, nav: shut ? null : r(nav), items: shut ? [] : [...nav.querySelectorAll(".set-tab,.set-link")].filter(vis).map(r), body: r(box.querySelector(".set-body")), col: r(box.querySelector(".set-col")), x: r(box.querySelector(".set-top .set-close")), drawerX: r([...box.querySelectorAll(".set-drawer-close")].filter(vis)[0]) } : null;
  const close = box && ((shut ? burger : box.querySelector(".mclose")) || [...box.querySelectorAll("button")].find((b) => b.textContent.trim() === "✕"));
  const foot = box && [...box.children].filter((c) => /qfoot|mhd/.test(c.className)).pop();
  const prim = box && [...box.querySelectorAll(".qfoot .btn.pri, .mhd .btn.pri")].filter(vis).pop();
  const fonts = inputs.map((e) => Math.round(parseFloat(getComputedStyle(e).fontSize)));
  const bv = (sel) => [...document.querySelectorAll(sel)].filter(vis);
  const flowLefts = bv(".flow-col").map((e) => Math.round(e.getBoundingClientRect().left));
  const units = bv(".units .u:not(.head)").map((e) => { const n = e.querySelector(".un .unit-open") || e.querySelector(".un"), d = e.querySelector(".dot"), t = e.querySelector(".tier"); return { nameW: Math.round(n.getBoundingClientRect().width), clipped: n.scrollWidth > n.clientWidth + 1, h: Math.round(e.getBoundingClientRect().height), dotY: Math.round(d.getBoundingClientRect().top), tierY: t ? Math.round(t.getBoundingClientRect().top) : null }; });
  const evs = bv(".ev").slice(0, 8).map((e) => { const s = e.querySelector(".s"); return { timeY: Math.round(e.children[0].getBoundingClientRect().top), textY: s ? Math.round(s.getBoundingClientRect().top) : null, textW: s ? Math.round(s.getBoundingClientRect().width) : null }; });
  const menu = r(bv(".amenu")[0]), menuTiny = bv(".amenu .btn").filter((e) => e.getBoundingClientRect().height < 44).length;
  const tinyList = btns.filter((e) => !hit(e)).slice(0, 12).map((e) => e.className.slice(0, 22) + "|" + e.textContent.trim().slice(0, 14) + "|" + Math.round(e.getBoundingClientRect().width) + "x" + Math.round(e.getBoundingClientRect().height));
  // mobile-layout-fixes U1: the main page's summary tiles, Needs-you rows.
  const tiles = bv(".tiles .tile").map(r);
  const hd = [...document.querySelectorAll("h2")].find((h) => /^Needs you/.test(h.textContent));
  const needs = bv(".qnote").map((e) => { const l1 = e.querySelector(".l1"), sq = e.querySelector(".sq"), kids = [...e.querySelectorAll(".l1 > *")], text = [...e.querySelectorAll(".l2, .lndet")].filter(vis), bs = [...e.querySelectorAll("button")].filter(vis), b = (x) => x.getBoundingClientRect(), bt = (x) => Math.round(b(x).top);
    const first = kids.find(vis) || l1;
    return { h: Math.round(b(e).height), l1: r(l1), lineTop: Math.round(b(first).top), metaH: sq ? Math.round(b(sq).height) : 0, metaCut: !!sq && sq.scrollWidth > sq.clientWidth + 1, metaTail: sq ? sq.textContent.trim().slice(-1) : "", metaText: sq ? sq.textContent.trim() : "",
      textBottom: text.length ? Math.round(Math.max(...text.map((x) => b(x).bottom))) : null, btnTops: bs.map(bt), btnHs: bs.map((x) => Math.round(b(x).height)), btnGaps: bs.slice(1).map((x, i) => Math.round(b(x).left - b(bs[i]).right)), btnLeft: bs.length ? Math.round(b(bs[0]).left) : null }; });
  // mobile-layout-fixes U2: the squad rows' name cells, and in an opened squad its .detail padding, crew rows, badges and Documents rows.
  const sqrows = bv(".row.squad").map((e) => { const t = e.querySelector(".topic"), sub = e.querySelector(".sub"), ph = e.children[2], mn = e.querySelector(".c-menu"), lh = parseFloat(getComputedStyle(t).lineHeight) || 20; return { name: r(t), lines: Math.round(t.getBoundingClientRect().height / lh), chars: t.textContent.trim().length, phase: r(ph), sub: r(sub), menu: r(mn), caret: r(e.querySelector(".caret")) }; });
  const dt = bv(".detail")[0], detail = dt && (() => { const c = getComputedStyle(dt); return { pad: [c.paddingTop, c.paddingRight, c.paddingBottom, c.paddingLeft], box: r(dt) }; })();
  const crew = bv(".crew .m").map((e) => ({ head: e.classList.contains("head"), box: r(e) }));
  const docrows = bv(".docs .plan").map((e) => { const pl = e.querySelector(".pl"); return { box: r(e), lblH: pl ? Math.round(pl.getBoundingClientRect().height) : null, lblY: pl ? Math.round(pl.getBoundingClientRect().top) : null, restY: [...e.children].filter((c) => c !== pl && vis(c)).map((c) => Math.round(c.getBoundingClientRect().top)) }; });
  const badgeWraps = bv(".detail .badge, .detail .flag, .detail .pill, .detail .chip, .detail .ust").filter((e) => { const g = document.createRange(); g.selectNodeContents(e); return new Set([...g.getClientRects()].filter((q) => q.width > 0).map((q) => Math.round(q.top))).size > 1; }).map((e) => String(e.className).slice(0, 24) + "|" + e.textContent.trim().slice(0, 20));
  const title = (() => { const h = document.querySelector(".hdr h1"); if (!h) return null; const b = h.getBoundingClientRect(); return { h: Math.round(b.height), right: Math.round(b.right), text: h.textContent.trim() }; })();
  return { title, needs, tiles, sqrows, detail, crew, docrows, badgeWraps, headY: hd ? Math.round(hd.getBoundingClientRect().top) : null, tinyList, flowLefts, units, evs, menu, menuTiny, vw, vh, popup: r(box), docW: document.documentElement.scrollWidth, boxScrollW: box ? box.scrollWidth : null, inputs: inputs.length, small, fonts, btns: btns.length, tiny,
    close: r(close), primary: r(prim), foot: r(foot), settings, out };
})()`;

type Open = (p: any, base?: boolean) => Promise<boolean>;
const LONG_BRIEF = Array.from({ length: 60 }, (_, i) => "Line " + (i + 1) + " of a long brief for the squad.").join("\n");
// The Start squad brief box: its height, the whole lines it shows, whether it sits at its maximum and scrolls, and the popup's top.
const startBox = (p: any): Promise<{ h: number; rows: number; atMax: boolean; scrolls: boolean; atEnd: boolean; buttons: boolean; top: number; width: number }> => p.evaluate(() => {
  const el = document.querySelector(".start-text") as HTMLTextAreaElement, cs = getComputedStyle(el), line = parseFloat(cs.lineHeight), h = el.getBoundingClientRect().height;
  const edge = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + 2;
  const seen = (sel: string) => { const b = document.querySelector(sel)!.getBoundingClientRect(); return b.height > 0 && b.top >= 0 && b.bottom <= innerHeight + 1; };
  return { h: Math.round(h), rows: Math.round((h - edge) / line), atMax: Math.abs(h - Math.min(16 * line + edge, innerHeight * 0.45)) <= 2,
    scrolls: el.scrollHeight > el.clientHeight + 1, atEnd: el.scrollHeight - el.scrollTop - el.clientHeight < line,
    buttons: seen(".startsq .pf-cancel") && seen(".startsq .start-go"), top: Math.round(document.querySelector(".startsq .mbox")!.getBoundingClientRect().top), width: innerWidth };
});
const openSettings: Open = async (p) => { await p.evaluate(() => { location.hash = "#settings"; }); if (!(await appears(p, p.locator("#settings"), "the settings page"))) return false; await p.waitForTimeout(800); return true; };   // its groups come with a later read
// A section, picked in the menu: under 900px a plain #settings opens on the drawer, and the pick closes it.
const openSection = (name: string): Open => async (p) => (await openSettings(p)) && (await click(p, "#settings .set-nav .set-tab", new RegExp("^" + name + "$")));
// The fixture has main only: api/hosts gets a draining, behind side host with long values beside it.
const withSideHost = (p: any) => p.route("**/api/hosts?*", async (r: any) => {
  const res = await r.fetch(), j = await res.json(), main = j.hosts.find((h: any) => h.main);
  j.hosts.push({ ...main, name: "build-box-with-a-long-name", main: false, online: true, drain: true, fenced: false, movable: 2, last_seen_s: 5,
    commit: "0123456789ab", main_commit: "ba9876543210", behind: "it runs 0123456789ab; main runs ba9876543210 and takes no new starts there", seats: { used: 2, free: 1, total: 3 },
    logins: { scan_age_s: 30, entries: [{ agent: "claude", state: "account", account: "system" }, { agent: "codex", state: "unlisted" }, { agent: "muse", state: "none" }] },
    moves: [{ member: "p/a-long-squad-name/builder-a-long-unit-name", state: "waiting" }] });
  await r.fulfill({ response: res, json: j });
});

// Seven day chips inside `box`, at least two on one line, each at least 44px tall on a phone.
const chipsFit = async (p: any, box: string): Promise<boolean> => {
  await shown(p, box + " .set-chips .chip");
  return p.evaluate((sel: string) => {
    const f = document.querySelector(sel) as HTMLElement | null, days = [...(f?.querySelectorAll(".set-chips .chip") ?? [])].map((c) => c.getBoundingClientRect());
    if (!f || days.length !== 7) return false;
    const r = f.getBoundingClientRect();
    return days.every((d) => d.width > 0 && d.left >= r.left - 1 && d.right <= r.right + 1 && d.right <= innerWidth + 1 && (innerWidth >= 900 || d.height >= 44))
      && new Set(days.map((d) => Math.round(d.top))).size < 7;
  }, box);
};
// An item of the first squad's ⋯ menu, and of its first crew member's ⋯ menu.
const squadMenu = (item: RegExp): Open => async (p) => (await click(p, ".row.squad")) && (await click(p, ".row.squad .squad-menu")) && (await click(p, "button", item));
const crewItem = (item: RegExp): Open => async (p) => (await click(p, ".row.squad")) && (await click(p, ".detail button", /^⋯$/)) && (await click(p, ".detail button:not([disabled])", item));
// The chat of another squad member: open the Lead's chat from the question card, then its tab (a phone has the tab row too).
const openChat: Open = async (p) => (await click(p, ".qrow, .qnote")) && (await click(p, ".modal .chat-btn"));
// The question card starts folded: a click on its line opens it (the base page may have opened it already).
const openCard: Open = async (p) => { await clickIfThere(p, ".chat-dline"); return (await p.locator(".chat-dock.open").count()) > 0; };
// The whole folded box opens the card: a click 4 px above its bottom edge (the base page may only answer on its line).
const openCardLow: Open = async (p, base) => {
  if (base) return openCard(p);
  const dock = p.locator(".chat-dock.folded"), b = (await dock.count()) ? await dock.boundingBox() : null;
  if (!b) return false;
  await dock.click({ position: { x: b.width / 2, y: b.height - 4 } }); await p.waitForTimeout(500);
  return (await p.locator(".chat-dock.open").count()) > 0;
};
// usage-limit bar: the Thinker (the chat's first tab) reads as stopped at a usage limit that ends in 2 h 37 m.
const openLimited: Open = async (p) => {
  await p.route("**/board.json*", async (r: any) => {
    const res = await r.fetch(), j = await res.json(), until = Math.floor(Date.now() / 1000) + 2 * 3600 + 37 * 60;
    for (const s of j.squads ?? []) for (const m of s.members ?? []) m.limited = { line: "work@example.com at 100% of its 5-hour limit", since: until - 3600, switching: false, wait_until: until, wait_label: "resets", usage: true };
    await r.fulfill({ response: res, json: j });
  });
  await reload(p);
  if (!(await openChat(p))) return false;
  await p.waitForTimeout(800);
  return (await p.locator(".chat .chat-limit").count()) > 0;
};
// A role its squad paused: the Thinker (the chat's first tab) has a pause bar with Resume where the box was.
const openPaused: Open = async (p) => {
  await p.route("**/board.json*", async (r: any) => {
    const res = await r.fetch(), j = await res.json(), at = Math.floor(Date.now() / 1000) - 3600;
    for (const s of j.squads ?? []) for (const m of s.members ?? []) m.pause = { state: "paused", sources: [{ scope: "squad", project: s.label, squad: s.topic, requested_at: at }] };
    await r.fulfill({ response: res, json: j });
  });
  await reload(p);
  if (!(await openChat(p))) return false;
  await p.waitForTimeout(800);
  return (await p.locator(".chat .chat-pause").count()) > 0;
};
const openChatOf = (label: string): Open => async (p) => {
  if (!(await openChat(p))) return false;
  return click(p, `.chat-tab[title="${label}"]`);   // the title carries the full label; the shown one is cut at 14
};
// mobile-chat-close-hidden U1: a long unit name, with a new reply on another member (set on the api/chat reply), so the
// tester's tab carries its dot. Tabs carry no mail badge since #423.
const LONG = "builder-u51-compliance-manager-scope";
const openLongName: Open = async (p) => {
  await p.route("**/api/chat?*", async (r: any) => {
    const res = await r.fetch(), j = await res.json();
    for (const m of j.crew ?? []) if (m.label === "tester") { m.reply_at = Date.now(); }
    await r.fulfill({ response: res, json: j });
  });
  if (!(await openChatOf(LONG)(p))) return false;
  await p.waitForTimeout(3500);   // the next poll brings a reply newer than the seen mark
  if (await p.locator(".chat .chat-scrtog").count()) {   // the toggle switches the view both ways
    await click(p, ".chat-scrtog"); if (!(await p.locator("pre.chat-screen").count())) return false;
    await click(p, ".chat-scrtog"); if (await p.locator("pre.chat-screen").count()) return false;
  }
  return true;
};
// mobile-chat-close-hidden U2, now the squad menu (chat-mode-squad-switching-fullscreen U3), opened with the long-label member shown.
// One row's label is then made wider than the panel, so the ellipsis is measured at every phone width.
const openLongMenu: Open = async (p) => {
  if (!((await openLongName(p)) && (await click(p, ".chat-sqbtn")) && (await p.locator(".chat-sqmenu .chat-mi").count()))) return false;
  await p.locator(".chat-menu .chat-swlabel").first().evaluate((e: any, t: string) => { e.textContent = t; }, LONG + "-and-a-tail-wider-than-any-phone");
  return true;
};
// chat-view-switcher U1: a question longer than the card (set on the api/chat reply) for builder-platform, with no screen menu.
const longQuestion = (choices: boolean, turns = 0): Open => async (p) => {
  await p.route("**/api/chat?*", async (r: any) => {
    const res = await r.fetch(), j = await res.json();
    if (j.screen) j.screen.menu = 0;
    if (turns) j.turns = Array.from({ length: turns }, (_, i) => ({ role: i % 2 ? "assistant" : "user", from: "operator", text: `turn ${i}: a line of a long conversation`, at: Date.parse("2026-11-25T09:00:00Z") + i * 1000 }));
    j.questions = [{ id: "long-q", title: "Which way should the long migration go?", question: choices ? Array.from({ length: 40 }, (_, i) => `- point ${i + 1}: a line of detail the operator reads before answering`).join("\n") : "Say which way.",
      choices: choices ? [{ label: "Yes", does: "do it" }, { label: "No", does: null }] : [], since: "2026-11-25T10:00:00Z", blocking: true, source: "lead", answerable: true }];
    await r.fulfill({ response: res, json: j });
  });
  return (await openChatOf("builder-platform")(p)) && (await openCard(p));
};
// A working member with one waiting chat (set on the api/chat reply): Send now under it, and a plain Send button.
const openSendNow: Open = async (p) => {
  await p.route("**/api/chat?*", async (r: any) => {
    const res = await r.fetch(), j = await res.json();
    Object.assign(j, { working: true, live_ok: true, sends: [{ id: 900001, text: "a message still waiting", at: Math.floor(Date.now() / 1000), state: "queued", why: "busy: working", failing: false, now: false, live: false, last: true, all: false, age_s: 20, gives_up_at: null }] });
    await r.fulfill({ response: res, json: j });
  });
  return openChat(p);
};
// A working member that cannot take a message mid-turn, two chats waiting: one line under the newest says so.
const openNoTurn: Open = async (p) => {
  await p.route("**/api/chat?*", async (r: any) => {
    const res = await r.fetch(), j = await res.json();
    const send = (id: number, more: object) => ({ id, text: "a message still waiting", at: Math.floor(Date.now() / 1000), state: "queued", why: "busy: working", failing: false, now: false, live: false, last: false, all: false, age_s: 20, gives_up_at: null, ...more });
    Object.assign(j, { working: true, live_ok: false, sends: [send(900001, {}), send(900002, { last: true, all: true })] });
    await r.fulfill({ response: res, json: j });
  });
  return openChat(p);
};
// The chat's Team tab: a loop mail to a long name (its time stays whole, on one line, inside the fold), one to a short receiver with a long subject (the whole receiver shows), one to a long receiver
// with a short subject (the receiver is cut, the subject is whole), a waiting one to a member of another squad with a long name, and one with a code block that is
// opened. Every bubble stays inside the tab, a closed one is at most 88% of it, the open one shows its body and when it was read,
// and no message box is under it.
const openTeam: Open = async (p, base) => {
  await p.route("**/api/chat?*", async (r: any) => {
    const res = await r.fetch().catch(() => null), j = res && await res.json().catch(() => null);
    if (!j) return;
    const crew = j.crew || [];
    while (crew.length < 2) crew.push({ wt: "wt-made-up-" + crew.length, label: "thinker", role: "thinker", unread: 0, reply_due: 0, reply_at: null });
    await r.fulfill({ response: res, json: { ...j, crew } });
  });
  await p.route("**/api/team?*", async (r: any) => {
    const at = Math.floor(Date.now() / 1000), who = (role: string, suffix = "", squad: string | null = null) => ({ role, suffix, squad });
    const m = (id: number, ago: number, more: object) => ({ id, at: at - ago, loop: false, from: who("thinker"), to: who("lead"), read_at: null, replied_at: null, state: "unread", subject: "Review of the plan", body: "Two things before the builder starts, both small.", ...more });
    await r.fulfill({ json: { more: true, mail: [m(1, 90, { loop: true, from: who("loop"), to: who("builder", "u51-compliance-manager-scope", "a-made-up-squad-with-a-long-name"), subject: "review threads on #7" }),
      m(2, 60, { from: who("lead"), to: who("builder", "u51-compliance-manager-scope", "a-made-up-squad-with-a-long-name"), state: "waiting", subject: "A subject that is long enough to need more than one line on a phone", body: "see /a/made/up/path/that/does/not/break/anywhere/and/is/wider/than/a/phone/screen.md" }),
      m(4, 50, { loop: true, from: who("loop"), to: who("builder", "u4"), subject: "review threads on #7 wait for an answer from you" }),
      m(5, 40, { loop: true, from: who("loop"), to: who("builder", "chat-robot-above-line"), subject: "Nudge" }),
      m(3, 30, { read_at: at - 10, replied_at: at - 5, state: null, body: "A body with a code block:\n\n```\na line of code that is much wider than the bubble it sits in on a phone screen\n```" })] } });
  });
  if (!(await openChat(p))) return false;
  if (base) return true;
  await p.waitForTimeout(3500);
  if (!(await click(p, "#chat-tab-team"))) { console.log("  chat-team: no Team tab"); return false; }
  await p.waitForTimeout(800);
  if (!(await click(p, '.chat-team [data-mail="3"] button'))) { console.log("  chat-team: no bubble to open"); return false; }
  const bad: string[] = await p.evaluate(() => {
    const bad: string[] = [], log = document.querySelector(".chat-team")!.getBoundingClientRect();
    for (const id of [1, 2, 3, 4, 5]) {
      const row = document.querySelector(`.chat-team [data-mail="${id}"]`);
      if (!row) { bad.push("no row for mail " + id); continue; }
      const b = (row.querySelector(".chat-mb") || row).getBoundingClientRect();
      if (b.left < log.left || b.right > log.right + 1) bad.push("mail " + id + " sticks out of the tab");
      if (id === 2 && b.width > log.width * 0.88 + 1) bad.push("a closed bubble is wider than 88% of the tab");
    }
    for (const id of [1, 4, 5]) {
      const q = (c: string) => document.querySelector<HTMLElement>(`.chat-team [data-mail="${id}"] .${c}`);
      const fold = q("chat-fold")!.getBoundingClientRect(), time = q("chat-ftime"), t = time?.getBoundingClientRect();
      if (!t || !t.width || t.right > fold.right + 1 || t.right > log.right + 1) bad.push(`loop mail ${id}: the time is pushed out of its line`);
      else if (time!.getClientRects().length !== 1 || t.height > 26) bad.push(`loop mail ${id}: the time wraps`);
      const kind = q("chat-fkind")!, peek = q("chat-peek")!;
      if (id === 4 && kind.scrollWidth > kind.clientWidth) bad.push("a short receiver is cut before the subject is");
      if (id === 4 && innerWidth < 500 && peek.scrollWidth <= peek.clientWidth) bad.push("the long subject is not the part that shortens");
      if (id === 5 && (kind.scrollWidth <= kind.clientWidth || kind.getBoundingClientRect().width > fold.width * 0.6 + 1)) bad.push("a very long receiver does not stop at 60%");
      if (id === 5 && peek.scrollWidth > peek.clientWidth) bad.push("a short subject is cut next to a long receiver");
    }
    if (document.querySelectorAll('.chat-team [data-mail="3"] .chat-mbody pre').length !== 1) bad.push("the open bubble has no body");
    if (!/^Read \d/.test(document.querySelector('.chat-team [data-mail="3"] .chat-mread')?.textContent || "")) bad.push("the open bubble does not say when it was read");
    if (document.querySelectorAll(".chat-modal textarea").length) bad.push("the message box shows under the Team tab");
    return bad;
  });
  for (const b of bad) console.log("  chat-team: " + b);
  return !bad.length;
};
// Answers in the Team tab: one under its mail (to the right, a smaller robot) and a late one with a quote. Both stay inside the tab, the quote is one line,
// on a phone the quote and "replied" are 44px high, and each jumps to the other mail, which is outlined and takes the focus.
const openTeamReplies: Open = async (p, base) => {
  await p.route("**/api/chat?*", async (r: any) => {
    const res = await r.fetch().catch(() => null), j = res && await res.json().catch(() => null);
    if (!j) return;
    const crew = j.crew || [];
    while (crew.length < 2) crew.push({ wt: "wt-made-up-" + crew.length, label: "thinker", role: "thinker", unread: 0, reply_due: 0, reply_at: null });
    await r.fulfill({ response: res, json: { ...j, crew } });
  });
  await p.route("**/api/team?*", async (r: any) => {
    const noon = Math.floor(new Date().setHours(12, 0, 0, 0) / 1000), who = (role: string) => ({ role, suffix: "", squad: null });
    const m = (id: number, more: object) => ({ id, at: noon + id * 60, loop: false, from: who("lead"), to: who("thinker"), read_at: null, replied_at: null, state: null, reply_to: null, subject: "Subject " + id, body: "A short body.", ...more });
    const re = (id: number, to: number) => m(id, { reply_to: to, from: who("thinker"), to: who("lead"), subject: "re: Subject " + to, body: "An answer that is long enough to need a second line on a phone screen." });
    await r.fulfill({ json: { more: false, mail: [m(1, { replied_at: noon + 360, subject: "A subject that is much too long to fit on the one line of a quote, on a phone and on a laptop" }), m(2, { replied_at: noon + 180 }), re(3, 2), m(4, {}), m(5, {}), re(6, 1)] } });
  });
  if (!(await openChat(p))) return false;
  if (base) return true;
  await p.waitForTimeout(3500);
  if (!(await click(p, "#chat-tab-team"))) { console.log("  chat-team-replies: no Team tab"); return false; }
  await p.waitForTimeout(800);
  const bad: string[] = await p.evaluate(() => {
    const bad: string[] = [], log = document.querySelector<HTMLElement>(".chat-team")!, box = log.getBoundingClientRect();
    const row = (id: number) => document.querySelector<HTMLElement>(`.chat-team [data-mail="${id}"]`);
    if (log.scrollWidth > log.clientWidth + 1) bad.push("the tab scrolls sideways");
    for (const id of [1, 2, 3, 4, 5, 6]) {
      const b = row(id)?.querySelector(".chat-mb")?.getBoundingClientRect();
      if (!b) bad.push("no bubble for mail " + id);
      else if (b.left < box.left || b.right > box.right + 1) bad.push("mail " + id + " sticks out of the tab");
    }
    if (!row(3)?.classList.contains("kid") || row(3)?.previousElementSibling !== row(2)) bad.push("the answer is not right under its mail");
    else if (row(3)!.getBoundingClientRect().left < row(2)!.getBoundingClientRect().left + 30) bad.push("the answer is not to the right");
    if (row(3)?.querySelector(":scope > .robot")?.getBoundingClientRect().width !== 24) bad.push("the answer's robot is not 24px");
    const t = row(6)?.querySelector<HTMLElement>(".chat-mq > span:last-child");
    if (!t || getComputedStyle(t).textOverflow !== "ellipsis" || t.scrollWidth <= t.clientWidth || t.getBoundingClientRect().height > 30) bad.push("the quote is not one cut line");
    if (innerWidth < 500) for (const [n, e] of [["the quote", row(6)?.querySelector("button.chat-mq")], ["replied", row(1)?.querySelector("button.chat-mgo")], ["a late answer's top line", row(6)?.querySelector(".chat-mtop")]] as const)
      if (!e || e.getBoundingClientRect().height < 43.5) bad.push(n + " is under 44px");
    return bad;
  });
  const landed = (id: number) => p.evaluate((id: number) => { const e = document.querySelector(`.chat-team [data-mail="${id}"]`); return !!e && e.hasAttribute("data-flash") && e.contains(document.activeElement); }, id);
  if (!(await click(p, '.chat-team [data-mail="6"] button.chat-mq')) || !(await landed(1))) bad.push("the quote does not jump to the answered mail");
  if (!(await click(p, '.chat-team [data-mail="1"] button.chat-mgo')) || !(await landed(6))) bad.push("replied does not jump to the answer");
  for (const b of bad) console.log("  chat-team-replies: " + b);
  return !bad.length;
};
// robots-in-chat: the shown member's robot, working or asleep (smaller on a phone), at the bottom of the chat area, outside the scroller
// and above the divider: in a short chat, a long one at its end or read back, and with the keyboard open. The text ends above it, in a
// fade the last message stays clear of. Larger and inside the talk in an empty chat; no robot beside a message.
const openBot = (kind: "work" | "idle" | "empty" | "long" | "keyboard"): Open => async (p, base) => {
  await p.route("**/board.json*", async (r: any) => {
    const res = await r.fetch(), j = await res.json();
    for (const s of j.squads || []) { if (s.lead) s.lead.verdict = null; for (const m of s.members || []) { m.state = kind !== "idle" && kind !== "empty" ? "working" : "waiting"; m.terminals = 1; for (const k of ["broken", "limited", "pause", "stop_checkpoint"]) delete m[k]; } }
    await r.fulfill({ response: res, json: j });
  });
  await p.route("**/api/chat?*", async (r: any) => {
    const res = await r.fetch(), j = await res.json(), at = Math.floor(Date.now() / 1000);
    Object.assign(j, { source: "transcript", working: kind !== "idle" && kind !== "empty", sends: [], questions: [], screen: null, turns: kind === "empty" ? [] : [...Array(kind === "long" || kind === "keyboard" ? 60 : kind === "work" ? 2 : 5).keys()].map((i) => ({ role: "assistant", text: "a reply, number " + i, at: at - 90 + i })) });
    await r.fulfill({ response: res, json: j });
  });
  await reload(p);
  if (!(await openChat(p))) return false;
  if (base) return true;
  await p.waitForTimeout(3500);
  const vp = p.viewportSize()!;
  if (kind === "keyboard") { await p.locator(".chat-in").focus(); await p.setViewportSize({ width: vp.width, height: vp.height - 300 }); await p.waitForTimeout(700); }
  let bad: string[] = await p.evaluate((kind: string) => {
    const bad: string[] = [], bots = [...document.querySelectorAll(".chat-bot")], b = bots[0];
    if (bots.length !== 1) return ["robots in the chat: " + bots.length];
    if (document.querySelectorAll(".chat-log .chat-turn .robot").length) bad.push("a message has a robot");
    const box = b.getBoundingClientRect(), bot = b.querySelector(".robot")!.getBoundingClientRect(), say = b.querySelector(".chat-botsay");
    const want = kind === "empty" ? [72, 100] : innerWidth <= 600 ? [28, 32] : [40, 44];
    if (!b.parentElement!.matches(kind === "empty" ? ".chat-log" : ".chat-foot")) bad.push("the robot is in the wrong place");
    if (kind !== "empty") {
      const input = document.querySelector(".chat-in")!.getBoundingClientRect();
      if (box.top < 0 || input.bottom > innerHeight + 1) bad.push("the robot or the box is off screen");
    }
    if (Math.round(bot.width) !== want[0]) bad.push("the robot is " + Math.round(bot.width) + " px, not " + want[0]);
    if (Math.round(box.height) !== want[1]) bad.push("its row is " + Math.round(box.height) + " px, not " + want[1]);
    if (b.querySelector(".robot")!.getAttribute("aria-hidden") !== "true") bad.push("the robot is not aria-hidden");
    if (kind !== "idle" && kind !== "empty" && (!say || say.textContent !== "Working…")) bad.push("no Working… beside the robot: " + (say && say.textContent));
    if (kind === "idle" && say) bad.push("an idle chat says " + say.textContent);
    if (b.getAttribute("data-state") !== (kind !== "idle" && kind !== "empty" ? "work" : "idle")) bad.push("state " + b.getAttribute("data-state"));
    if (kind === "empty" && !b.nextElementSibling?.matches(".empty")) bad.push("the robot is not above the empty text");
    return bad;
  }, kind);
  if (kind !== "empty") bad = bad.concat(await p.evaluate(BOT_PLACE, true));
  if (kind === "long") {   // read back: the robot stays, the text still ends above it
    bad = bad.concat(await p.evaluate(ARROW_PLACE));
    bad = bad.concat(await p.evaluate(BOT_PLACE, false));
  }
  if (kind === "keyboard" && (await p.locator(".chat-down").count())) bad.push("jump-to-newest shows on a chat at its end with the keyboard open");
  if (kind === "keyboard") { await p.setViewportSize(vp); await p.waitForTimeout(400); }
  for (const x of bad) console.log(`  chat-bot-${kind}: ${x}`);
  return !bad.length;
};
// What is wrong with jump-to-newest in the robot line, read back to the top of a chat that scrolls.
const ARROW_PLACE = async () => {
  const wait = () => new Promise((r) => setTimeout(r, 400));
  const l = document.querySelector(".chat-log")!, foot = document.querySelector(".chat-foot")!;
  if (document.querySelector(".chat-down")) return ["jump-to-newest shows at the chat's end"];
  const without = foot.getBoundingClientRect().height;
  l.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 })); l.scrollTop = 0;
  await wait();
  const a = document.querySelector(".chat-down"), bot = foot.querySelector(".chat-bot > .robot");
  if (!a || !bot) return ["scrolled up there is no jump-to-newest or no robot"];
  const bad: string[] = [], d = a.getBoundingClientRect(), view = l.getBoundingClientRect();
  const send = document.querySelector(".chat-send")?.getBoundingClientRect();
  if (send && send.width) {
    if (Math.abs(d.width - send.width) > 1 || Math.abs(d.height - send.height) > 1) bad.push(`jump-to-newest is ${d.width}x${d.height} px, the send button ${send.width}x${send.height}`);
    if (Math.abs((d.left + d.right) / 2 - (send.left + send.right) / 2) > 1) bad.push("jump-to-newest is not on the send button's middle line");
  }
  const clear = foot.getBoundingClientRect().bottom - d.bottom;
  if (clear < 3 || clear > 5) bad.push("jump-to-newest is " + clear + " px above the divider, not about 4");
  if (/^(transparent|rgba\(.*, 0\))$/.test(getComputedStyle(a).backgroundColor)) bad.push("jump-to-newest has no solid background");
  if (Math.abs(foot.getBoundingClientRect().height - without) > 0.5) bad.push("jump-to-newest changes the line's height");
  if ([...l.querySelectorAll(".chat-turn")].some((t) => { const b = t.getBoundingClientRect(); return Math.min(b.bottom, view.bottom) > d.top + 5 && b.top < d.bottom && b.left < d.right && b.right > d.left; })) bad.push("jump-to-newest covers a message by more than the few px it may rise over the fading text");
  const phone = innerWidth <= 720, pad = phone ? getComputedStyle(a, "::after") : null, px = (v: string) => parseFloat(v) || 0;
  const tap = pad ? { left: d.left + 1 + px(pad.left), right: d.right - 1 - px(pad.right), top: d.top + 1 + px(pad.top), bottom: d.bottom - 1 - px(pad.bottom) } : d;
  if (phone && (d.width > 34.5 || d.height > 34.5)) bad.push("jump-to-newest is drawn " + Math.round(d.width) + "x" + Math.round(d.height) + " px");
  if (phone && (tap.right - tap.left < 43.5 || tap.bottom - tap.top < 43.5)) bad.push("the tap area of jump-to-newest is under 44 px");
  if (tap.bottom > document.querySelector(".qfoot")!.getBoundingClientRect().top + 0.5) bad.push("the tap area of jump-to-newest reaches the message box area");
  const btn = foot.querySelector(".chat-bot > .btn");
  if (btn && btn.getBoundingClientRect().right > tap.left) bad.push("Restart and jump-to-newest overlap");
  return bad;
};
// What is wrong with the robot line's place, as the chat stands now. `end`: the chat must be at its end.
const BOT_PLACE = (end: boolean) => {
  const b = document.querySelector(".chat-wrap > .chat-foot > .chat-bot");
  if (!b) return ["no robot line at the bottom of the chat area"];
  const bad: string[] = [], l = document.querySelector(".chat-log")!, box = b.getBoundingClientRect(), view = l.getBoundingClientRect();
  const line = document.querySelector(".qfoot")!.getBoundingClientRect().top;
  if (box.top < 0 || line - box.bottom < -1 || line - box.bottom > 8) bad.push("the robot is " + Math.round(line - box.bottom) + " px above the divider");
  if (view.bottom > box.top + 1) bad.push("the talk reaches " + Math.round(view.bottom - box.top) + " px behind the robot");
  if (!getComputedStyle(l).maskImage.includes("linear-gradient")) bad.push("the text has no fade");
  if (getComputedStyle(b).backgroundColor !== "rgba(0, 0, 0, 0)" || parseFloat(getComputedStyle(b).borderTopWidth)) bad.push("the line has a background or border");
  const turns = [...l.querySelectorAll(".chat-turn")], last = turns[turns.length - 1];
  if (end) {
    if (l.scrollHeight - l.scrollTop - l.clientHeight > 2) bad.push("the chat is not at its end");
    if (!last || last.getBoundingClientRect().bottom > view.bottom - 14 + 1) bad.push("the last message is in the fade");
  } else {
    if (l.scrollTop > 40) bad.push("the long chat is not scrolled up");
  }
  return bad;
};
// broken-agent-in-chat: the robot line of an agent that is not there, with its words and its Restart (44 px on a phone).
const DOWN_VIEWS = {
  gone: { down: { kind: "retry" }, say: "Stopped unexpectedly. Starting again by itself…", btn: "Restart now" },
  "gave-up": { down: { kind: "failed", why: "it stopped three times in a row right after starting" }, say: "Stopped and could not start again.", btn: "Restart" },
  "lead-hung": { down: null, say: "Lead hung: working with no output past the hung limit", btn: "Restart" },
};
const openDown = (kind: keyof typeof DOWN_VIEWS): Open => async (p, base) => {
  const v = DOWN_VIEWS[kind];
  await p.route("**/board.json*", async (r: any) => {
    const res = await r.fetch(), j = await res.json();
    for (const s of j.squads || []) {
      if (!["suspended", "on-hold", "closed", "gone"].includes(s.status)) s.status = "running";
      s.lead = { ...(s.lead || {}), verdict: v.down ? null : "hung" };
      for (const m of s.members || []) {
        for (const k of ["broken", "down", "limited", "pause", "stop_checkpoint", "wish"]) delete m[k];
        Object.assign(m, { role: "lead", terminals: 1, state: v.down ? "gone" : "working" }, v.down ? { broken: true, down: v.down } : {});
      }
    }
    await r.fulfill({ response: res, json: j });
  });
  await p.route("**/api/chat?*", async (r: any) => {
    const res = await r.fetch(), j = await res.json(), at = Math.floor(Date.now() / 1000);
    Object.assign(j, { source: "transcript", working: false, sends: [], questions: [], screen: null, turns: [...Array(kind === "gone" ? 60 : 3).keys()].map((i) => ({ role: "assistant", text: "a reply, number " + i, at: at - 90 + i })) });
    await r.fulfill({ response: res, json: j });
  });
  await reload(p);
  if (!(await openChat(p))) return false;
  if (base) return true;
  await p.waitForTimeout(3500);
  let bad: string[] = await p.evaluate((v: any) => {
    const b = document.querySelector(".chat-foot > .chat-bot");
    if (!b) return ["no robot line"];
    const bad: string[] = [], say = b.querySelector(".chat-botsay"), btn = b.querySelector("button");
    if (!say || say.textContent !== v.say) bad.push("says " + (say && say.textContent));
    if (!btn || btn.textContent !== v.btn) bad.push("button " + (btn && btn.textContent));
    else {
      const r = btn.getBoundingClientRect();
      if (innerWidth <= 600 && r.height < 43.5) bad.push("the button is " + Math.round(r.height) + " px high");
      if (r.right > innerWidth) bad.push("the button is off screen");
    }
    if (b.querySelectorAll('[role="status"]').length !== 1) bad.push("not one status region");
    // A phone has no tooltip: the reason wraps and is readable in full, and a longer one is cut after 3 lines.
    if (innerWidth === 390 && v.down?.why) {
      const why = b.querySelector<HTMLElement>(".chat-botwhy");
      if (!why || why.textContent !== v.down.why) bad.push("the reason says " + (why && why.textContent));
      else {
        if (why.scrollWidth > why.clientWidth + 1 || why.scrollHeight > why.clientHeight + 1) bad.push("the reason is cut");
        const text = why.firstChild!, old = text.nodeValue!;
        text.nodeValue = (old + " ").repeat(6);
        const line = parseFloat(getComputedStyle(why).lineHeight) || 15, lines = Math.round(why.clientHeight / line);
        if (lines !== 3 || why.scrollHeight <= why.clientHeight + 1) bad.push("a long reason shows " + lines + " lines, not 3 and a cut");
        text.nodeValue = old;
      }
    }
    return bad;
  }, v);
  bad = bad.concat(await p.evaluate(BOT_PLACE, true));
  if (kind === "gone") bad = bad.concat(await p.evaluate(ARROW_PLACE));
  for (const x of bad) console.log(`  chat-bot-${kind}: ${x}`);
  return !bad.length;
};
// The long card at its open size, then ⤢: the body scrolls on its own, ✕ and Send stay on screen, and ⤢ fills the panel.
const LONG_CARD = `(() => { const q = (s) => document.querySelector(".chat " + s) || document.querySelector(".mbox.chat" + s), bad = [];
  const box = document.querySelector(".mbox.chat"), body = box.querySelector(".chat-dbody"), dock = box.querySelector(".chat-dock"), wrap = box.querySelector(".chat-wrap");
  if (!body || !dock) return ["no open card"];
  const B = box.getBoundingClientRect(), on = (s) => { const b = box.querySelector(s).getBoundingClientRect(); return b.width > 0 && b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight; };
  if (!(body.scrollHeight > body.clientHeight + 20)) bad.push("the card body does not scroll " + body.scrollHeight + "/" + body.clientHeight);
  body.scrollTop = 99999; const top = dock.querySelector(".chat-dhd").getBoundingClientRect(); if (top.top < dock.getBoundingClientRect().top - 1) bad.push("the top line scrolled away"); body.scrollTop = 0;
  if (!on(".mhd .mclose")) bad.push("✕ is off screen"); if (!on(".chat-send")) bad.push("Send is off screen");
  const cap = (innerWidth <= 600 ? 0.5 : 0.6) * B.height; if (dock.getBoundingClientRect().height > cap + 2) bad.push("open card " + Math.round(dock.getBoundingClientRect().height) + " px, cap " + Math.round(cap));
  if (wrap.getBoundingClientRect().height < 100) bad.push("the chat above the card is " + Math.round(wrap.getBoundingClientRect().height) + " px");
  box.querySelector(".chat-dfull").click();
  return new Promise((ok) => setTimeout(() => {
    const d = box.querySelector(".chat-dock").getBoundingClientRect(), hd = box.querySelector(".mhd").getBoundingClientRect(), tabs = box.querySelector(".chat-tabs"), foot = box.querySelector(".qfoot").getBoundingClientRect();
    const from = (tabs || box.querySelector(".mhd")).getBoundingClientRect().bottom;
    if (d.top - from > 2 || foot.top - d.bottom > 12) bad.push("⤢ does not fill the panel: " + Math.round(d.top - from) + " above, " + Math.round(foot.top - d.bottom) + " below");
    if (getComputedStyle(box.querySelector(".chat-wrap")).visibility !== "hidden") bad.push("the log still shows under ⤢");
    if (!on(".mhd .mclose")) bad.push("⤢: ✕ is off screen"); if (!on(".chat-send")) bad.push("⤢: Send is off screen");
    ok(bad);
  }, 300)); })()`;
// phone-chat-card U1: under a long conversation the open card keeps its header and its body's first line, and the body stays inside it.
const SQUEEZE = `(() => { const box = document.querySelector(".mbox.chat"), dock = box && box.querySelector(".chat-dock.open"), body = dock && dock.querySelector(".chat-dbody");
  if (!body) return ["no open card"];
  const bad = [], n = box.querySelectorAll(".chat-turn").length, d = dock.getBoundingClientRect(), b = body.getBoundingClientRect(), h = dock.querySelector(".chat-dhd").getBoundingClientRect(), s = getComputedStyle(body);
  const need = h.height + parseFloat(s.paddingTop) + parseFloat(getComputedStyle(body.querySelector(".chat-qprompt") || body).lineHeight);
  if (n < 80) bad.push("only " + n + " turns in the log");
  if (d.height < need) bad.push("card " + Math.round(d.height) + " px, header and first line need " + Math.round(need));
  if (b.top < d.top - 1 || b.bottom > d.bottom + 1 || b.left < d.left - 1 || b.right > d.right + 1) bad.push("the body " + Math.round(b.top) + "→" + Math.round(b.bottom) + " leaves the card " + Math.round(d.top) + "→" + Math.round(d.bottom));
  return bad; })()`;
// chat-key-buttons U1: what each chat view must show, run in the page; returns the list of problems.
const CHAT_CHECK = (want: string) => `((want) => { const q = (s) => document.querySelector(".chat " + s), all = (s) => [...document.querySelectorAll(".chat " + s)], bad = [];
  const card = q(".chat-card"), vis = (e) => e && e.getBoundingClientRect().width > 0;
  if (want === "paused") { const b = q(".chat-pause"), r = b && b.getBoundingClientRect(), btn = b && b.querySelector("button"), x = btn && btn.getBoundingClientRect();
    if (q(".chat-in")) bad.push("a paused role still has a message box");
    if (!b) bad.push("no pause bar"); else { if (r.left < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) bad.push("the pause bar leaves the screen: " + Math.round(r.left) + "→" + Math.round(r.right) + " bottom " + Math.round(r.bottom)); if (!/Paused since/.test(b.textContent)) bad.push("the bar does not say since when"); if (!btn || btn.textContent !== "Resume squad" || x.right > innerWidth) bad.push("Resume squad is not on screen"); else if (innerWidth <= 600 && x.height < 44) bad.push("Resume is " + Math.round(x.height) + " px tall"); }
    return bad; }
  if (!card) bad.push("no .chat-card"); else {
    const kids = [...card.querySelectorAll("button:not(.chat-scrtog)")].map((b) => b.className.replace(/btn |chat-round /g, "").trim());
    const okKids = want === "long" || want === "long-menu" || want === "working" || want === "limited" || want === "menu" || want === "screen" || want === "question" || want === "send-now" || want === "no-turn" ? ["chat-attach", "chat-stop", "chat-send pri"] : ["chat-attach", "chat-send pri"];
    if (JSON.stringify(kids.map((k) => k.replace("pri chat-send", "chat-send pri"))) !== JSON.stringify(okKids)) bad.push("card buttons " + kids);
    const r = card.getBoundingClientRect(); if (r.height > 200) bad.push("card is " + Math.round(r.height) + " px tall");
    if (parseFloat(getComputedStyle(card).borderTopLeftRadius) < 16) bad.push("card radius");
    for (const b of card.querySelectorAll("button")) { const x = b.getBoundingClientRect(); if (x.width < 32 || x.height < 32 || x.width > 34 || (b.className.indexOf("chat-attach") < 0 && x.width !== x.height)) bad.push("round button " + b.className + " " + Math.round(x.width) + "x" + Math.round(x.height)); }
  }
  const keys = q(".chat-keys"), scr = q(".chat-row .chat-scrtog");
  if (want === "screen") { const n = keys ? keys.querySelectorAll("button").length : 0; if (n !== 8) bad.push("Screen shows " + n + " keys, not Esc ↑ ↓ ⏎ ⇥ 1 2 3"); if (keys && card && keys.getBoundingClientRect().bottom > card.getBoundingClientRect().top + 1) bad.push("keys not above the card"); }
  else if (keys) bad.push("Chat shows a key row");
  if (want === "idle") { if (q(".chat-stop")) bad.push("idle shows ■"); if (q(".chat-dock")) bad.push("idle shows a question card"); }
  if (want === "limited") { const b = q(".chat-limit"), r = b && b.getBoundingClientRect(), btn = b && b.querySelector("button"), x = btn && btn.getBoundingClientRect();
    if (!b) bad.push("no usage-limit bar"); else { if (r.left < 0 || r.right > innerWidth + 0.5) bad.push("the limit bar sticks out: " + Math.round(r.left) + "→" + Math.round(r.right)); if (!/Usage limit/.test(b.textContent)) bad.push("the bar has no text"); if (!x || x.width < 32 || x.right > innerWidth) bad.push("Restart is not on screen"); if (card && r.bottom > card.getBoundingClientRect().top + 1) bad.push("the bar is not above the composer"); } }
  if (want === "working" && !(q(".chat-stop") && q(".chat-stop").closest(".chat-card"))) bad.push("working has no ■ in the card");
  if (want === "question") { const qv = q(".chat-q"); if (!qv) bad.push("no Question view"); else { for (const b of qv.querySelectorAll(".chat-qopt")) { const x = b.getBoundingClientRect(); if (x.height < 44) bad.push("choice " + Math.round(x.height) + " px tall"); } if (!qv.querySelector(".chat-qopt")) bad.push("no choices"); } if (!q(".chat-dock.open")) bad.push("the card is not open"); if (!(q(".chat-wrap") && q(".chat-wrap").getBoundingClientRect().height >= 100)) bad.push("no chat above the card"); if (keys) bad.push("Question shows a key row"); }
  if (want === "menu") { const b = q(".chat-dock.folded .chat-dline"); if (!b || !/▴/.test(b.textContent)) bad.push("no folded menu line"); else if (b.getBoundingClientRect().height > 70) bad.push("the folded line is " + Math.round(b.getBoundingClientRect().height) + " px tall"); }
  if (want === "screen" && !q(".chat-dock.open .chat-qopt")) bad.push("the screen menu has no card with options");
  if (want === "long-menu" && innerWidth <= 600) {
    const m = q(".chat-menu"); if (!m) bad.push("no .chat-menu"); else {
      const b = m.getBoundingClientRect(); if (b.left < 0 || b.right > innerWidth || b.bottom > innerHeight) bad.push("menu " + Math.round(b.left) + "→" + Math.round(b.right) + " (bottom " + Math.round(b.bottom) + ") not inside " + innerWidth + "x" + innerHeight);
      if (b.top < q(".mhd").getBoundingClientRect().bottom - 1) bad.push("the menu does not open under the header");
      const first = m.querySelector(".chat-swlabel"); if (!first || first.scrollWidth <= first.clientWidth) bad.push("the over-wide label is not cut");
      for (const it of m.querySelectorAll(".chat-mi")) { const x = it.getBoundingClientRect(), l = it.querySelector(".chat-swlabel"); if (x.height < 44) bad.push("menu row " + Math.round(x.height) + " px tall"); if (x.right > b.right + 1 || l.getBoundingClientRect().right > x.right + 1) bad.push("menu row sticks out: " + l.textContent); if (l.scrollWidth > l.clientWidth && getComputedStyle(l).textOverflow !== "ellipsis") bad.push("cut without an ellipsis: " + l.textContent); }
    }
  }
  if (want === "send-now") {
    const now = q(".chat-turn .chat-ctl .chat-now"), send = q(".chat-send");
    if (!vis(now) || now.textContent !== "Send now") bad.push("no Send now under the waiting chat");
    if (!send || send.getAttribute("aria-label") !== "Send" || send.textContent !== "↑") bad.push("the Send button does not read Send");
  }
  if (want === "no-turn") {
    const lines = all(".chat-noturn"), l = lines[0], r = l && l.getBoundingClientRect();
    if (lines.length !== 1 || !vis(l) || l !== all(".chat-turn.op").at(-1).querySelector(".chat-noturn")) bad.push("not one mid-turn line under the newest waiting chat: " + lines.length);
    else { if (r.left < 0 || r.right > innerWidth + 0.5) bad.push("the mid-turn line leaves the screen: " + Math.round(r.left) + "→" + Math.round(r.right)); if (innerWidth >= 375 && r.height > 22) bad.push("the mid-turn line wraps: " + Math.round(r.height) + " px"); }
    if (q(".chat-now")) bad.push("Send now shows for a member that cannot take it");
  }
  // chat-view-switcher U1: Screen sits in .chat-row, never in the header and never as a row of its own.
  if (want !== "working" && want !== "limited" && want !== "send-now" && want !== "no-turn" && !scr) bad.push("Screen toggle is not in .chat-row");
  if (q(".mhd .chat-scrtog, .mhd .chat-scr, .mhd .chat-seg")) bad.push("a view switch is in the header");
  if (scr) { const a = q(".chat-row .chat-attach").getBoundingClientRect(), t = scr.getBoundingClientRect(); if (Math.abs((a.top + a.bottom) - (t.top + t.bottom)) > 4) bad.push("Screen toggle is on a row of its own"); }
  // mobile-chat-close-hidden U1: on a phone the header is one row with ✕ on screen and never overflows.
  if (want === "long" && innerWidth <= 600) {
    const hd = q(".mhd"), x = q(".mhd .mclose").getBoundingClientRect(), dot = q('.chat-tab[title="tester"] .chat-new');
    if (!vis(dot)) bad.push("the tester's tab shows no new-reply dot");
    if (x.right > innerWidth) bad.push("✕ right edge " + Math.round(x.right) + " past " + innerWidth);
    if (hd.scrollWidth !== innerWidth) bad.push("header scrollWidth " + hd.scrollWidth + " is not " + innerWidth);
    if (hd.getBoundingClientRect().height > 80) bad.push("the header is " + Math.round(hd.getBoundingClientRect().height) + " px tall, not one row");
  }
  const lab = q('.chat-tab[title="tester"] .chat-swlabel'); if (lab && lab.textContent === "tester" && lab.scrollWidth > lab.clientWidth) bad.push("the short label tester is cut");
  return bad; })(${JSON.stringify(want)})`;
// chat quote: select the first line of the newest reply in the chat log (a real range on its text), so the Quote button shows;
// `press` also taps it and needs the line in the card above the box, the box empty, and a ✕ that is 44 px on a touch screen. The base page has no button: it only opens the chat.
const quoteView = (press: boolean): Open => async (p, base) => {
  await p.route("**/api/chat?*", async (r: any) => {
    const res = await r.fetch(), j = await res.json();
    j.turns = [...(j.turns ?? []), { role: "assistant", text: "A reply line to quote back, long enough to wrap on a phone screen.\n\nA second paragraph.", at: Math.floor(Date.now() / 1000) }];
    await r.fulfill({ response: res, json: j });
  });
  if (!(await openChat(p))) return false;
  await p.waitForTimeout(800);
  if (base) return true;
  const picked = await p.evaluate(() => {
    const md = [...document.querySelectorAll(".chat-log .chat-turn.agent .md")].pop() as HTMLElement | undefined;
    if (!md) return "";
    const w = document.createTreeWalker(md, NodeFilter.SHOW_TEXT); let n = w.nextNode() as Text | null;
    while (n && !(n.textContent || "").trim()) n = w.nextNode() as Text | null;
    if (!n) return "";
    const line = (n.textContent || "").split("\n")[0].trim(), at = (n.textContent || "").indexOf(line), g = document.createRange();
    g.setStart(n, at); g.setEnd(n, at + line.length);
    const s = getSelection()!; s.removeAllRanges(); s.addRange(g);
    return line;
  });
  if (!picked) return false;
  const touch = await p.evaluate(() => matchMedia("(pointer:coarse)").matches);
  const sel = await p.evaluate(() => { const r = getSelection()!.getRangeAt(0).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  await p.waitForTimeout(600);   // the button waits for the selection to settle
  const b = p.locator(".chat-quote"), box = (await b.count()) ? await b.boundingBox() : null, vp = p.viewportSize();
  if (!box || box.width < 44 || box.height < 44 || box.x < 0 || box.y < 0 || box.x + box.width > vp.width || box.y + box.height > vp.height) { console.log(`  chat-quote: the Quote button is missing, under 44 px or off screen (${JSON.stringify(box)})`); return false; }
  if (!touch) {
    // A mouse context keeps the button by the selection (below its end or above its start), not docked at the log's bottom.
    const near = box.x + box.width >= sel.x - 80 && box.x <= sel.x + sel.w + 80 && box.y + box.height >= sel.y - 80 && box.y <= sel.y + sel.h + 80;
    if (!near) { console.log(`  chat-quote: on a pointer device the Quote button is not next to the selection (${JSON.stringify({ box, sel })})`); return false; }
  } else {
  // Docked: inside the log's bottom strip, clear of the ↓ button, so the phone's own selection menu cannot cover it.
  const lg = await p.locator(".chat-log").boundingBox(), dn = (await p.locator(".chat-down").count()) ? await p.locator(".chat-down").boundingBox() : null;
  if (!lg || box.y + box.height < lg.y + lg.height - 70 || box.y + box.height > lg.y + lg.height || (dn && box.x < dn.x + dn.width && box.x + box.width > dn.x && box.y < dn.y + dn.height && box.y + box.height > dn.y)) { console.log(`  chat-quote: the Quote button is not docked at the log's bottom (${JSON.stringify({ box, lg, dn })})`); return false; }
  }
  if (!press) return true;
  await b.click(); await p.waitForTimeout(300);
  const got = await p.locator(".chat-in").first().inputValue(), card = (await p.locator(".chat-qtxt").count()) ? await p.locator(".chat-qtxt").textContent() : null;
  if (got !== "" || card !== picked) { console.log(`  chat-quote: the box holds ${JSON.stringify(got)} and the card ${JSON.stringify(card)}, not the quoted line in the card`); return false; }
  const rm = await p.locator('.chat-qrm[aria-label="Remove the quote"]').boundingBox();
  if (!rm || (touch && (rm.width < 44 || rm.height < 44))) { console.log(`  chat-quote: the ✕ is missing or under 44 px (${JSON.stringify(rm)})`); return false; }
  const f = await p.evaluate(() => { const e = document.activeElement as HTMLTextAreaElement | null; return { box: !!e && e.classList.contains("chat-in"), end: !!e && e.selectionStart === e.value.length }; });
  if (!f.box || !f.end) { console.log(`  chat-quote: after the tap the compose box is not focused with the cursor at the end (${JSON.stringify(f)})`); return false; }
  return (await p.locator(".chat-quote").count()) === 0;
};
// a sent message with quotes: the tall one is cut with a 44 px "Show all" that opens it, the short one has no button, and the quote's text keeps 4.5:1.
const quoteSentView: Open = async (p, base) => {
  await p.route("**/api/chat?*", async (r: any) => {
    const res = await r.fetch(), j = await res.json();
    j.turns = [...(j.turns ?? []), { role: "user", from: "operator", text: "> A long quoted reply with a list:\n>\n> - the first point of it\n> - the second point of it\n> - the third point of it\n> - the fourth point of it\n> - the fifth point of it\n\nDo the second one.\n\n> A short quote.\n\nAnd this is fine.", at: Math.floor(Date.now() / 1000) }];
    await r.fulfill({ response: res, json: j });
  });
  if (!(await openChat(p))) return false;
  await p.waitForTimeout(800);
  if (base) return true;
  const got = await p.evaluate(() => {
    const rgb = (s: string) => (s.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
    const lum = (s: string) => rgb(s).map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
    const qs = [...document.querySelectorAll(".chat-turn.op .chat-qb")], q = qs[0], b = q?.querySelector(".chat-qmore") as HTMLElement | null;
    const [hi, lo] = q ? [lum(getComputedStyle(q).color), lum(getComputedStyle(q.closest(".bubble")!).backgroundColor)].sort((x, y) => y - x) : [0, 0];
    b?.scrollIntoView({ block: "center" });
    return { n: qs.length, buttons: document.querySelectorAll(".chat-qmore").length, h: b ? b.getBoundingClientRect().height : 0, contrast: (hi + 0.05) / (lo + 0.05), touch: matchMedia("(pointer:coarse)").matches, cut: q?.querySelector(".chat-qbody")?.getBoundingClientRect().height || 0 };
  });
  if (got.n !== 2 || got.buttons !== 1 || (got.touch && got.h < 44) || got.contrast < 4.5 || got.cut > 90) { console.log(`  chat-quote-sent: ${JSON.stringify(got)}`); return false; }
  await p.locator(".chat-qmore").click(); await p.waitForTimeout(200);
  const open = await p.evaluate(() => ({ exp: document.querySelector(".chat-qmore")?.getAttribute("aria-expanded"), h: document.querySelector(".chat-qb .chat-qbody")!.getBoundingClientRect().height }));
  if (open.exp !== "true" || open.h <= got.cut) { console.log(`  chat-quote-sent: Show all did not open the quote (${JSON.stringify(open)})`); return false; }
  return true;
};
// chat follows the keyboard: a log pinned to the newest message stays there when the viewport shrinks by ~300 px (keyboard up) and
// grows back; a log scrolled up stays where it is. The base page only opens the chat.
const keyboardView = (up: boolean): Open => async (p, base) => {
  await p.route("**/api/chat?*", async (r: any) => {
    const res = await r.fetch(), j = await res.json();
    const t = Math.floor(Date.now() / 1000);
    j.turns = [...(j.turns ?? []), ...Array.from({ length: 14 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `Message ${i} with enough words to take a couple of lines on a phone screen.`, at: t }))];
    await r.fulfill({ response: res, json: j });
  });
  if (!(await openChat(p))) return false;
  await p.waitForTimeout(800);
  if (base) return true;
  const vp = p.viewportSize()!;
  const lastShown = () => p.evaluate(() => { const l = document.querySelector(".chat-log") as HTMLElement, k = l.lastElementChild as HTMLElement; const a = l.getBoundingClientRect(), b = k.getBoundingClientRect(); return b.bottom <= a.bottom + 2 && b.bottom > a.top; });
  await p.evaluate((u: boolean) => { const l = document.querySelector(".chat-log") as HTMLElement; l.scrollTop = u ? 0 : l.scrollHeight; }, up);
  await p.waitForTimeout(300);
  const top0 = await p.evaluate(() => (document.querySelector(".chat-log") as HTMLElement).scrollTop);
  await p.setViewportSize({ width: vp.width, height: vp.height - 300 }); await p.waitForTimeout(500);
  if (up) {
    const t = await p.evaluate(() => (document.querySelector(".chat-log") as HTMLElement).scrollTop);
    if (t !== top0) { console.log(`  chat-keyboard: a log scrolled up moved (${top0} to ${t})`); return false; }
  } else if (!(await lastShown())) { console.log("  chat-keyboard: the newest message left the view when the viewport shrank"); return false; }
  await p.setViewportSize(vp); await p.waitForTimeout(500);
  if (!up && !(await lastShown())) { console.log("  chat-keyboard: the newest message left the view when the viewport grew back"); return false; }
  return true;
};
// The top tiles with the board's numbers set by the view: each named tile shows its big value, its level's colour
// ("" = none), the lines below in order, and no cut caption.
const tileView = (set: { header?: object; accounts?: object; machine?: Record<string, string>; stuck?: number }, want: Record<string, string[]>): Open => async (p, base) => {
  await p.route("**/board.json*", async (r: any) => {
    const res = await r.fetch().catch(() => null), j = res && await res.json().catch(() => null);
    if (!j) return;
    const lv = set.machine ?? {}, level = Object.values(lv).includes("crit") ? "crit" : Object.values(lv).includes("warn") ? "warn" : "ok";
    Object.assign(j.header, { builders_total: 6, builders_normal: 3, builders_light: 0, builders_of: 6, builders_light_of: 0, builders_all: null, builders_hosts: [], builders_over: null, builders_seats: null, brake: null, ci_running: 0, ci_failing: 0, drafts: 0, ...set.header });
    j.github = null;
    j.accounts_summary = { total: 6, free: 6, limited: [], credits: [], login: [], near: [], level: "ok", ...set.accounts };
    j.flow = { ...j.flow, counts: { queued: 0, building: 3, pr_open: 5, needs_you: 0, merging: 0, paused: 0, open_prs: 5 },
      cards: Array.from({ length: set.stuck ?? 0 }, (_, i) => ({ project: j.project, squad: "manual-testing", unit: "stuck-" + i, slug: "stuck-" + i, stage: "building", stuck: true })) };
    j.machine = { host: "main", cores: 8, observed_at: Math.floor(Date.now() / 1000), stale: false, cadence_s: 30, disks: [], groups: [], squads: [], level, worse: "mem", worktrees: 3, terminals: 3,
      load: { load1: 6, load5: 6, load15: 6, pct: 75, x: 0.8, level: lv.load ?? "ok" }, mem: { pct: 40, total_kb: 64e6, avail_kb: 38e6, level: lv.mem ?? "ok" },
      swap: { pct: 71, total_kb: 8e6, level: lv.swap ?? "ok" }, disk: { path: "/", used_pct: 92, free_pct: 8, total_kb: 5e8, level: lv.disk ?? "ok" }, psi: { cpu: 0, mem: 0, io: 0, note: null } };
    await r.fulfill({ response: res, json: j }).catch(() => {});
  });
  await reload(p);
  await shown(p, ".tiles .tile");
  await p.waitForTimeout(800);
  if (base) return true;
  const seen: Record<string, { value: string; level: string; lines: string[]; cut: boolean }> = await p.evaluate(() => Object.fromEntries([...document.querySelectorAll(".tiles .tile")].map((t) => {
    const td = t.querySelector(".td") as HTMLElement, kids = [...td.children].filter((c) => c.tagName === "DIV");
    return [t.querySelector(".tl")!.textContent!, { value: t.querySelector(".tv")!.textContent!, level: t.classList.contains("crit") ? "crit" : t.classList.contains("warn") ? "warn" : "",
      lines: (kids.length ? kids : [td]).map((c) => c.textContent!.trim()), cut: td.scrollWidth > td.clientWidth + 1 }];
  })));
  for (const [name, [value, level, ...lines]] of Object.entries(want)) {
    const t = seen[name];
    if (!t || t.value !== value || t.level !== level || t.cut || lines.some((l, i) => t.lines[i] !== l)) { console.log(`  tiles: ${name} is ${JSON.stringify(t)}, not ${JSON.stringify([value, level, ...lines])}`); return false; }
  }
  return true;
};
// A made-up disk alert, first in Needs you, in the parts bin/board/alert-view.ts gives.
const DISK_PATH = "/srv/made-up/build-caches/very-long-folder-name/layers-and-more";
const diskAlert = async (p: any) => {
  const title = "Disk / low: 40.0 GB free (8%)";
  const text = `${title}. Biggest consumers: 1. Docker build cache: 500 GB (480 GB reclaimable); 2. Host tidy ${DISK_PATH} (fixture): 12.0 GB (not judged); 3. /srv/cache: 4.0 GB. What to do: \`docker builder prune\` for the build cache, the Host tidy card for old worktrees and caches, and cleanup_tmp_globs / cleanup_trim_globs to let the loop clear a cache folder. Nothing is deleted for you; the card clears once free space is back above 18%.`;
  await p.route("**/board.json*", async (route: any) => {
    const res = await route.fetch().catch(() => null), data = res && await res.json().catch(() => null);
    if (!data) return;
    data.needs_you.unshift({ squad: "_studio", label: data.project, kind: "studio", id: "disk-1", card_squad: null, title, titled: true, text, alert: alertView(text, title), choices: [], options: [], act: null, age_min: 3, about: null, from: null, why: "free 8% < 15% (disk_card_free_pct); the card clears above 18%" });
    await route.fulfill({ response: res, json: data }).catch(() => {});
  });
  await reload(p);
  return shown(p, ".qnote .al-lead");
};
// A made-up spend card, first in Needs you, with the facts bin/board/spend-facts.ts gives. Details opened, the whole step
// is on the card and nothing is wider than the page.
const spendCard = async (p: any) => {
  const title = "Builder paused for spend";
  const step = "wrote the importer for /srv/made-up/a-very-long-folder-name/with-a-file-name-that-does-not-break.ts" + " and then checked one more row".repeat(8);
  await p.route("**/board.json*", async (route: any) => {
    const res = await route.fetch().catch(() => null), data = res && await res.json().catch(() => null);
    if (!data) return;
    data.needs_you.unshift({ squad: "_studio", label: data.project, kind: "studio", id: "spend-1", card_squad: "a-squad", card: "runaway_pause", title, titled: true, text: "The loop paused the Builder of a-long-unit-name.", choices: [{ label: "Resume" }, { label: "Keep paused" }], options: ["Resume", "Keep paused"], act: null, age_min: 3, about: null, from: null, why: null,
      spend_facts: { lines: ["How far: PR open · Builder has run 5.0h · spent 14.2M (card raised at 7.0M)", "PR: #4321 · checks failing", `Last step: ${step.slice(0, 200)}… (3.0h ago)`], pr_url: "https://github.com/example/repo/pull/4321", step } });
    await route.fulfill({ response: res, json: data }).catch(() => {});
  });
  await reload(p);
  if (!(await shown(p, ".qnote .spend-facts"))) return false;
  if (!(await click(p, ".qnote .spend-facts summary"))) return false;
  return p.evaluate(() => { const e = document.querySelector(".qnote .spend-facts")!, d = e.querySelector("details[open] > div");
    return !!d && d.getBoundingClientRect().height > 0 && e.scrollWidth <= e.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1; });
};
// The Machine section with a main and a side host: a button per host and one host's four columns; `opened` presses the side host's
// button, `stale` makes that host silent. Each column stays inside the page, and the four share one row.
const machineView = (kind: "main" | "side" | "stale"): Open => async (p) => {
  await p.route("**/board.json*", async (r: any) => {
    const res = await r.fetch(), j = await res.json();
    const host = { cores: 8, stale: false, load: { load1: 12, load5: 11, load15: 9, pct: 150, x: 1.5, level: "warn" }, mem: { pct: 62, total_kb: 64e6, avail_kb: 24e6, level: "ok" },
      swap: { pct: 71, total_kb: 8e6, level: "warn" }, disk: { free_pct: 8, used_pct: 92, level: "crit", path: "/srv/a-long-folder-name/worktrees", total_kb: 900e6 } };
    const bar = (cap: number, used: number) => ({ cap, used, segments: [{ project: "p", value: used / 2 }], other: used / 2, parts: [], free: cap - used });
    Object.assign(host, { total: {}, card: { cpu: bar(8, 6), ram: bar(64e6, 40e6) } });
    const name = "build-box-with-a-long-name";
    j.machine = { ...host, host: "box", level: "warn", consumers: [{ project: "p", label: "a-long-squad-name-builder-a-long-unit-name", ram_kb: 3e6, rss_kb: 3e6, cpu_pct: 40, procs: 9 }],
      sides: [kind === "stale" ? { host: name, stale: true, observed_at: 1, age_s: 34380 } : { ...host, host: name }] };
    await r.fulfill({ response: res, json: j });
  });
  await reload(p);
  if ((await p.locator("#machine .mhosts button").count()) !== 2 || (await p.locator("#machine .mcols:visible").count()) !== 1) return false;
  if (kind !== "main" && !(await click(p, "#machine .mhosts button:nth-child(2)"))) return false;
  await p.locator("#machine").scrollIntoViewIfNeeded(); await p.waitForTimeout(300);
  if (kind === "stale") return (await p.locator("#machine .mgone:visible").count()) === 1 && (await p.locator("#machine .mcols").count()) === 0;
  return p.evaluate(() => {
    const cols = [...document.querySelectorAll("#machine .mcol")].map((e) => e.getBoundingClientRect());
    return cols.length === 4 && cols.every((b) => b.width > 0 && b.right <= innerWidth && Math.abs(b.top - cols[0].top) < 2) && document.documentElement.scrollWidth <= innerWidth + 1; });
};

// The robot's ask bubble, open on an adopted Studio with one question asked before.
async function openStudioBubble(p: Parameters<Open>[0]) {
  await p.route("**/board.json*", async (route) => {
    const res = await route.fetch().catch(() => null), data = res && await res.json().catch(() => null);
    if (!data) return;
    data.studio = [{ label: data.project || "fixture", wt: "wt-studio", handle: "term_s", adopted: true, state: "running", others: [], unread: 0, reply_due: 0, working: false, reply_at: null, restart: null }];
    await route.fulfill({ response: res!, json: data }).catch(() => {});
  });
  await p.route("**/api/asked?*squad=_studio*", (r: any) => {
    const q = new URL(r.request().url()).searchParams, project = q.get("project") || "fixture";
    const asked = q.get("state") === "new" ? [] : [{ id: 1, project, squad: "_studio", to: "studio", text: "How far are the squads?", state: "seen", answers: [], follow_ups: [] }];
    return r.fulfill({ json: { asked, older: null } });
  });
  await reload(p);
  if (!(await click(p, "button.studio-bot"))) throw new Error("no robot");
}

// The login popup over Settings → Accounts, on one login-ended account and one request in the given state. The press
// files nothing: the post is answered here with that request's id.
const loginPopup = (state: "waiting_login" | "done"): Open => async (p) => {
  await p.route("**/board.json*", async (r: any) => {
    const res = await r.fetch().catch(() => null), j = res && await res.json().catch(() => null);
    if (!j) return;
    j.project ||= "fixture";
    j.account_kinds = [{ agent: "claude", flow: "paste" }];
    j.accounts = [{ agent: "claude", account: "work", label: "a-very-long-account-name@example.com", tag: "ds only", plan: "Max", disabled: false, session_pct: 20, weekly_pct: 2, users: [], hosts: ["main"], login: { since: 1 } }];
    j.account_adds = [{ id: 9, agent: "claude", name: "work", relogin: true, label: "a-very-long-account-name@example.com", project: j.project, state, queued: false, folder: false, flow: "paste", host: null,
      url: state === "done" ? null : "https://example.test/login", device_code: null, why: null, line: null, text: state === "done" ? "logged in again: a-very-long-account-name@example.com" : null, error: null }];
    await r.fulfill({ response: res, json: j }).catch(() => {});
  });
  await p.route("**/api/account-add", (r: any) => r.fulfill({ status: 202, json: { ok: true, id: 9 } }).catch(() => {}));
  await reload(p);
  return (await openSection("Accounts")(p)) && (await click(p, "#settings .acct-relogin")) && (await shown(p, state === "done" ? ".login-dlg .login-close" : ".login-dlg .login-open"));
};
// The window of a `login ended` card, whose account can log in: Log in again in its foot, beside Dismiss and Send.
const loginCardWindow: Open = async (p) => {
  await p.route("**/board.json*", async (r: any) => {
    const res = await r.fetch().catch(() => null), j = res && await res.json().catch(() => null);
    if (!j) return;
    j.project ||= "fixture";
    j.account_kinds = [{ agent: "claude", flow: "paste" }];
    j.accounts = [{ agent: "claude", account: "work", label: "a-very-long-account-name@example.com", tag: "ds only", plan: "Max", disabled: false, session_pct: 20, weekly_pct: 2, users: [], hosts: ["main"], login: { since: 1 } }];
    const title = "a-very-long-account-name@example.com: login ended";
    j.needs_you.unshift({ squad: "_studio", label: j.project, kind: "studio", id: "login-1", card_squad: null, card: "login_ended", login: { agent: "claude", account: "work" }, title, titled: true, text: title,
      choices: [{ label: "Logged in" }, { label: "Switch it off" }], options: ["Logged in", "Switch it off"], act: null, age_min: 3, about: null, from: null, why: null });
    await r.fulfill({ response: res, json: j }).catch(() => {});
  });
  await reload(p);
  return (await click(p, ".qnote")) && (await shown(p, ".modal .qfoot .acct-relogin"));
};
// The login popup over the card's window, by real keys: the focus starts on the popup's box, Tab and Shift+Tab stay
// inside, and no Enter answers the card behind. The old board (`base`) is only opened.
const loginKeys: Open = async (p, base) => {
  if (!(await loginCardWindow(p, base))) return false;
  const posts: string[] = [];
  await p.route("**/api/account-add", (r: any) => { posts.push("account-add"); return r.fulfill({ status: 202, json: { ok: true, id: 9 } }); });
  p.on("request", (r: any) => { if (r.url().includes("api/answer")) posts.push("answer"); });
  if (!(await click(p, ".modal .qfoot .acct-relogin")) || !(await shown(p, ".login-dlg .login-body"))) return false;
  if (base) return true;
  const where = () => p.evaluate(() => { const a = document.activeElement!; return { inside: !!a.closest(".login-dlg"), box: a.matches(".login-dlg .mbox") }; });
  const start = await where();
  if (!start.box) throw new Error(`login keys: the focus did not start on the popup's box ${JSON.stringify(start)}`);
  for (const key of ["Tab", "Shift+Tab"]) for (let i = 0; i < 12; i++) {
    await p.keyboard.press(key);
    if (!(await where()).inside) throw new Error(`login keys: ${key} number ${i + 1} left the popup`);
  }
  // Enter on each stop but the close button, which would end the check.
  for (let i = 0; i < 8; i++) {
    await p.keyboard.press("Tab");
    if (!(await p.evaluate(() => document.activeElement!.matches(".mclose, a")))) await p.keyboard.press("Enter");
  }
  if (posts.join() !== "account-add" || !(await shown(p, ".login-dlg .login-body"))) throw new Error(`login keys: Enter reached something behind (${posts.join()})`);
  return true;
};
// Copy link over plain http uses a hidden text box, which the popup's hold on the focus must leave in focus.
const loginCopy: Open = async (p, base) => {
  if (!(await loginPopup("waiting_login")(p, base))) return false;
  if (base) return true;
  await p.evaluate(() => {
    Object.defineProperty(window, "isSecureContext", { value: false, configurable: true });
    document.execCommand = () => { (window as any).__copied = String(window.getSelection()) || (document.activeElement as HTMLTextAreaElement).value; return true; };
  });
  await p.getByRole("button", { name: "Copy link" }).click();
  const got = await p.evaluate(() => ({ copied: (window as any).__copied, focus: document.activeElement!.textContent }));
  if (got.copied !== "https://example.test/login" || got.focus !== "Copy link") throw new Error(`login copy: ${JSON.stringify(got)}`);
  return true;
};
const VIEWS: { name: string; strict: boolean; kind?: string; field?: string; chat?: string; paste?: boolean; open: Open }[] = [
  { name: "question", strict: true, open: (p) => click(p, ".qrow, .qnote") },
  { name: "chat", strict: true, open: async (p) => (await click(p, ".qrow, .qnote")) && (await click(p, ".modal .chat-btn")) },
  { name: "chat-working", strict: true, chat: "working", open: openChat },
  { name: "chat-bot-working", strict: true, open: openBot("work") },
  { name: "chat-bot-idle", strict: true, open: openBot("idle") },
  { name: "chat-bot-empty", strict: true, open: openBot("empty") },
  { name: "chat-bot-long", strict: true, open: openBot("long") },
  { name: "chat-bot-keyboard", strict: true, open: openBot("keyboard") },
  { name: "chat-bot-gone", strict: true, open: openDown("gone") },
  { name: "chat-bot-gave-up", strict: true, open: openDown("gave-up") },
  { name: "chat-bot-lead-hung", strict: true, open: openDown("lead-hung") },
  // The role robots: one in every member tab, and a row of them per squad in the squad menu, which is left open for the layout checks.
  { name: "chat-robots", strict: true, open: async (p, base) => {
    if (!(await openChat(p))) return false;
    if (base) return click(p, ".chat-sqbtn");
    const tabs = await p.locator(".chat-tabs .chat-tab .robot svg").count();
    return tabs > 0 && (await click(p, ".chat-sqbtn")) && (await p.locator(".chat-sqmenu .chat-mi .chat-robots .robot svg").count()) > 0;
  } },
  { name: "chat-team", strict: true, open: openTeam },
  { name: "chat-team-replies", strict: true, open: openTeamReplies },
  { name: "chat-quote", strict: true, open: quoteView(false) },
  { name: "chat-quote-filled", strict: true, open: quoteView(true) },
  { name: "chat-quote-sent", strict: true, open: quoteSentView },
  { name: "chat-keyboard", strict: true, open: keyboardView(false) },
  { name: "chat-keyboard-scrolled-up", strict: true, open: keyboardView(true) },
  { name: "chat-send-now", strict: true, chat: "send-now", open: openSendNow },
  { name: "chat-no-mid-turn", strict: true, chat: "no-turn", open: openNoTurn },
  { name: "chat-limited", strict: true, chat: "limited", open: openLimited },
  { name: "chat-paused", strict: true, chat: "paused", open: openPaused },
  { name: "chat-idle", strict: true, chat: "idle", open: openChatOf("tester") },
  // On this page the card must already be folded; a base page that opened it is folded for the 1280 comparison.
  { name: "chat-menu", strict: true, chat: "menu", open: async (p, base) => { if (!(await openChatOf("builder-platform")(p))) return false; if (base) await clickIfThere(p, ".chat-dfold"); return true; } },
  { name: "chat-question", strict: true, chat: "question", open: async (p, base) => (await openChatOf("builder-platform")(p)) && (await openCardLow(p, base)) },
  { name: "chat-screen", strict: true, chat: "screen", open: async (p) => (await openChatOf("builder-platform")(p)) && (await openCard(p)) && (await click(p, ".chat-scrtog")) },
  { name: "chat-long-question", strict: true, chat: "long-card", open: longQuestion(true) },
  { name: "chat-long-log-question", strict: true, chat: "squeeze", open: longQuestion(false, 90) },
  { name: "long-name-chat", strict: true, chat: "long", open: openLongName },
  { name: "long-name-menu", strict: true, chat: "long-menu", open: openLongMenu },
  { name: "start-squad", strict: true, open: async (p, base) => (await click(p, "button", /Start squad/)) && (base || (await startBox(p)).rows === 5) },
  // A long brief: the box stops at 16 lines or 45% of the screen and scrolls, typing keeps the cursor in view, deleting
  // shrinks it again, and above a phone the popup's top stays where it was.
  { name: "start-squad-long", strict: true, open: async (p, base) => {
    if (!(await click(p, "button", /Start squad/))) return false;
    if (base) { await p.locator(".start-text").fill(LONG_BRIEF); return true; }
    const empty = await startBox(p);
    await p.locator(".start-text").fill(LONG_BRIEF);
    await p.locator(".start-text").press("Control+End");
    await p.locator(".start-text").pressSequentially("\nthe last line");
    await p.waitForTimeout(200);
    const full = await startBox(p);
    await p.locator(".start-text").fill("short again");
    await p.waitForTimeout(200);
    const short = await startBox(p);
    await p.locator(".start-text").fill(LONG_BRIEF);
    await p.waitForTimeout(200);
    const ok = empty.rows === 5 && full.atMax && full.scrolls && full.atEnd && full.buttons && short.h === empty.h && (full.width <= 600 || full.top === empty.top);
    if (!ok) console.log("start-squad-long", JSON.stringify({ empty, full, short }));
    return ok;
  } },
  { name: "page", strict: true, kind: "page", open: async () => true },
  // The opened squad with a long plan name: on a phone the name is cut, and the row with its age, badge and menu ends inside Documents.
  { name: "squad", strict: true, kind: "page", open: async (p, base) => {
    await p.route("**/board.json*", async (route: any) => {
      const res = await route.fetch().catch(() => null), data = res && await res.json().catch(() => null);
      if (!data) return;
      for (const q of data.squads ?? []) q.plans = [{ name: "a-made-up-plan-with-a-very-long-name-that-does-not-fit-on-one-line-of-a-phone-screen.md", markdown: "# A plan", approved: true, mtime: 1 }];
      await route.fulfill({ response: res!, json: data }).catch(() => {});
    });
    await reload(p);
    if (!(await click(p, ".row.squad"))) return false;
    if (base) return true;
    await p.waitForTimeout(300);
    const why = await p.evaluate(() => {
      if (innerWidth > 600) return "";
      const row = document.querySelector(".docbox .docs .plan:has(.plan-menu-btn)");
      if (!row) return "no approved plan row in Documents";
      const out = row.closest(".docbox")!.getBoundingClientRect(), edge = Math.min(out.right, innerWidth) + 1;
      const wide = [row, ...[".pl", ".dage", ".plan-approved", ".plan-menu-btn"].map((s) => row.querySelector(s)!)].filter((e) => e.getBoundingClientRect().right > edge);
      return wide.map((e) => e.getAttribute("class") + " ends at " + Math.round(e.getBoundingClientRect().right) + " px, Documents at " + Math.round(out.right)).join("; ");
    });
    if (why) console.log("  squad: " + why);
    return !why;
  } },
  // A squad with cards its Lead handles: the count on its row opens it, and "With its Lead" lists them inside the phone's width.
  { name: "squad-cards", strict: true, kind: "page", open: async (p, base) => {
    await p.route("**/board.json*", async (r: any) => {
      const res = await r.fetch(), j = await res.json();
      const q = (j.squads || [])[0];
      const card = (id: string, extra: object) => ({ id, project: q.label, squad: "_studio", label: q.label, title: "Red PR #123 on a-long-unit-name-that-must-wrap-on-a-phone", text: "The check tests failed again after the last push: https://github.com/o/r/pull/123/checks/a-very-long-check-name-without-any-space", why: null, age_min: 660, left_min: 60, pr: { num: "123", url: "https://github.com/o/r/pull/123" }, repo_slug: "o/r", act: null, ...extra });
      if (q) q.cards = [card("sc-1", {}), card("sc-2", { left_min: null, age_min: 3000 })];
      await r.fulfill({ response: res, json: j });
    });
    await reload(p);
    if (base) return true;
    if (!(await click(p, ".row.squad .sqcards"))) return false;
    await p.waitForTimeout(300);
    const got: any = await p.evaluate(() => ({ n: document.querySelectorAll(".sqcard").length, wide: [...document.querySelectorAll(".sqcard, .sqcard *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length }));
    if (got.n !== 2 || got.wide) console.log("  squad-cards:", JSON.stringify(got));
    return got.n === 2 && !got.wide;
  } },
  // robots-in-crew: the opened squad with a long Builder name: the name wraps beside its robot, and the model line starts under it.
  { name: "squad-crew-robots", strict: true, kind: "page", open: async (p, base) => {
    await p.route("**/board.json*", async (r: any) => {
      const res = await r.fetch(), j = await res.json();
      for (const s of j.squads || []) for (const m of s.members || []) if (m.role === "builder") m.label = "builder-u12-a-builder-with-a-very-long-unit-name-that-must-wrap";
      await r.fulfill({ response: res, json: j });
    });
    await reload(p);
    if (!(await click(p, ".row.squad"))) return false;
    if (base) return true;
    const bad: string[] = await p.evaluate(() => {
      document.querySelector(".box.crew")?.scrollIntoView();
      const bad: string[] = [], rows = [...document.querySelectorAll(".crew .m:not(.head)")].filter((e) => (e as HTMLElement).offsetParent);
      if (!rows.some((e) => e.textContent!.includes("very-long-unit-name"))) bad.push("no row with the long Builder name");
      for (const e of rows) {
        const bot = e.querySelector(":scope > .robot"), nm = e.querySelector(":scope > .nm") as HTMLElement, acct = e.querySelector(":scope > .acct");
        if (!bot) { bad.push("a row has no robot: " + nm.title); continue; }
        const b = bot.getBoundingClientRect(), n = nm.getBoundingClientRect();
        if (Math.round(b.width) !== 22 || b.right > n.left) bad.push(`the robot (${Math.round(b.width)} px) is not left of the name: ` + nm.title);
        if (nm.scrollWidth > nm.clientWidth + 1) bad.push("the name does not wrap: " + nm.title);
        const a = acct && acct.getBoundingClientRect();
        if (a && a.width && Math.abs(a.left - n.left) > 1 && matchMedia("(max-width:600px)").matches) bad.push("the model line does not start under the name: " + nm.title);
      }
      return bad;
    });
    for (const x of bad) console.log(`  squad-crew-robots: ${x}`);
    return !bad.length;
  } },
  // The sky line in place of an empty Needs you section (board.json emptied of everything that waits or is wrong): at most 48px high.
  { name: "nothing-needs-you", strict: true, kind: "page", open: async (p, base) => {
    await p.route("**/board.json*", async (r: any) => {
      const res = await r.fetch().catch(() => null), j = res && await res.json().catch(() => null);
      if (!j) return;
      Object.assign(j, { needs_you: [], away: [], live_waiting: [], loop_notes: [], loop: {}, stall: null, orca_warning: false, removal: null, update: null });
      j.header = { ...j.header, needs: 0, blocking: 0, quiet: 0 };
      for (const s of j.squads ?? []) s.lead = null;
      if (j.machine) { j.machine.card = null; for (const h of j.machine.sides ?? []) h.card = null; }
      await r.fulfill({ response: res, json: j }).catch(() => {});
    });
    await reload(p);
    if (base) return true;   // the base page has no sky line
    if (!(await shown(p, "#sky svg"))) return false;
    return (await p.locator("#sky").boundingBox()).height <= 48;
  } },
  // The focus squad's row (set on board.json): it alone has the rainbow, moving, and the rainbow takes no clicks.
  { name: "focus-row", strict: true, kind: "page", open: async (p, base) => {
    await p.route("**/board.json*", async (r: any) => {
      const res = await r.fetch().catch(() => null), j = res && await res.json().catch(() => null);
      if (!j) return;
      j.squads.forEach((s: any, i: number) => { s.focus = i === 0; });
      await r.fulfill({ response: res, json: j }).catch(() => {});
    });
    await reload(p);
    if (!(await shown(p, "#squads .row.squad .sqfocus"))) return false;
    await p.locator("#squads").scrollIntoViewIfNeeded();
    if (base) return true;   // the base page has no rainbow
    const rows = await p.evaluate(() => [...document.querySelectorAll("#squads .row.squad")].map((e) => { const c = getComputedStyle(e, "::before"); return [c.animationName, c.pointerEvents].join(" "); }));
    await p.addStyleTag({ content: "*,*::before,*::after{animation:none!important}" });
    return rows.length > 1 && rows[0] === "rainbow none" && rows.slice(1).every((x) => !x.startsWith("rainbow"));
  } },
  { name: "flow", strict: true, kind: "page", open: async (p) => { await p.locator("#flow").scrollIntoViewIfNeeded(); await p.waitForTimeout(300); return (await p.locator(".flow-col").count()) > 1; } },
  // The Briefs section with its month calendar open: the row's buttons and the calendar's days are tall enough to tap on a phone, and the calendar stays inside the screen.
  { name: "briefs-calendar", strict: true, kind: "page", open: async (p, base) => {
    await p.route("**/board.json*", async (r: any) => {
      const res = await r.fetch().catch(() => null), j = res && await res.json().catch(() => null);
      if (!j) return;
      j.briefing_schedule = null;
      j.briefings = [{ date: "2026-01-13", markdown: "# Tue 13 Jan\n\nA made-up brief." }, { date: "2026-01-12" }, { date: "2026-01-09" }];
      await r.fulfill({ response: res, json: j }).catch(() => {});
    });
    await reload(p);
    const d = p.locator("details#briefs");
    if (!(await d.count())) return false;
    if (!(await d.evaluate((e: any) => e.open))) await d.locator("summary").first().click();
    await d.evaluate((e: any) => e.scrollIntoView());
    if (base) return true;   // the base page has no calendar
    if (!(await click(p, '#briefs [data-brief="date"]'))) return false;
    await p.waitForTimeout(300);
    const bad = await p.evaluate(() => {
      const out: string[] = [], cal = document.querySelector("#briefs .brief-cal");
      if (!cal) return ["no calendar"];
      const c = cal.getBoundingClientRect();
      if (c.left < 0 || c.right > document.documentElement.clientWidth) out.push(`the calendar spans ${Math.round(c.left)}-${Math.round(c.right)} px`);
      if (matchMedia("(max-width:600px)").matches)
        for (const b of document.querySelectorAll("#briefs .brief-nav button")) if (b.getBoundingClientRect().height < 43.5) out.push(`a ${Math.round(b.getBoundingClientRect().height)} px button: ` + (b.getAttribute("aria-label") || b.textContent));
      return out;
    });
    for (const x of bad) console.log(`  briefs-calendar: ${x}`);
    return !bad.length;
  } },
  { name: "evlog", strict: true, kind: "page", open: async (p) => { const d = p.locator("details#events"); if (!(await d.count())) return false; await d.locator("summary").first().click(); await p.waitForTimeout(800); return (await p.locator(".ev").count()) > 0; } },
  { name: "menu", strict: true, kind: "page", open: (p) => click(p, ".row.squad .squad-menu") },   // the row's first .acts-btn is its chat button (#412)
  { name: "settings", strict: true, open: openSettings },
  // One entry per pane, each under its own line: a unit that changes a pane adds its views under that pane's entry.
  // General: the backend line and the list of categories.
  { name: "settings-general", strict: true, open: openSection("General") },
  // Roles.
  { name: "settings-roles", strict: true, open: openSection("Roles") },
  // Skills.
  { name: "settings-skills", strict: true, open: openSection("Skills") },
  // One skill level changed: the Save bar is up.
  { name: "settings-skills-dirty", strict: true, open: async (p) => {
    if (!(await openSection("Skills")(p)) || !(await click(p, "#settings .role-name"))) return false;
    await p.locator("#settings .sk-top select").first().selectOption("off");
    await p.waitForTimeout(200);
    // The Save bar meets the bottom of the pane (no content under it), and a phone shows each skill name whole.
    return p.evaluate(() => {
      const bar = document.querySelector("#settings .rt-save"), body = document.querySelector("#settings .set-body");
      if (!bar || !body || Math.abs(body.getBoundingClientRect().bottom - bar.getBoundingClientRect().bottom) > 1) return false;
      return innerWidth > 600 || [...body.querySelectorAll(".sk-table .nm")].every((n) => n.scrollWidth <= n.clientWidth + 1);
    });
  } },
  // Pins.
  { name: "settings-pins", strict: true, open: openSection("Pins") },
  // Accounts.
  // A stacked account row writes no label over an empty cell.
  { name: "settings-accounts", strict: true, open: async (p) => {
    await p.route("**/board.json*", async (r: any) => {
      const res = await r.fetch().catch(() => null), j = res && await res.json().catch(() => null);
      if (!j) return;
      j.accounts = [{ agent: "claude", account: "fine", label: "fine@example.com", plan: "Max", disabled: false, session_pct: 20, weekly_pct: 2, users: [], hosts: ["main"] }];
      await r.fulfill({ response: res, json: j }).catch(() => {});
    });
    await reload(p);
    if (!(await openSection("Accounts")(p)) || !(await shown(p, "#settings .acct-tbl .trow>[data-l]:empty", "attached"))) return false;
    return p.evaluate(() => [...document.querySelectorAll("#settings .acct-tbl .trow>[data-l]:empty")].every((n) => (getComputedStyle(n).display === "none") === (innerWidth <= 600)));
  } },
  // A long reset time and a long host name (set on board.json): no phrase and no host pill breaks over two lines.
  { name: "settings-accounts-long", strict: true, open: async (p, base) => {
    await p.route("**/board.json*", async (r: any) => {
      const res = await r.fetch().catch(() => null), j = res && await res.json().catch(() => null);
      if (!j) return;
      const now = Math.floor(Date.now() / 1000);
      j.accounts = [{ agent: "claude", account: "long", label: "a-very-long-account-name@example.com", tag: "ds only", plan: "Max", disabled: false, session_pct: 20, weekly_pct: 2,
        session_reset: now + 3 * 3600, weekly_reset: now + 24 * 86400, users: [], hosts: ["main", "a-rather-long-side-host-name"],
        resets: { state: "reported", count: 1, first_use_by: now + 80 * 86400, grants: [{ id: "g", label: "weekly", auto: "planned", auto_at: now + 79 * 86400 }] } }];
      await r.fulfill({ response: res, json: j }).catch(() => {});
    });
    await reload(p);
    if (!(await openSection("Accounts")(p))) return false;
    if (base) return true;   // the base page breaks them: only this page is held to it
    await p.waitForTimeout(500);
    const { n, broken } = await p.evaluate(() => {
      const els = [...document.querySelectorAll("#settings .acct-tbl .rs>span, #settings .acct-tbl .frs>span, #settings .acct-tbl .frs .rs, #settings .acct-tbl .bdg.where")];
      const lines = (e: Element) => { const g = document.createRange(); g.selectNodeContents(e); return new Set([...g.getClientRects()].map((x) => Math.round(x.top / 6))).size; };
      const broken = els.filter((e) => lines(e) > 1).map((e) => e.textContent);
      return { n: els.length, broken };
    });
    if (broken.length) console.log("accounts: broken over lines: " + broken.join(" | "));
    return n >= 6 && !broken.length;
  } },
  // Every kind of account at once, given disabled first: one table, and on a phone one compact card each. An ordinary
  // card is at most 180 px tall, its button is on the name's line and its two usage bars sit side by side.
  { name: "settings-accounts-mixed", strict: true, open: async (p, base) => {
    await p.route("**/board.json*", async (r: any) => {
      const res = await r.fetch().catch(() => null), j = res && await res.json().catch(() => null);
      if (!j) return;
      const now = Math.floor(Date.now() / 1000);
      const acct = (account: string, more: object) => ({ agent: "claude", account, label: account + "@example.com", tag: "ds only", plan: "Max", disabled: false, session_pct: 20, weekly_pct: 2,
        session_reset: now + 3 * 3600, weekly_reset: now + 5 * 86400, users: [], hosts: ["main", "side-mac"], resets: { state: "reported", count: 1, first_use_by: now + 80 * 86400, grants: [] }, ...more });
      j.accounts = [acct("off", { disabled: true }), acct("fine", { default: true }), acct("broke", { credits: { notice: "balance too low", link: "https://example.test/billing" } }),
        acct("ended", { login: true }), acct("weekly", { limits: { state: "reported", limits: [] }, session_pct: null })];
      await r.fulfill({ response: res, json: j }).catch(() => {});
    });
    await reload(p);
    if (!(await openSection("Accounts")(p))) return false;
    if (base) return true;   // the base page has two tables and no cards
    await p.waitForTimeout(500);
    const bad = await p.evaluate(() => {
      const bad: string[] = [], lists = document.querySelectorAll("#settings .acct-list"), rows = [...document.querySelectorAll("#settings .acct-list .trow:not(.thead)")];
      if (lists.length !== 1 || rows.length !== 5) bad.push(lists.length + " tables, " + rows.length + " rows");
      if (innerWidth > 600) return bad;
      for (const row of rows.filter((x) => /(fine|off|weekly)@/.test(x.textContent!))) {
        const at = (q: string) => row.querySelector(q)!.getBoundingClientRect(), who = row.querySelector(".t")!.textContent, h = row.getBoundingClientRect().height;
        const name = at("[data-l=Account] .t"), btn = at(".mbtns .abtn"), five = at('[data-l="5-hour"]'), seven = at('[data-l="7-day"]');
        if (innerWidth === 375 && h > 180) bad.push(who + " is " + Math.round(h) + " px tall");
        if (Math.abs(btn.top - name.top) > 12 || btn.left < name.left) bad.push(who + ": the button is not on the name's line");
        if (Math.abs(five.top - seven.top) > 2 || seven.left < five.right) bad.push(who + ": the usage bars are not side by side");
      }
      return bad;
    });
    if (bad.length) console.log("accounts mixed: " + bad.join(" | "));
    return !bad.length;
  } },
  // Log in on <host>: one online host by name, one offline host with its reason as text, and two hosts as an open list.
  { name: "settings-accounts-side-login", strict: true, open: async (p, base) => {
    await p.route("**/board.json*", async (r: any) => {
      const res = await r.fetch().catch(() => null), j = res && await res.json().catch(() => null);
      if (!j) return;
      const on = { name: "side-mac", online: true }, off = { name: "side-mini", online: false };
      const acct = (account: string, login_hosts: object[]) => ({ agent: "claude", account, label: account + "@example.com", tag: "ds only", plan: "Max", disabled: false, session_pct: 20, weekly_pct: 2, users: [], hosts: ["main"], login_hosts });
      j.project ||= "fixture";
      j.accounts = [acct("one", [on]), acct("away", [off]), acct("two", [on, off])];
      await r.fulfill({ response: res, json: j }).catch(() => {});
    });
    await reload(p);
    if (!(await openSection("Accounts")(p))) return false;
    if (base) return true;   // the base page has no such button
    await p.waitForTimeout(500);
    await p.evaluate(() => ([...document.querySelectorAll("#settings .acct-side-login")].find((b) => b.textContent === "Log in on…") as HTMLElement | undefined)?.click());
    await p.waitForTimeout(300);
    const bad = await p.evaluate(() => {
      const bad: string[] = [], texts = [...document.querySelectorAll("#settings .acct-side button, #settings .acct-side .lu")].map((e) => e.textContent!.trim());
      const want = ["Log in on side-mac", "Log in on side-mini", "side-mini is offline", "Log in on…", "side-mac", "side-mini · offline", "side-mini is offline"];
      if (texts.join("|") !== want.join("|")) bad.push("shows " + texts.join("|"));
      for (const e of document.querySelectorAll("#settings .acct-side button")) {
        const b = e.getBoundingClientRect(), row = e.closest(".trow")!.getBoundingClientRect();
        if (b.left < row.left - 1 || b.right > row.right + 1) bad.push(e.textContent + " sticks out of its row");
      }
      return bad;
    });
    if (bad.length) console.log("accounts side login: " + bad.join(" | "));
    return !bad.length;
  } },
  // Hosts.
  // A host's logins take the card's whole width, so no login breaks in the middle of a word.
  { name: "settings-hosts", strict: true, open: async (p) => {
    await withSideHost(p);
    if (!(await openSection("Hosts")(p)) || !(await shown(p, '#settings .host-facts [data-fact="Logins"]'))) return false;
    return p.evaluate(() => [...document.querySelectorAll('#settings .host-facts [data-fact="Logins"]')].every((n) => n.getBoundingClientRect().width >= n.parentElement!.clientWidth - 1));
  } },
  // Doctor, with Show screen figures.
  // The fixture has no check results: set some on board.json, so a failing, a warning and an all-pass host card show.
  { name: "settings-doctor", strict: true, open: async (p) => {
    await p.route("**/board.json*", async (r: any) => {
      const res = await r.fetch().catch(() => null), j = res && await res.json().catch(() => null);
      if (!j) return;
      const ck = (check: string, status: string, fix = "") => ({ check, status, detail: check + " " + status, fix });
      const host = (name: string, checks: object[]) => ({ host: name, age_s: 60, request: 1, failed: null, checks });
      j.doctor = { open: null, stuck: null, hosts: [
        host("main", [ck("git", "pass"), ck("github login", "fail", "run `gh auth login` (and `gh auth setup-git` for https remotes)")]),
        host("side-host-with-a-long-name", [ck("git identity", "warn", 'git config --global user.name "<name>" and git config --global user.email "<email>"'), ck("disk", "warn", "free space: remove old worktrees")]),
        host("spare", [ck("git", "pass")]),
      ] };
      await r.fulfill({ response: res, json: j }).catch(() => {});
    });
    await reload(p);
    return (await openSection("Doctor")(p)) && (await click(p, "#settings .doc-pane .seg button", /^all /));
  } },
  // MCP, with a read-only client that was used and a full one that never was.
  { name: "settings-mcp", strict: true, open: async (p) => {
    await p.route("**/api/mcp-clients*", (r: any) => r.fulfill({ json: { add_command: "ds mcp client add <name> [--read-only]", clients: [
      { name: "viewer", read_only: true, last_used_at: Math.floor(Date.now() / 1000) - 5 * 86400 },
      { name: "assistant-with-a-long-client-name", read_only: false, last_used_at: null },
    ] } }).catch(() => {}));
    return (await openSection("MCP")(p)) && (await shown(p, "#settings .mcp-client"));
  } },
  // Import.
  { name: "settings-import", strict: true, open: openSection("Import") },
  // A pasted export previewed: the plan as rows; on phone the source controls are 16px and 44px, and so is each row.
  { name: "settings-import-plan", strict: true, open: async (p) => {
    // Every POST is aborted by this script, so the preview answers from made-up rows.
    await p.route("**/api/settings-import/preview", (r: any) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ rows: [
      { file: "limits.conf", key: "limit_pct", action: "change", current: "80", value: "71", can_pick: true, pick: true },
      { file: "limits.conf", key: "expected_checks", action: "add", current: null, value: "a-made-up-check-with-a-long-name,another-made-up-check-with-a-long-name", can_pick: true, pick: false, warn: "project-specific" },
      { file: "limits.conf", key: "unknown_example_key", action: "skip", current: null, raw: "1", can_pick: false, pick: false, why: "unknown key" },
    ] }) }));
    if (!(await openSection("Import")(p))) return false;
    await p.locator("#imp-text").fill("#== limits.conf\nlimit_pct=71\n");
    if (!(await click(p, "#imp-preview"))) return false;
    await shown(p, ".imp-row");
    const small: string[] = await p.evaluate(() => innerWidth > 600 ? [] : [...document.querySelectorAll("#imp-from, #imp-file, #imp-text, .imp-row label")]
      .filter((e) => e.getBoundingClientRect().height < 44 || (e.tagName !== "LABEL" && parseFloat(getComputedStyle(e).fontSize) < 16)).map((e) => e.id || "row"));
    if (small.length) console.log("  settings-import-plan: under 44 px or 16 px: " + small.join(", "));
    return !small.length && (await p.locator(".imp-row").count()) === 3;
  } },
  // Danger zone.
  { name: "settings-danger", strict: true, open: openSection("Danger zone") },
  // ☰ on an open section: the drawer over the page; and the dim closes it again.
  // One group's page, and a search with an edited value (settings-screen-layout-redesign U2): the Save bar is up.
  { name: "settings-group", strict: true, open: openSection("PRs & merging") },
  // The longest titles and the longest category: its sub-headings stay on screen and the page scrolls to the last one.
  { name: "settings-group-agents", strict: true, open: async (p) => (await openSection("Agents & nudges")(p)) && p.evaluate(() => {
    const subs = [...document.querySelectorAll("#settings .srows-sub")] as HTMLElement[];
    const fits = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth + 1; };
    if (subs.length < 3 || !subs.every(fits)) return false;
    const last = subs[subs.length - 1];
    last.scrollIntoView();
    const r = last.getBoundingClientRect(), ok = r.top >= 0 && r.bottom <= innerHeight;
    subs[0].scrollIntoView({ block: "end" });
    return ok;
  }) },
  // The Notifications page: the switch and herdr_sound as rows.
  { name: "settings-notifications", strict: true, open: async (p) => (await openSection("Notifications")(p)) && (await shown(p, '#settings .srow[data-key="herdr_sound"]')) && (await p.locator("#set-notify").count()) === 1 },
  // The Host tab of Agents & nudges: the line that names main, and main's working hours as a full-width row.
  { name: "settings-host-agents", strict: true, open: async (p) => (await openSection("Agents & nudges")(p)) && (await click(p, "#settings .pane-tab", /^Host/)) },
  // The same tab with the side host picked: the warning line's picker, and that host's keys.
  { name: "settings-host-agents-side", strict: true, open: async (p) => {
    await withSideHost(p);
    if (!(await openSection("Agents & nudges")(p)) || !(await click(p, "#settings .pane-tab", /^Host/))) return false;
    await p.selectOption("#settings .scope-host", "build-box-with-a-long-name");
    return !!(await p.waitForSelector('#settings .host-group[data-host="build-box-with-a-long-name"] .srow'));
  } },
  // An overridden row: its status line (override, who changed it, undo and reset) under the field, at every width.
  { name: "settings-row-override", strict: true, open: async (p) => {
    await p.route("**/api/limits?*", async (r: any) => {
      const res = await r.fetch(), j = await res.json(), l = j.limits.find((x: any) => x.group === "Review" && !x.host && x.source === "default");
      if (l) Object.assign(l, { source: "override", changed: { id: 1, by: "board", at: 1765800000, from: l.value, undo: true } });
      await r.fulfill({ response: res, json: j });
    });
    return (await openSection("Review")(p)) && (await shown(p, "#settings .srow.over .srow-undo"));
  } },
  // The afk_working_hours row on the Host tab of Agents & nudges: the form has the row's width (all seven day buttons, From/To and Save hours
  // inside it, on screen) and each time input shows its whole text (no clipped AM/PM), at desktop and phone width.
  { name: "settings-hours-row", strict: true, open: async (p) => {
    if (!(await openSection("Agents & nudges")(p)) || !(await click(p, "#settings .pane-tab", /^Host/))) return false;
    await shown(p, "#settings .afk-hours");
    return p.evaluate(() => {
      const f = document.querySelector("#settings .afk-hours") as HTMLElement | null;
      if (!f) return false;
      f.scrollIntoView();
      const r = f.getBoundingClientRect(), days = [...f.querySelectorAll(".set-chips .chip")] as HTMLElement[];
      const inside = (e: Element) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.left >= r.left - 1 && b.right <= r.right + 1 && b.right <= innerWidth + 1; };
      const times = [...f.querySelectorAll("input[type=time]")] as HTMLInputElement[];
      return days.length === 7 && days.every(inside) && (innerWidth >= 900 || days.every((d) => d.getBoundingClientRect().height >= 44)) && !!f.querySelector(".afk-hours-save") && inside(f.querySelector(".afk-hours-save")!)
        && times.length === 2 && times.every((t) => inside(t) && t.scrollWidth <= t.clientWidth + 1 && t.getBoundingClientRect().width >= 120)
        && (innerWidth < 900 || r.width >= 500);
    });
  } },
  { name: "settings-group-machine", strict: true, open: openSection("Board & machine") },
  // The weekday chips of briefing_days: seven, inside their row, wrapping rather than one per line.
  { name: "settings-group-brief", strict: true, open: async (p) => (await openSection("Morning brief")(p)) && chipsFit(p, '#settings .srow[data-key="briefing_days"]') },
  { name: "settings-search", strict: true, open: async (p) => {
    if (!(await openSection("General")(p))) return false;
    await p.locator('#settings input[aria-label="Search settings"]').fill("auto_merge");
    const field = p.locator("#settings .set-results").locator("select, input").first();
    if ((await field.evaluate((e: Element) => e.tagName)) === "SELECT") await field.selectOption({ index: (await field.evaluate((e: HTMLSelectElement) => (e.selectedIndex ? 0 : 1))) });
    else await field.fill("squash");
    await p.waitForTimeout(300);
    return (await p.locator("#settings .set-bar").count()) > 0;
  } },
  // A search by a setting's readable title, across sub-headings.
  { name: "settings-search-title", strict: true, open: async (p) => {
    if (!(await openSection("General")(p))) return false;
    await p.locator('#settings input[aria-label="Search settings"]').fill("max builders");
    return shown(p, '#settings .set-results .srows-sub + .srows .srow[data-key="max_builders"]');
  } },
  // The Self-review block: as the fixture has it, then switched on with the weekly keys, the day chips and the next card.
  { name: "settings-self-review", strict: true, open: async (p) => (await openSection("Self-review")(p)) && (await shown(p, '#settings .srow.block[data-key="self_review"] .self-review')) },
  { name: "settings-self-review-on", strict: true, open: async (p) => {
    await p.route("**/api/limits?*", async (r: any) => { const res = await r.fetch(), j = await res.json(); j.self_review = { ...j.self_review, on: true }; await r.fulfill({ response: res, json: j }); });
    return (await openSection("Self-review")(p)) && chipsFit(p, "#settings .self-review") && (await p.locator("#settings .self-review .sr-next").count()) > 0;
  } },
  { name: "settings-drawer", strict: true, open: async (p) => (await openSection("Roles")(p)) && ((await p.evaluate(() => innerWidth)) >= 900 || (await click(p, "#settings .set-burger"))) },
  { name: "settings-drawer-shut", strict: true, open: async (p) => { if (!(await openSettings(p))) return false; if ((await p.evaluate(() => innerWidth)) < 900) { await p.mouse.click((await p.evaluate(() => innerWidth)) - 10, 400); await p.waitForTimeout(500); } return true; } },
  { name: "flow-card", strict: true, open: (p) => click(p, ".fcard") },
  { name: "unit-details", strict: true, open: async (p) => (await click(p, ".row.squad")) && (await click(p, ".units .u.openable")) && (await p.locator(".mbox.ud").count()) > 0 },
  // The fixture's units have no pictures: the list is set here, a wide one and a tall one, which must stay inside the sheet.
  { name: "unit-pictures", strict: true, open: async (p) => {
    const svg = (w: number, h: number) => "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#678"/></svg>`);
    await p.route("**/api/unit-pictures*", (r: any) => r.fulfill({ json: { pictures: [{ name: "1-wide.png", url: svg(1600, 600) }, { name: "2-tall.png", url: svg(400, 1200) }] } }));
    return (await click(p, ".row.squad")) && (await click(p, ".units .u.openable")) && (await shown(p, ".ud-pics img"));
  } },
  { name: "plan-viewer", strict: true, open: async (p) => (await click(p, ".row.squad")) && (await click(p, '.docbox .plan, .docbox button, [data-ev="open-doc"]')) },
  { name: "kb-question", strict: true, kind: "keyboard", field: ".modal .qbody textarea", open: (p) => click(p, ".qrow, .qnote") },
  { name: "kb-start-squad", strict: true, kind: "keyboard", field: ".startsq .start-text", open: async (p) => {
    // A script click: Playwright's would scroll the page to the button, and the sheet's close check wants the page where it was.
    await p.evaluate(() => ([...document.querySelectorAll("button")].find((x) => x.textContent!.trim() === "Start squad") as HTMLElement).click());
    await p.waitForTimeout(500);
    await p.locator(".start-text").fill(LONG_BRIEF);
    return true;
  } },
  { name: "kb-chat", strict: true, kind: "keyboard", field: ".chat-modal .chat-in", open: async (p) => (await click(p, ".qrow, .qnote")) && (await click(p, ".modal .chat-btn")) },
  { name: "kb-chat-question", strict: true, kind: "keyboard", field: ".chat-modal .chat-dock .chat-qtext", open: longQuestion(false) },
  { name: "kb-chat-idle", strict: true, kind: "keyboard", field: ".chat-modal .chat-in", chat: "idle", open: openChatOf("tester") },
  { name: "kb-chat-paste", strict: true, kind: "keyboard", field: ".chat-modal .chat-in", paste: true, open: async (p) => (await click(p, ".qrow, .qnote")) && (await click(p, ".modal .chat-btn")) },
  { name: "kb-chat-paste-question", strict: true, kind: "keyboard", field: ".chat-modal .chat-in", paste: true, open: longQuestion(true) },
  { name: "kb-login-code", strict: true, kind: "keyboard", field: ".login-dlg .acct-paste input", open: loginPopup("waiting_login") },
  { name: "event-data", strict: true, open: async (p) => { await p.evaluate(() => { const d = document.querySelector("#events") as any; if (d) d.open = true; }); await p.waitForTimeout(500); return click(p, '#events .ev[role="button"], #events .evmore'); } },
  // Every dialog on the shared Dialog part that the fixture opens (flow-card, unit-details and event-data above too).
  { name: "rename", strict: true, open: squadMenu(/^Rename…$/) },
  { name: "ask-dialog", strict: true, open: squadMenu(/^Ask (Lead|Thinker)…$/) },
  { name: "pin", strict: true, open: crewItem(/^pin$/) },
  { name: "dependency-wait", strict: true, open: crewItem(/^Wait for dependencies$/) },
  { name: "cancel-unit", strict: true, open: async (p) => (await click(p, ".row.squad")) && (await click(p, ".units button", /^⋯$/)) && (await click(p, ".units .unit-cancel")) },
  { name: "dismiss-fix", strict: true, open: async (p) => (await click(p, ".row.squad")) && (await click(p, ".detail button", /^Dismiss$/)) },
  { name: "questions", strict: true, open: async (p) => { await p.evaluate(() => { location.hash = "#questions"; }); await p.waitForTimeout(800); return (await p.locator("#questions").count()) > 0; } },
  // A phone header hides the Feedback button, so it is pressed from the page.
  { name: "feedback", strict: true, open: async (p) => { await p.evaluate(() => (document.querySelector(".fb-btn") as HTMLElement | null)?.click()); await p.waitForTimeout(800); return (await p.locator("#feedback").count()) > 0; } },
  { name: "add-account", strict: true, open: async (p) => (await openSection("Accounts")(p)) && (await click(p, "#settings .acct-add")) },
  { name: "login-link", strict: true, open: loginPopup("waiting_login") },
  { name: "login-done", strict: true, open: loginPopup("done") },
  { name: "login-ended-card", strict: true, open: loginCardWindow },
  { name: "login-keys", strict: true, open: loginKeys },
  { name: "login-copy", strict: true, open: loginCopy },
  // The "While you were away" list: the fixture has no spell, so board.json gets one here.
  { name: "away", strict: true, open: async (p) => {
    await p.route("**/board.json*", async (route) => {
      // A poll still in flight when the page closes must not end the run.
      const res = await route.fetch().catch(() => null), data = res && await res.json().catch(() => null);
      if (!data) return;
      const decision = { row: 1, squad: "demo", verdict: null, verdict_text: null, settled: false, unit: "u1", asked: null };
      data.away = [{ project: data.project, on: false, since: 0, long: true, unseen: 2, last_row: 2, held: 1, decisions: [
        { ...decision, id: "q-a", title: "Which layout should the settings page use on a narrow screen?", picked: "One column, with the long labels wrapped", risk: "medium", why: "Easy to change later, but every later page copies it", held: ["u1-settings-page"] },
        { ...decision, id: "q-b", title: "Fix the typo in the empty state?", picked: "Yes", risk: "low", why: "One word", held: [], asked: "tidy up the empty states so a new project does not look broken" },
      ], merged: [{ squad: "demo", unit: "u2-empty-state", pr: "12" }], wrong: [{ squad: "demo", what: "u3-export failed: a_very_long_unbroken_test_name_that_has_to_wrap_on_a_phone", recovered: true }] }];
      await route.fulfill({ response: res!, json: data }).catch(() => {});
    });
    await reload(p);
    await shown(p, ".aw-row");
    return (await click(p, ".aw-row")) && (await click(p, "#away .aw-edit"));
  } },
  { name: "afk", strict: true, open: async (p) => click(p, ".afk-btn") },
  // The working-hours part of the popup, with every line it can say at once (hours set by env, a long variable name,
  // a bad value, AFK already on), so a phone-wide overflow shows in `strict`.
  { name: "afk-hours", strict: true, open: async (p) => {
    await p.route("**/board.json*", async (route) => {
      const res = await route.fetch().catch(() => null), data = res && await res.json().catch(() => null);
      if (!data) return;
      const at = Math.floor(Date.now() / 1000);
      data.afk = { on: true, since: at - 60, until: at + 3600, note: "", others: 0, schedule: false, hours: { value: "mon,tue,wed,thu,fri,sat,sun@09:00-18:00", env: "DS_LIMIT_AFK_WORKING_HOURS", bad: null, next: at + 7200 } };
      await route.fulfill({ response: res!, json: data }).catch(() => {});
    });
    await reload(p);
    await shown(p, ".afk-btn");
    return (await click(p, ".afk-btn")) && (await p.locator("#afk .afk-hours .scope-warn").count()) === 1 && chipsFit(p, "#afk .afk-hours");
  } },
  { name: "afk-date", strict: true, open: async (p) => (await click(p, ".afk-btn")) && (await click(p, "#afk .afk-spans label", /date/)) },
  { name: "remove-project", strict: true, open: async (p) => (await openSection("Danger zone")(p)) && (await click(p, "#settings button", /^Remove .+…$/)) },
  // The views each part of the board's UI review adds, one group per part, empty until that part lands: a part adds its
  // views under its own heading, so parts built side by side do not edit the same lines.
  // == popups: one form style ==
  { name: "rename-squad", strict: true, open: squadMenu(/^Rename…$/) },
  // The fixture has no approved plan, so board.json gets one.
  { name: "revoke-plan", strict: true, open: async (p) => {
    await p.route("**/board.json*", async (route) => {
      const res = await route.fetch().catch(() => null), data = res && await res.json().catch(() => null);
      if (!data) return;
      for (const q of data.squads ?? []) q.plans = [{ name: "a-plan.md", markdown: "# A plan", approved: true }];
      await route.fulfill({ response: res!, json: data }).catch(() => {});
    });
    await reload(p);
    return (await click(p, ".row.squad")) && (await click(p, ".plan-menu-btn")) && (await click(p, ".plan-revoke"));
  } },

  // == alerts ==
  { name: "alert-card", strict: true, kind: "page", open: async (p) => (await diskAlert(p)) && (await click(p, ".qnote details.al-more > summary")) && (await p.locator('.qnote .al-item-cut button[aria-label="Copy the full path"]').first().isVisible()) },
  { name: "alert", strict: true, open: async (p) => (await diskAlert(p)) && (await click(p, ".qnote .al-lead")) && (await p.locator(".modal details.al-more:not([open])").count()) === 1
    && (await click(p, ".modal details.al-more > summary")) && (await p.locator(".modal .qbody").innerText()).includes(DISK_PATH) },
  { name: "spend-card", strict: true, kind: "page", open: spendCard },

  // == tiles ==
  { name: "tiles-ok", strict: true, kind: "page", open: tileView({}, { Builders: ["3/6", ""], PRs: ["5", ""], Accounts: ["6/6", ""], Machine: ["0.8×", ""] }) },
  { name: "tiles-swap", strict: true, kind: "page", open: tileView({ machine: { swap: "warn" } }, { Machine: ["swap 71%", "warn", "load 0.8× · mem 40%"] }) },
  { name: "tiles-disk-swap", strict: true, kind: "page", open: tileView({ machine: { swap: "warn", disk: "crit" } }, { Machine: ["disk 8% free", "crit", "swap 71%", "load 0.8× · mem 40%"] }) },
  { name: "tiles-failing-pr", strict: true, kind: "page", open: tileView({ header: { ci_failing: 1 } }, { PRs: ["1 failing", "crit", "5 open"] }) },
  { name: "tiles-stuck", strict: true, kind: "page", open: tileView({ stuck: 2 }, { Builders: ["2 stuck", "warn", "3/6 working"] }) },
  // Clicking a tile with a problem still opens its closed section.
  { name: "tiles-login", strict: true, kind: "page", open: async (p, base) => {
    const login = [{ agent: "claude", account: "work", label: "work@example.com" }];
    if (!(await tileView({ accounts: { free: 5, login, level: "warn" }, machine: { swap: "warn" } }, { Accounts: ["1 login ended", "warn", "work@example.com", "5/6 free"] })(p, base))) return false;
    if (base) return true;
    for (const [tile, id] of [["Accounts", "#accounts"], ["Machine", "#machine"], ["PRs", "#flow"]]) {
      await p.locator(".tiles button.tile", { hasText: tile }).first().click();
      await p.waitForTimeout(400);
      if (!(await p.locator(id).isVisible())) { console.log(`  tiles-login: the ${tile} tile did not show ${id}`); return false; }
    }
    await p.evaluate(() => scrollTo(0, 0));
    return true;
  } },

  // == squads table and opened squad ==

  // == flow ==
  // Cards in three stages only: the other three are strips, one opens on a tap, and nothing sticks out either way.
  { name: "flow-strips", strict: true, kind: "page", open: async (p) => {
    await p.route("**/board.json*", async (route) => {
      const res = await route.fetch().catch(() => null), data = res && await res.json().catch(() => null);
      if (!data) return;
      const kept = ["queued", "building", "merging"], card = data.flow.cards[0];
      data.flow.cards = kept.map((stage) => ({ ...card, stage, group: null, paused: false, needs_you: false, key: card.key + "-" + stage, slug: "a-long-unit-name-that-takes-two-lines-" + stage }));
      data.flow.merged = []; data.flow.brake = null;
      await route.fulfill({ response: res!, json: data }).catch(() => {});
    });
    await reload(p);
    await p.locator("#flow").scrollIntoViewIfNeeded();
    const strips = p.locator("#flow .flow-col.fthin");
    await appears(p, strips.nth(2), "a third flow strip", "visible");
    if ((await strips.count()) !== 3) return false;
    // Each strip holds its whole button: stacked on a phone, a fixed column height would let it spill onto the next one.
    if (!await strips.evaluateAll((cs) => cs.every((c) => c.getBoundingClientRect().height >= c.querySelector("button")!.getBoundingClientRect().height))) return false;
    await click(p, "#flow-col-pr_open h4 button");
    return (await strips.count()) === 2;
  } },

  // == machine ==
  { name: "machine", strict: true, kind: "page", open: machineView("main") },
  { name: "machine-side", strict: true, kind: "page", open: machineView("side") },
  { name: "machine-stale", strict: true, kind: "page", open: machineView("stale") },

  // == chat rows ==

  // == chat tabs, squad list and side panel ==
  // Full screen with a 60-character plan name: the name takes its own line in the 280px panel, at most two lines, with its
  // age, badge and menu below it, and nothing sticks out. The title is plain text: the squad column is the switcher.
  { name: "chat-panel", strict: true, open: async (p, base) => {
    await p.route("**/board.json*", async (route) => {
      const res = await route.fetch().catch(() => null), data = res && await res.json().catch(() => null);
      if (!data) return;
      for (const q of data.squads ?? []) q.plans = [{ name: "a-made-up-plan-with-a-name-that-runs-to-sixty-characters.md", markdown: "# A plan", approved: true, mtime: 1 }];
      await route.fulfill({ response: res!, json: data }).catch(() => {});
    });
    await p.evaluate(() => localStorage.setItem("chat:full", "true"));
    await reload(p);
    if (!(await openChat(p))) return false;
    await p.waitForTimeout(800);
    if (base) return true;
    const r = await p.evaluate(() => {
      const panel = document.querySelector(".chat-panel"), row = panel?.querySelector(".docs .plan:has(.plan-menu-btn)");
      if (!panel || !row || !row.querySelector(".pn")) return { why: "no panel, no approved plan row or no name line in it" };
      const box = (sel: string) => row.querySelector(sel)!.getBoundingClientRect(), name = box(".pn"), out = panel.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(row.querySelector(".pn")!).lineHeight) || 18;
      const why = [
        document.querySelector(".chat-modal .chat-sqbtn") && "the full-screen title is still a picker",
        name.height > 2.5 * line && "the name takes more than two lines",
        name.width < 160 && "the name is squeezed",
        (box(".plan-menu-btn").top < name.bottom - 1 || box(".plan-approved").top < name.bottom - 1) && "the badge or menu is not below the name",
        [name, box(".plan-menu-btn"), box(".plan-approved")].some((b) => b.left < out.left || b.right > out.right + 1) && "something sticks out of the panel",
      ].filter(Boolean);
      return { why: why.join("; ") };
    });
    if (r.why) console.log("  chat-panel: " + r.why);
    return !r.why;
  } },

  // The full-screen Studio chat's ⋯, with a restart waiting: the menu is too wide to open leftwards, and opens rightwards from
  // a button less than the menu's 170px min-width from the right edge: the menu stays
  // 8px inside the screen. Phones only (375 and 414 from SIZES, 390 from RUNS).
  { name: "studio-chat-menu", strict: true, open: async (p, base) => {
    await p.route("**/board.json*", async (route) => {
      const res = await route.fetch().catch(() => null), data = res && await res.json().catch(() => null);
      if (!data) return;
      data.studio = [{ label: data.project || "fixture", wt: "wt-studio", handle: "term_s", adopted: true, state: "running", others: [], unread: 0, reply_due: 0, working: false, reply_at: null, restart: { mode: "idle", waiting: true } }];
      await route.fulfill({ response: res!, json: data }).catch(() => {});
    });
    await p.route("**/api/chat?*", (r: any) => r.fulfill({ json: { agent: "claude", source: "transcript", working: false, updated_at: 1, turns: [{ role: "assistant", text: "hi", at: 1 }], sends: [], crew: [] } }));
    await p.evaluate(() => localStorage.setItem("chat:full", "true"));
    await reload(p);
    if (!(await click(p, "button.studio-bot")) || !(await click(p, "button.studio-chat"))) { console.log("  studio-chat-menu: no Studio robot or Open chat"); return false; }
    await p.waitForTimeout(800);
    if (!(await click(p, ".chat .studio-menu"))) { console.log("  studio-chat-menu: no menu button in the chat"); return false; }
    await p.waitForTimeout(400);
    if (base) return true;
    const r = await p.evaluate(() => {
      const m = [...document.querySelectorAll(".amenu")].find((e) => e.getBoundingClientRect().width > 0);
      if (!m) return "the menu did not open";
      const b = m.getBoundingClientRect(), vw = document.documentElement.clientWidth;
      return b.left < 7.5 || b.right > vw - 7.5 ? `the menu spans ${Math.round(b.left)}-${Math.round(b.right)} on a ${vw}px screen` : "";
    });
    if (r) console.log("  studio-chat-menu: " + r);
    return !r;
  } },

  // The Studio chat's title on a phone: Ask, ⋯ and ✕ all on screen, and Ask folds away while the keyboard is up. Phones only.
  { name: "studio-chat-ask", strict: true, open: async (p, base) => {
    if (base) return true;   // the base board has no Ask on the Studio
    await p.route("**/board.json*", async (route) => {
      const res = await route.fetch().catch(() => null), data = res && await res.json().catch(() => null);
      if (!data) return;
      data.studio = [{ label: data.project || "fixture", wt: "wt-studio", handle: "term_s", adopted: true, state: "running", others: [], unread: 0, reply_due: 0, working: false, reply_at: null }];
      await route.fulfill({ response: res!, json: data }).catch(() => {});
    });
    await p.route("**/api/chat?*", (r: any) => r.fulfill({ json: { agent: "claude", source: "transcript", working: false, updated_at: 1, turns: [{ role: "assistant", text: "hi", at: 1 }], sends: [], crew: [] } }));
    await reload(p);
    if (!(await click(p, "button.studio-bot")) || !(await click(p, "button.studio-chat"))) { console.log("  studio-chat-ask: no Studio robot or Open chat"); return false; }
    await p.waitForTimeout(800);
    const bad = () => p.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      return [".chat-askbtn", ".studio-menu", ".mhd .mclose"].filter((s) => { const e = document.querySelector(".chat " + s), b = e?.getBoundingClientRect(); return !b || !b.width || b.left < 0 || b.right > vw + 0.5; });
    });
    const up = await bad();
    if (up.length) { console.log("  studio-chat-ask: not on screen: " + up.join(", ")); return false; }
    const vp = p.viewportSize()!;
    await p.locator(".chat-in").focus(); await p.setViewportSize({ width: vp.width, height: vp.height - 300 }); await p.waitForTimeout(700);
    const down = await bad();
    await p.setViewportSize(vp); await p.waitForTimeout(400);
    if (down.join() !== ".chat-askbtn") { console.log("  studio-chat-ask: with the keyboard up, hidden or off screen: " + (down.join(", ") || "nothing")); return false; }
    return true;
  } },

  // studio-robot-corner: the Studio's robot in the corner, resting, with its ask bubble open and with a new answer open:
  // each stays inside the screen, the robot is a touch-size target and an answer's link to Questions is in view.
  ...(["resting", "bubble", "answer"] as const).map((kind) => ({ name: `studio-robot-${kind}`, strict: false, open: async (p: any, base: boolean) => {
    if (base) return true;   // the base board has no robot
    await p.route("**/board.json*", async (route) => {
      const res = await route.fetch().catch(() => null), data = res && await res.json().catch(() => null);
      if (!data) return;
      data.studio = [{ label: data.project || "fixture", wt: "wt-studio", handle: "term_s", adopted: true, state: "running", others: [], unread: 0, reply_due: 0, working: false, reply_at: null, restart: null }];
      await route.fulfill({ response: res!, json: data }).catch(() => {});
    });
    const body = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of a long answer from the Studio.`).join("\n\n");
    const asked = (project: string) => kind !== "answer" ? [] : [{ id: 1, project, squad: "_studio", to: "studio", text: "How far are the squads?", state: "new", answers: [{ id: 2, project, body, answered_at: 1, seen: false }], follow_ups: [] }];
    await p.route("**/api/asked?*squad=_studio*", (r: any) => r.fulfill({ json: { asked: asked(new URL(r.request().url()).searchParams.get("project") || "fixture"), older: null } }));
    await reload(p);
    if (kind === "bubble" && !(await click(p, "button.studio-bot"))) { console.log("  studio-robot: no robot"); return false; }
    if (kind === "answer" && !(await click(p, "button.studio-say-open"))) { console.log("  studio-robot: no answer notice"); return false; }
    await p.waitForTimeout(400);
    await p.screenshot({ path: join(OUT, `studio-robot-${kind}-${p.viewportSize().width}.png`) });
    const why = await p.evaluate((kind: string) => {
      const vw = document.documentElement.clientWidth, vh = innerHeight, out: string[] = [];
      const inside = (sel: string) => { const e = document.querySelector(sel); if (!e) { out.push(sel + " is missing"); return; } const b = e.getBoundingClientRect(); if (b.width <= 0 || b.left < -0.5 || b.right > vw + 0.5 || b.top < -0.5 || b.bottom > vh + 0.5) out.push(`${sel} spans ${Math.round(b.left)},${Math.round(b.top)}-${Math.round(b.right)},${Math.round(b.bottom)} on ${vw}x${vh}`); };
      inside(".studio-bot");
      const bot = document.querySelector(".studio-bot"); if (bot && bot.getBoundingClientRect().width < 44) out.push("the robot is smaller than 44px");
      if (document.querySelector(".hdr .studio-btn")) out.push("the header still has a Studio button");
      if (kind === "bubble") { inside(".studio-bub"); inside(".studio-ok"); inside(".studio-ask"); inside(".studio-bub .studio-chat"); inside(".studio-x"); if (vw < 500 && parseFloat(getComputedStyle(document.querySelector(".studio-in")!).fontSize) < 16) out.push("the text box is under 16px"); }
      if (kind === "answer") { inside(".studio-bub"); inside(".studio-link"); inside(".studio-x"); const b = document.querySelector(".studio-bub")?.getBoundingClientRect(); if (b && b.height > vh * 0.6 + 2) out.push(`the answer bubble is ${Math.round(b.height)}px of ${vh}`); }
      return out.join("; ");
    }, kind);
    if (why) console.log(`  studio-robot-${kind}: ` + why);
    return !why;
  } })),

  // The robot's ask bubble on a page the keyboard made short (Android, resizes-content): the check button, the text box and Ask
  // are in view without scrolling the bubble, nothing covers them, and the buttons stay at least 36px high. With a question
  // asked before, so the "Your questions" link takes its room too. Runs only at SHORT's sizes. It throws on a miss rather than
  // being strict: the bubble's buttons are 36px by design, under the strict popup and page rules.
  { name: "studio-bubble-short", strict: false, open: async (p, base) => {
    await openStudioBubble(p);
    await p.locator("[data-studio-history]").waitFor({ timeout: 5000 }).catch(() => {});
    const size = p.viewportSize()!;
    await p.screenshot({ path: join(OUT, `studio-bubble-short-${size.width}x${size.height}.png`) });
    const why = await p.evaluate(() => {
      const out: string[] = [], bub = document.querySelector(".studio-bub");
      if (!bub) return "no bubble";
      if (!bub.querySelector("[data-studio-history]")) out.push("no Your questions link");
      const B = bub.getBoundingClientRect();
      if (bub.scrollTop) out.push("the bubble is scrolled");
      for (const sel of [".studio-ok", ".studio-in", ".studio-ask"]) {
        const e = bub.querySelector(sel); if (!e) { out.push(sel + " is missing"); continue; }
        const b = e.getBoundingClientRect();
        if (b.top < Math.max(0, B.top) - 0.5 || b.bottom > Math.min(innerHeight, B.bottom) + 0.5) out.push(`${sel} spans ${Math.round(b.top)}-${Math.round(b.bottom)}, the bubble ${Math.round(B.top)}-${Math.round(B.bottom)} on ${innerHeight}`);
        else if (!e.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2))) out.push(sel + " is covered");
        if (sel !== ".studio-in" && b.height < 36) out.push(`${sel} is ${Math.round(b.height)}px high`);
      }
      return out.join("; ");
    });
    if (why) throw new Error(why);
    return true;
  } },
  // The same bubble with text in the box: Discuss and Ask side by side on one line, both whole, on top and 36px high.
  { name: "studio-bubble-typed", strict: false, open: async (p) => {
    await openStudioBubble(p);
    await p.locator(".studio-bub .studio-in").fill("Can we talk about the plan for this week?");
    await p.locator(".studio-bub button.studio-chat", { hasText: "Discuss" }).waitFor({ timeout: 5000 });
    const size = p.viewportSize()!;
    await p.screenshot({ path: join(OUT, `studio-bubble-typed-${size.width}x${size.height}.png`) });
    const why = await p.evaluate(() => {
      const out: string[] = [], bub = document.querySelector(".studio-bub")!, B = bub.getBoundingClientRect(), boxes: DOMRect[] = [];
      for (const sel of [".studio-chat", ".studio-ask"]) {
        const e = bub.querySelector(sel); if (!e) { out.push(sel + " is missing"); continue; }
        const b = e.getBoundingClientRect(); boxes.push(b);
        if (b.left < B.left - 0.5 || b.right > B.right + 0.5 || b.top < B.top - 0.5 || b.bottom > Math.min(innerHeight, B.bottom) + 0.5) out.push(sel + " leaves the bubble");
        else if (!e.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2))) out.push(sel + " is covered");
        if (b.height < 36) out.push(`${sel} is ${Math.round(b.height)}px high`);
      }
      if (boxes.length === 2 && Math.abs(boxes[0].top - boxes[1].top) > 1) out.push("Discuss and Ask are not on one line");
      return out.join("; ");
    });
    if (why) throw new Error(why);
    return true;
  } },
  // == last check ==
];

// The keyboard stub: a visualViewport whose height __kb(h) sets (null = the window's) and announces with a resize, as iOS does.
const KB_STUB = `(() => {
  const t = new EventTarget(); let h = null;
  const g = { height: () => (h == null ? innerHeight : h), width: () => innerWidth, offsetTop: () => 0, offsetLeft: () => 0, pageTop: () => scrollY, pageLeft: () => scrollX, scale: () => 1 };
  for (const k in g) Object.defineProperty(t, k, { get: g[k] });
  Object.defineProperty(window, "visualViewport", { configurable: true, get: () => t });
  window.__kb = (v) => { h = v; t.dispatchEvent(new Event("resize")); };
})()`;
// What a keyboard view measures: the sheet, its primary button, the focused field, the folded secondary buttons, kb-open.
const KB_MEASURE = `((field) => {
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(), g = e.closest(".chat-card") && b.width < 44 ? (44 - b.width) / 2 : 0; return { x: Math.round(b.left - g), y: Math.round(b.top - g), w: Math.round(b.width + 2 * g), h: Math.round(b.height + 2 * g) }; }; // a chat-card circle reports its 44px hit area
  const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).display !== "none"; };
  const f = document.querySelector(field), box = f && f.closest(".mbox"); // the field's own sheet: the chat's is not last in the DOM
  return { cardSend: f && f.classList.contains("chat-qtext") ? r(f.nextElementSibling) : undefined, vh: innerHeight, popup: r(box), primary: r(box && [...box.querySelectorAll(".qfoot .btn.pri, .acct-paste button")].filter(vis).pop()), field: r(f), focused: document.activeElement === f,
    kb: document.documentElement.classList.contains("kb-open"), secondary: box ? [...box.querySelectorAll(".qfoot>.qsec, .qfoot>.chat-btn")].filter(vis).length : 0,
    vvh: document.documentElement.style.getPropertyValue("--vvh") };
})`;
const SIZES = [{ w: 375, h: 812, phone: true }, { w: 414, h: 896, phone: true }, { w: 1280, h: 800, phone: false }];
const report: any = {}; const breaks: string[] = [];
type View = (typeof VIEWS)[number];
// `before` sets up routes between the standard ones and the load.
const shoot = async (size: any, v: View, base: boolean, before?: (p: any) => Promise<void>) => {
  const ctx = await openContext(browser, { viewport: { width: size.w, height: size.h }, deviceScaleFactor: 2, isMobile: size.phone, hasTouch: size.phone });
  if (v.kind === "keyboard") await ctx.addInitScript(KB_STUB);
  const p = await ctx.newPage();
  await p.route("**/api/**", (r: any) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  // the fixture has no loop events: give the event log one (a long payload line, to prove the data popup wraps) so its data popup can open
  await p.route("**/api/events?*", (r: any) => r.request().url().includes("/lists") ? r.continue() : r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ events: [{ id: 1, at: Math.floor(Date.now() / 1000) - 60, project: "x", squad: "sq", member: null, kind: "spawn", sev: "ok", payload: { note: "a long unbroken value " + "x".repeat(200), list: ["a", "b"] } }], older: null, newer: null, names: {}, messages: {}, squads: [], kinds: ["spawn"] }) }));
  if (base) await p.route(url!, (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: baseHtml.stdout }));
  if (before) await before(p);
  // Why the view did not open: the load's or the opener's own error (a strict view or not, that breaks), else what it waited for.
  const shut = async (error?: any) => {
    const waited = await failed(p, join(OUT, `${size.w}-${v.name}${base ? "-base" : ""}-failed`));
    await close(ctx);
    return { opened: false, m: null, why: error ? String(error.message ?? error).split("\n").slice(0, 3).join(" ") : waited, threw: !!error };
  };
  try { await load(p, url!); } catch (e) { return shut(e); }
  // A spinning status dot's box changes with its angle: stop animations so a measure never depends on the moment.
  await p.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important}" });
  const y0: number = await p.evaluate(() => scrollY);
  let opened = false;
  try { opened = await v.open(p, base); } catch (e) { return shut(e); }
  if (!opened || (v.kind === "keyboard" && !(await p.locator(v.field!).count()))) return shut();
  if (v.kind === "keyboard") {
    await p.locator(v.field!).first().focus();
    await p.evaluate((h: number) => (window as any).__kb(h), size.h - 300); await p.waitForTimeout(400);
    // A long paste: 30 lines and the input event, so grow() takes the box to its cap.
    if (v.paste) { await p.locator(v.field!).first().fill(Array.from({ length: 30 }, (_, i) => `line ${i + 1} of a pasted message`).join("\n")); await p.waitForTimeout(400); }
    const kb = await p.evaluate(`${KB_MEASURE}(${JSON.stringify(v.field)})`);
    if (v.chat) kb.chat = await p.evaluate(CHAT_CHECK(v.chat));
    await p.screenshot({ path: join(OUT, `${size.w}-${v.name}.png`) });
    // The band between the sheet's bottom and the window's bottom (the stub shrinks only visualViewport): iOS 26's see-through chrome
    // shows what is under it, so the sheet must paint and own it. Three points, and the pixel at each is read back from a screenshot.
    const cover: any[] = [];
    const sel = JSON.stringify(v.field);
    const pts: { x: number; y: number }[] = await p.evaluate(`(() => { const m = document.querySelector(${sel}).closest(".mbox"); const b = m.getBoundingClientRect(), H = innerHeight, x = Math.round(innerWidth / 2);
      return [Math.ceil(b.bottom) + 1, Math.round((b.bottom + H) / 2), H - 2].map((y) => ({ x, y })); })()`);
    for (const pt of pts) {
      const hit = await p.evaluate(`(() => { const m = document.querySelector(${sel}).closest(".mbox"); const e = document.elementFromPoint(${pt.x}, ${pt.y});
        return { inside: !!e && m.contains(e), topmost: !!e && e.closest(".modal") === m.closest(".modal") }; })()`);
      const png = (await p.screenshot({ clip: { x: pt.x, y: pt.y, width: 1, height: 1 } })).toString("base64");
      const rgb: number[] = await p.evaluate(`new Promise((ok) => { const i = new Image(); i.onload = () => { const c = document.createElement("canvas"); c.width = c.height = 1; const g = c.getContext("2d"); g.drawImage(i, 0, 0); ok([...g.getImageData(0, 0, 1, 1).data].slice(0, 3)); }; i.src = "data:image/png;base64,${png}"; })`);
      cover.push({ ...pt, ...hit, rgb });
    }
    // iOS 26 shows a copy of the rendered page in that strip, so the board under the sheet must not render at all.
    const HIDE = `(() => { const vis = (e) => e ? getComputedStyle(e).visibility : "none";
      return { tiles: vis(document.querySelector(".tiles")), row: vis(document.querySelector("#root tr, #root .sq")), box: vis(document.querySelector(${sel})?.closest(".mbox")), bg: getComputedStyle(document.documentElement).backgroundColor, body: getComputedStyle(document.body).backgroundColor, y: scrollY }; })()`;
    const hide: any = await p.evaluate(HIDE);
    // The page is pinned under the sheet: nothing to scroll, and a page scroll moves nothing.
    const lock: any = await p.evaluate(`(() => { const top = () => document.querySelector(${sel}).closest(".mbox").getBoundingClientRect().top; const t0 = top(), h = document.scrollingElement.scrollHeight; scrollBy(0, 200); return { h, vh: innerHeight, t0, t1: top(), y: scrollY }; })()`);
    const open0 = await p.locator(".modal").count();
    await p.mouse.click(pts[1].x, pts[1].y); await p.waitForTimeout(200);
    const stays = (await p.locator(".modal").count()) === open0;
    await p.evaluate(() => (window as any).__kb(null)); await p.waitForTimeout(400);
    const back = await p.evaluate(`${KB_MEASURE}(${JSON.stringify(v.field)})`);
    for (let i = 0; i < 4 && (await p.locator(".modal").count()); i++) { await p.keyboard.press("Escape"); await p.waitForTimeout(150); if (await p.locator(".modal").count()) await p.locator(".modal .mclose").last().click({ timeout: 1000 }).catch(() => {}); await p.waitForTimeout(150); }
    const after: any = await p.evaluate(HIDE);
    await close(ctx);
    return { opened, m: null, kb, back, cover, stays, hide, lock, after, y0 };
  }
  const m = await p.evaluate(MEASURE);
  if (m && v.chat) m.chat = await p.evaluate(v.chat === "long-card" ? LONG_CARD : v.chat === "squeeze" ? SQUEEZE : CHAT_CHECK(v.chat));
  if (!base && v.chat === "long-card") await p.screenshot({ path: join(OUT, `${size.w}-${v.name}-full.png`) });
  if (!base) await p.screenshot({ path: join(OUT, `${size.w}-${v.name}.png`) });
  await close(ctx);
  return { opened, m } as any;
};

// A phone page with the keyboard up, where the keyboard shrinks it.
const SHORT = [[375, 367], [390, 364], [390, 328]];
// The long name and its menu are also measured at 390 px (the middle phone width).
const RUNS = [...SIZES.flatMap((size) => VIEWS.map((v) => ({ size, v }))), ...["long-name-chat", "long-name-menu", "chat-bot-working", "chat-bot-idle", "chat-bot-long", "chat-bot-keyboard", "chat-bot-gone", "chat-bot-gave-up", "studio-chat-menu", "studio-chat-ask"].map((n) => ({ size: { w: 390, h: 844, phone: true }, v: VIEWS.find((v) => v.name === n)! })),
  ...SHORT.map(([w, h]) => ({ size: { w, h, phone: true }, v: VIEWS.find((v) => v.name === "studio-bubble-short")! }))];
for (const { size, v } of RUNS) {
  if ((v.kind === "keyboard" || v.name === "long-name-menu" || v.name === "studio-chat-menu" || v.name === "studio-chat-ask" || v.name === "studio-bubble-typed") && !size.phone) continue;   // the desktop chat has tabs, no member menu
  if (v.name === "chat-panel" && size.phone) continue;   // the side panel is part of the full-screen squad view
  if (v.name === "studio-bubble-short" && !SHORT.some(([w, h]) => w === size.w && h === size.h)) continue;
  const key = `${size.w}/${v.name}${v.name === "studio-bubble-short" ? "-" + size.h : ""}`;
  if (!mine(key)) continue;
  const { opened, m, why, threw, kb, back, cover, stays, hide, lock, after, y0 } = await shoot(size, v, false);
  report[key] = { opened, m, kb, back, cover, stays, hide, lock, after };
  if (!opened) { if (v.strict || threw) breaks.push(`${key}: did not open (${why})`); continue; }
  if (v.kind === "keyboard") {
    const need = (ok: boolean, why: string) => { if (!ok) breaks.push(`${key}: ${why}`); };
    const H = size.h - 300, inside = (b: any) => b && b.y >= 0 && b.y + b.h <= H + 1;
    need(!!kb.popup && kb.popup.y === 0 && Math.abs(kb.popup.h - H) <= 1, `keyboard open: sheet ${JSON.stringify(kb.popup)} is not the ${H} px above the keyboard`);
    need(inside(kb.primary) && kb.primary.h >= 44, `keyboard open: Send ${JSON.stringify(kb.primary)} not above the keyboard`);
    if (v.name === "kb-chat-question") need(!!kb.cardSend && inside(kb.cardSend) && kb.cardSend.h >= 44, `keyboard open: the card's send button ${JSON.stringify(kb.cardSend)} not above the keyboard`);
    need(kb.focused && inside(kb.field), `keyboard open: the focused field ${JSON.stringify(kb.field)} (focused ${kb.focused}) not above the keyboard`);
    for (const c of cover) {
      need(c.inside && c.topmost, `keyboard open: the point (${c.x}, ${c.y}) under the sheet hits the board, not the sheet`);
      need(c.rgb.every((v: number, i: number) => Math.abs(v - [0x15, 0x19, 0x20][i]) <= 2), `keyboard open: the point (${c.x}, ${c.y}) under the sheet paints rgb(${c.rgb}), not the sheet's #151920`);
    }
    need(hide.tiles === "hidden" && hide.row !== "visible", `keyboard open: the board still renders under the sheet (tiles ${hide.tiles}, row ${hide.row})`);
    need(hide.box === "visible", `keyboard open: the sheet itself is ${hide.box}`);
    const near = (css: string, want: number[]) => { const c = (css.match(/\d+/g) || []).slice(0, 3); return c.length === 3 && c.every((v: string, i: number) => Math.abs(+v - want[i]) <= 2); };
    need(near(hide.bg, [0x15, 0x19, 0x20]), `keyboard open: the page background ${hide.bg} is not the sheet's #151920`);
    need(near(hide.body, [0x15, 0x19, 0x20]), `keyboard open: the body background ${hide.body} is not the sheet's #151920`);
    need(near(after.body, [0x0f, 0x11, 0x15]), `sheet closed: the body background ${after.body} is not --bg #0f1115`);
    need(lock.h <= lock.vh + 1, `sheet open: the page still scrolls (scrollHeight ${lock.h} > ${lock.vh})`);
    need(lock.t1 === lock.t0 && lock.y === 0, `sheet open: scrollBy(0, 200) moved the sheet from ${lock.t0} to ${lock.t1} (scrollY ${lock.y})`);
    need(after.tiles === "visible" && after.y === y0, `sheet closed: tiles ${after.tiles}, scrollY ${after.y} (was ${y0})`);
    need(stays, "keyboard open: a tap on the strip under the sheet closed it");
    need(kb.kb, "keyboard open: no kb-open on the root");
    if (v.chat) need(kb.chat.length === 0, `keyboard open: ${kb.chat}`);
    need(kb.secondary === 0, `keyboard open: ${kb.secondary} secondary footer button(s) still shown`);
    need(!!back.popup && back.popup.y === 0 && Math.abs(back.popup.h - back.vh) <= 1 && !back.kb, `keyboard closed: sheet ${JSON.stringify(back.popup)} kb-open ${back.kb} is not the full ${back.vh} px sheet`);
    continue;
  }
  if (size.phone && v.kind === "page" && m) {
    const need = (ok: boolean, why: string) => { if (!ok) breaks.push(`${key}: ${why}`); };
    need(m.docW <= m.vw, `page scrolls sideways (scrollWidth ${m.docW} > ${m.vw})`);
    need(m.out.length === 0, `sticks out past the right edge: ${m.out}`);
    need(m.tiny === 0, `${m.tiny} of ${m.btns} buttons under 44 px: ${m.tinyList.join(" ; ")}`);
    need(m.small === 0, `${m.small} input(s) under 16 px (${m.fonts})`);
    if (v.name === "page") {
      need(!!m.title && m.title.h < 32 && m.title.right <= m.vw, `the header title is not one line inside the screen ${JSON.stringify(m.title)}`);
      need(m.headY !== null && m.headY < m.vh, `the Needs you heading is at y=${m.headY}, not inside the first ${m.vh} px`);
      need(m.needs.length > 0, "no Needs-you rows");
      need(new Set(m.tiles.map((t: any) => t.y)).size <= Math.ceil(m.tiles.length / 3), `tiles are not three per row: tops ${m.tiles.map((t: any) => t.y)}`);
      for (const q of m.needs) {
        const bad = JSON.stringify(q);
        need(q.metaH < 24 && !q.metaCut, `the meta is not one whole line ${bad}`);
        need(q.metaTail !== "·", `the meta ends in a "·" with nothing after it ${bad}`);
        need(q.btnTops.length === 0 || (new Set(q.btnTops).size === 1 && q.btnTops[0] >= (q.textBottom ?? 0) - 1), `buttons do not share one top below the text ${bad}`);
        need(q.btnHs.every((h: number) => h >= 44), `a button is under 44 px tall ${bad}`);
        need(q.btnGaps.every((g: number) => g >= 8), `buttons are less than 8 px apart ${bad}`);
      }
    }
    if (v.name === "flow") need(m.flowLefts.length > 1 && new Set(m.flowLefts).size === 1, `Flow stages not stacked: left edges ${m.flowLefts}`);
    if (v.name === "page" || v.name === "squad") for (const q of m.sqrows) { const bad = JSON.stringify(q); need(q.lines <= 2, `squad name over two lines ${bad}`); need(q.phase.y > q.name.y && q.menu.y <= q.name.y + 4 && q.menu.x + q.menu.w <= m.vw, `squad row is not name+menu over phase+framing ${bad}`); }
    if (v.name === "squad") {
      need(m.detail && parseFloat(m.detail.pad[3]) <= 10, `.detail left padding ${m.detail && m.detail.pad}`);
      need(m.crew.every((c: any) => !c.head), "the crew column header is shown");
      need(m.badgeWraps.length === 0, `badges wrap: ${m.badgeWraps}`);
      need(m.docrows.length > 0, "no plan links in Documents");
      for (const d of m.docrows) need(d.lblH !== null && d.lblH < 26 && d.restY.every((y: number) => y > d.lblY), `plan link over two lines or its age/pill/menu not under it ${JSON.stringify(d)}`);
    }
    if (v.name === "squad") { need(m.units.length > 0, "no unit rows"); for (const u of m.units) { need(u.nameW >= 44 && !u.clipped, `unit name clipped/narrow ${JSON.stringify(u)}`); need(u.tierY === null || u.tierY > u.dotY, `unit row not two lines ${JSON.stringify(u)}`); } }
    if (v.name === "evlog") for (const e of m.evs) need(e.textY === null || e.textY > e.timeY, `event text not under time ${JSON.stringify(e)}`);
    if (v.name === "menu") { need(!!m.menu && m.menu.x >= 0 && m.menu.x + m.menu.w <= m.vw && m.menu.y >= 0 && m.menu.y + m.menu.h <= m.vh, `menu ${JSON.stringify(m.menu)} not inside the screen`); need(m.menuTiny === 0, `${m.menuTiny} menu items under 44 px`); }
  }
  if (v.chat && m) { if (m.chat.length) breaks.push(`${key}: ${m.chat}`); }
  if (size.phone && v.kind !== "page" && m) {
    const need = (ok: boolean, why: string) => { if (!ok && v.strict) breaks.push(`${key}: ${why}`); };
    const pp = m.popup;
    need(!!pp && pp.x === 0 && pp.y === 0 && pp.w === m.vw && Math.abs(pp.h - m.vh) <= 1, `popup box ${JSON.stringify(pp)} is not the ${m.vw}x${m.vh} viewport`);
    const onScreen = (b: any) => b && b.x >= 0 && b.y >= 0 && b.x + b.w <= m.vw + 1 && b.y + b.h <= m.vh + 1;
    need(onScreen(m.close) && m.close.w >= 44 && m.close.h >= 44, `close ✕ ${JSON.stringify(m.close)} not on screen at >= 44 px`);
    if (m.primary) need(onScreen(m.primary) && m.primary.h >= 44, `primary button ${JSON.stringify(m.primary)} not on screen at >= 44 px`);
    else if (v.name === "question") need(false, "no primary button found");
    need(m.tiny === 0, `${m.tiny} button(s) under 44 px`);
    need(m.tiny === 0, `${m.tiny} of ${m.btns} buttons under 44 px: ${m.tinyList.join(" ; ")}`);
    need(m.small === 0, `${m.small} input(s) under 16 px (${m.fonts})`);
    need(m.out.length === 0 && m.boxScrollW <= m.vw + 1, `sticks out past the right edge: ${m.out} (box scrollWidth ${m.boxScrollW})`);
    if (m.settings) {
      const s = m.settings, out = v.name === "settings" || v.name === "settings-drawer";
      need(s.drawer === out, `the drawer is ${s.drawer ? "out" : "shut"}`);
      if (!out) need(Math.abs((s.x.y + s.x.h / 2) - (s.burger.y + s.burger.h / 2)) <= 4, `✕ ${JSON.stringify(s.x)} is not on ☰'s row ${JSON.stringify(s.burger)}`);
      if (out) need(!!s.drawerX && onScreen(s.drawerX) && s.drawerX.w >= 44 && s.drawerX.h >= 44, `the drawer's ✕ ${JSON.stringify(s.drawerX)} is not on screen at 44 px`);
      if (out) { need(s.total > 11 && s.items.length === s.total, `${s.items.length} of ${s.total} menu items in the drawer (11 are not groups)`); for (const b of s.items) need(b.x >= 0 && b.x + b.w <= m.vw && b.h >= 44, `a drawer item ${JSON.stringify(b)} is off the side or under 44 px`); }   // the menu scrolls
      else need(onScreen(s.burger) && s.burger.h >= 44 && s.body.x === 0 && s.body.w === m.vw, `the page is not shown whole: ☰ ${JSON.stringify(s.burger)} body ${JSON.stringify(s.body)}`);
    }
  }
  // The chat views changed on purpose at every width (chat-key-buttons U1); long-name-chat too: its header lost the Screen button (chat-view-switcher U1).
  // The Settings page (settings-screen-layout-redesign U1) is measured against its own desktop layout: the window filled, the menu on the left, the
  // section's column centred beside it, no wider than the 1000px frame every pane shares (DESIGN.md, "Settings frame").
  if (!size.phone && /^settings/.test(v.name) && m) {
    const need = (ok: boolean, why: string) => { if (!ok) breaks.push(`${key}: ${why}`); };
    const s = m.settings, pp = m.popup;
    need(!!pp && pp.x === 0 && pp.y === 0 && pp.w === m.vw && pp.h === m.vh, `page ${JSON.stringify(pp)} is not the ${m.vw}x${m.vh} window`);
    need(!!s && s.drawer && !s.burger && s.nav.x === 0 && s.nav.h === m.vh && s.total > 11 && s.items.length === s.total, `the menu is not on the left: ${JSON.stringify(s && { nav: s.nav, burger: s.burger, items: s.items.length })}`);
    need(!!s && s.items.every((b: any) => b.x >= 0 && b.x + b.w <= s.nav.w), "a menu item sticks out of the menu");   // the menu scrolls
    need(!!s && s.body.x === s.nav.w && s.body.x + s.body.w === m.vw && m.out.length === 0, `the section is not beside the menu: ${JSON.stringify(s && s.body)} ${m.out}`);
    need(!!s && s.col.w <= 1000 && Math.abs((s.col.x - s.body.x) - (s.body.x + s.body.w - s.col.x - s.col.w)) <= 16, `the column is not centred: ${JSON.stringify(s && { col: s.col, body: s.body })}`);
  }
  if (!size.phone && !/^(chat|settings)/.test(v.name) && v.name !== "long-name-chat") {
    const b = await shoot(size, v, true); report[`${key}@base`] = b;
    if (b.threw) breaks.push(`${key}@base: did not open (${b.why})`);
    const pick = (x: any) => x.m && { popup: x.m.popup, fonts: x.m.fonts, btns: x.m.btns, flowLefts: x.m.flowLefts, units: x.m.units, evs: x.m.evs, menu: x.m.menu, close: x.m.close && { w: x.m.close.w, h: x.m.close.h }, foot: x.m.foot && { h: x.m.foot.h }, docW: x.m.docW, tiles: x.m.tiles, lnrow: x.m.lnrow, sqrows: x.m.sqrows, detail: x.m.detail, crew: x.m.crew, docrows: x.m.docrows && x.m.docrows.map((d: any) => d.box), needs: x.m.needs && x.m.needs.map((q: any) => ({ h: q.h, l1: q.l1, lineTop: q.lineTop, textBottom: q.textBottom, btnTops: q.btnTops, btnHs: q.btnHs })) };
    const a = JSON.stringify(pick({ m })), c = JSON.stringify(pick(b));
    const differs = `${key}: desktop differs from ${BASE}\n    now  ${a}\n    base ${c}`;
    if (a !== c) DESKTOP_REPORT ? console.log(`diff ${differs}`) : breaks.push(differs);
  }
}

// project-header-hierarchy-links U1: a long project name (the fixture's is short) is cut, so the title stays one line.
for (const w of [375, 414]) {
  if (!mine(`${w}/long-project`)) continue;
  const ctx = await openContext(browser, { viewport: { width: w, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  await p.route("**/api/**", (r: any) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  await p.route("**/board.json*", async (r: any) => { const res = await r.fetch(), j = await res.json(); j.project = "dev-studio-public"; j.boards = [{ label: "dev-studio-public", port: 1, running: true, current: true }, { label: "beta", port: 2, running: true, current: false }]; j.project_url = "https://github.com/example-owner/example-repo"; await r.fulfill({ response: res, json: j }); });
  await load(p, url!);
  const m: any = await p.evaluate(MEASURE);
  await p.screenshot({ path: join(OUT, `${w}-long-project.png`) });
  const menu: any = (await click(p, ".hdr .pick-btn")) ? await p.evaluate(`(() => { const e = document.querySelector(".hdr .pick-menu"), b = e && e.getBoundingClientRect(); return b && { left: Math.round(b.left), right: Math.round(b.right) }; })()`) : null;
  await close(ctx);
  const bad = `${w}/long-project: `;
  if (!menu) breaks.push(bad + "the project menu did not open");
  if (!m.title || !m.title.text.includes("dev-studio-public") || m.title.h >= 32 || m.title.right > m.vw) breaks.push(bad + `the header title is not one line inside the screen ${JSON.stringify(m.title)}`);
  if (menu && (menu.left < 0 || menu.right > m.vw)) breaks.push(bad + `the project menu is not inside the screen ${JSON.stringify(menu)}`);
  if (m.docW > m.vw || m.out.length) breaks.push(bad + `sticks out past the right edge: ${m.docW} ${m.out}`);
  if (m.tiny) breaks.push(bad + `buttons under 44 px: ${m.tinyList.join(" ; ")}`);
  console.log(`ok   ${w}/long-project: title ${JSON.stringify(m.title)}`);
}

// project-header-hierarchy-links U2: on a phone the header is two rows: project, GitHub logo and 44 px icon buttons (AFK first),
// then the meta line, full width. `dev-studio-public` is not cut with Feedback off at 402 and 414.
const HEADER = `(() => { const h = document.querySelector(".hdr"), q = (s) => h.querySelector(s), shown = (e) => !!e && e.getBoundingClientRect().width > 0, n = q(".pname");
  return { h: Math.round(h.getBoundingClientRect().height), crumb: shown(q(".crumb")), mcrumb: shown(q(".mcrumb")), cut: !n || n.scrollWidth > n.clientWidth,
    metaTop: q(".meta").getBoundingClientRect().top,
    btns: [...h.querySelectorAll(":scope > .btn")].filter(shown).map((e) => { const b = e.getBoundingClientRect(); return { label: e.getAttribute("aria-label"), w: Math.round(b.width), h: Math.round(b.height), top: Math.round(b.top), left: b.left, bottom: b.bottom, afk: e.classList.contains("afk-btn"), words: [...e.querySelectorAll(".hlbl")].some(shown), icon: getComputedStyle(e, "::before").content, fb: e.classList.contains("fb-btn") }; }),
    logoRight: q(".plink").getBoundingClientRect().right,
    top: Math.round(q(".htitle").getBoundingClientRect().top), docW: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }; })()`;
for (const w of [375, 402, 414]) for (const [name, project] of [["public", "dev-studio-public"], ["long", "a-much-longer-project-name-than-fits-a-phone"]]) for (const on of [false, true]) {
  if (!mine(`${w}/header-${name}-feedback-${on ? "on" : "off"}`)) continue;
  const ctx = await openContext(browser, { viewport: { width: w, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const p = await ctx.newPage(), key = `${w}/header-${name}-feedback-${on ? "on" : "off"}`;
  await p.route("**/api/**", (r: any) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  await p.route("**/board.json*", async (r: any) => { const res = await r.fetch(), j = await res.json(); j.project = project; j.boards = [{ label: project, port: 1, running: true, current: true }, { label: "beta", port: 2, running: true, current: false }]; j.spent_total = { spent: 128400000, since: 1790000000 }; j.project_url = "https://github.com/example-owner/example-repo"; j.feedback = { ...j.feedback, on, review: on ? 3 : 0 }; j.studio = [{ label: project, wt: "w", adopted: true, working: true, reply_at: 2 }]; await r.fulfill({ response: res, json: j }); });
  await p.addInitScript(`localStorage.setItem(${JSON.stringify("b:chat-seen:" + project + "/w")}, "1")`);
  await load(p, url!);
  const m: any = await p.evaluate(HEADER);
  await p.screenshot({ path: join(OUT, `${key.replace("/", "-")}.png`), clip: { x: 0, y: 0, width: w, height: 140 } });
  await close(ctx);
  const need = (ok: boolean, why: string) => { if (!ok) breaks.push(`${key}: ${why} ${JSON.stringify(m)}`); };
  need(m.h < 110, "the header is more than two rows");
  need(!m.crumb && m.mcrumb, "the dev-studio crumb is not moved to the meta line");
  // The Studio has no header button: it is the robot in the corner.
  need(m.btns.map((b: any) => b.label).join(" | ") === ["AFK", ...(on ? ["Feedback, 3 drafts to review"] : []), "Settings"].join(" | "), "wrong header buttons");
  const a = m.btns.find((b: any) => b.afk);
  need(!!a && m.btns.every((b: any) => b === a || a.left + a.w <= b.left), "AFK is not the leftmost header button");
  need(m.btns.every((b: any) => m.metaTop >= b.bottom - 0.5), "the meta line is not below the header buttons");
  need(m.btns.every((b: any) => b.w === 44 && b.h === 44 && b.label && Math.abs(b.top - m.top) <= 12), "a header button is not a labelled 44x44 box on the title row");
  need(m.btns.every((b: any) => !b.words && (!b.fb || b.icon.includes("✎"))), "a header button is not icon only");
  need(m.btns.every((b: any) => b.left >= m.logoRight - 0.5), "the GitHub logo overlaps a header button");
  need(m.docW <= m.vw, "sticks out past the right edge");
  if (name === "public" && !on && w >= 402) need(!m.cut, "the project name is cut");
  console.log(`ok   ${key}: height ${m.h} cut ${m.cut}`);
}

// The Studio chat title keeps its leading "Chat ·" on one unbroken line at 390 and 320 px. A squad member's chat drops "Chat ·" on a phone
// while the ⋯ member-controls button shows (PR 778): there the squad name is the title, on one line, level with the ✕.
const TITLE = `(() => { const lead = document.querySelector(".chat .mhd .chat-lead"); if (!lead) return null;
  const hd = lead.closest(".mhd"), cs = getComputedStyle(lead), r = (e) => e && e.getBoundingClientRect();
  const vis = (e) => !!e && getComputedStyle(e).display !== "none" && r(e).width > 0;
  const sq = hd.querySelector(".chat-sqbtn .chat-swlabel"), acts = hd.querySelector(".chat-mctl .acts-btn");
  const sqr = sq && r(sq), cl = r(hd.querySelector(".mclose"));
  const probe = document.createElement("span"); probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap;font:" + cs.font; probe.textContent = lead.textContent.replace(/\\s+$/, ""); hd.appendChild(probe);
  const alone = r(probe).width, aloneH = r(probe).height; probe.remove();
  const sub = hd.querySelector(".chat-sub"), close = hd.querySelector(".mclose");
  return { leadShown: vis(lead), acts: vis(acts), sqW: sqr ? sqr.width : 0, sqH: sqr ? sqr.height : 0, sqLh: sq ? parseFloat(getComputedStyle(sq).lineHeight === "normal" ? 1.35 * parseFloat(getComputedStyle(sq).fontSize) : getComputedStyle(sq).lineHeight) : 0,
    sqMidGap: sqr ? Math.abs(sqr.top + sqr.height / 2 - (cl.top + cl.height / 2)) : 99, overflow: hd.scrollWidth - hd.clientWidth, text: lead.textContent, h: r(lead).height, lh: aloneH, w: r(lead).width, alone, closeMid: r(close).top + r(close).height / 2, leadMid: r(lead).top + r(lead).height / 2, subEllipsis: !sub || getComputedStyle(sub).textOverflow === "ellipsis" || sub.scrollWidth <= sub.clientWidth + 1, hdH: r(hd).height,
    seg: !!hd.querySelector(".chat-seg, .chat-scr, .chat-scrtog"), tog: !!document.querySelector(".chat .chat-row .chat-scrtog") }; })()`;
for (const w of [390, 320]) for (const who of ["member", "studio"]) {
  const key = `${w}/chat-title-${who}`;
  if (!mine(key)) continue;
  const ctx = await openContext(browser, { viewport: { width: w, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  await p.route("**/api/**", (r: any) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  await load(p, url!);
  const opened = who === "member" ? await openChatOf("builder-platform")(p) : (await clickIfThere(p, "button", /Studio/)) && (await p.locator(".chat").count()) > 0;
  const t = opened ? await p.evaluate(TITLE) : null;
  await close(ctx);
  if (!t) { if (who === "member") breaks.push(`${key}: the chat did not open`); else console.log(`skip ${key}: no Studio chat in this fixture`); continue; }
  if (who === "studio" && !t.text.startsWith("Chat · Studio")) { console.log(`skip ${key}: opened ${t.text}`); continue; }
  const need = (ok: boolean, why: string) => { if (!ok) breaks.push(`${key}: ${why} ${JSON.stringify(t)}`); };
  if (who === "studio") {
    need(Math.abs(t.h - t.lh) <= 1, "the Chat · title is not one line");
    need(t.w >= t.alone - 1, "the Chat · title is narrower than its own text");
    need(Math.abs(t.closeMid - t.leadMid) <= 4, "the ✕ is not on the title's row");
  } else {
    // Weakened on purpose: "Chat ·" is gone on a phone beside the ⋯ button, so the squad name is what is measured.
    need(t.acts && !t.leadShown, "the ⋯ button is not shown with Chat · hidden");
    need(t.sqW >= 60, "the squad name is under 60 px wide");
    need(t.sqH <= t.sqLh * 1.5, "the squad name is not one line");
    need(t.sqMidGap <= 4, "the ✕ is not level with the squad name");
    need(t.overflow <= 0, "the header overflows");
  }
  need(!t.seg, "a view switch is in the header");
  if (who === "member") need(t.tog, "no Screen toggle in the message box row");   // this member has a screen read
  need(t.subEllipsis, "the .chat-sub neither fits nor ends in an ellipsis");
  console.log(`ok   ${key}: title ${Math.round(t.w)}x${Math.round(t.h)}`);
}

// chat-mode-squad-switching-fullscreen U21: keyboard up on a small sheet (iPhone Safari with a tab strip, 420 px), 12 lines typed:
// the box scrolls inside a smaller cap and attach and Send stay on screen. Without the keyboard it still grows to 6 lines.
const BOX = `(() => { const box = document.querySelector(".mbox.chat"), t = box.querySelector(".chat-in"), lh = parseFloat(getComputedStyle(t).lineHeight), B = box.getBoundingClientRect(), vh = window.visualViewport ? window.visualViewport.height : innerHeight;
  const inside = (sel) => { const e = box.querySelector(sel).getBoundingClientRect(); return e.height > 0 && e.top >= B.top - 1 && e.bottom <= B.bottom + 1 && e.left >= 0 && e.right <= innerWidth && e.bottom <= vh + 1; };
  // the log gives way by clipping: a tap in the middle of the folded line or of the open card's header lands on it
  const q = box.querySelector(".chat-dline, .chat-dhd"), c = q.getBoundingClientRect(), tap = q.contains(document.elementFromPoint(c.left + c.width / 3, c.top + c.height / 2));
  return { tap, lines: (t.clientHeight - 8) / lh, scrolls: t.scrollHeight > t.clientHeight, atCaret: t.scrollTop + t.clientHeight >= t.scrollHeight - lh / 2, gap: Math.round(t.scrollHeight - t.scrollTop - t.clientHeight), top: t.scrollTop, send: inside(".chat-send"), attach: inside(".chat-attach"),
    tabs: box.querySelectorAll(".chat-tab").length, folded: !!box.querySelector(".chat-dock.folded"), kb: document.documentElement.classList.contains("kb-open"), sheet: Math.round(B.height), sendBottom: Math.round(box.querySelector(".chat-send").getBoundingClientRect().bottom) }; })()`;
for (const kbh of [420, 280, 0]) {   // 280: too small for everything, so what is above the composer gives way
  if (!mine(`375/${kbh ? `kb-${kbh}` : "no-kb"}-12-lines`)) continue;
  const ctx = await openContext(browser, { viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.addInitScript(KB_STUB);
  const p = await ctx.newPage();
  await p.route("**/api/**", (r: any) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  await load(p, url!);
  const key = `375/${kbh ? `kb-${kbh}` : "no-kb"}-12-lines`;
  if (!(await openChatOf("builder-platform")(p))) { breaks.push(`${key}: did not open`); await close(ctx); continue; }
  await p.locator(".chat-modal .chat-in").focus();
  if (kbh) { await p.evaluate((h: number) => (window as any).__kb(h), kbh); await p.waitForTimeout(400); }
  await p.keyboard.type(Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n")); await p.waitForTimeout(400);   // Enter is a new line on touch
  const b: any = await p.evaluate(BOX);
  await p.screenshot({ path: join(OUT, `${key.replace("/", "-")}.png`), clip: { x: 0, y: 0, width: 375, height: kbh || 812 } });
  // then the question card opened over the same crowded sheet: its header still takes the tap
  const card: any = b.tap && (await click(p, ".chat-dline")) ? await p.evaluate(BOX) : null;
  await close(ctx);
  const need = (ok: boolean, why: string) => { if (!ok) breaks.push(`${key}: ${why} ${JSON.stringify(b)}`); };
  need(b.tap, "the folded question line does not take its tap");
  need(!!card && card.tap && card.send, `the open card's header or Send is covered ${JSON.stringify(card)}`);
  need(b.tabs >= 3 && b.folded, "not a chat with three member tabs and a folded question line");
  need(b.scrolls && b.atCaret, "the box does not scroll with the caret in view");
  need(b.send && b.attach, "Send or attach is not on screen");
  if (kbh) need(b.kb && b.lines >= 2 && b.lines <= 4, "keyboard up: the box is not capped at about 3 lines");
  else need(!b.kb && b.lines > 5.8 && b.lines < 6.8, "keyboard down: the box does not grow to 6 lines");
  console.log(`${b.send && b.attach ? "ok  " : "FAIL"} ${key}: ${JSON.stringify(b)}`);
}

// chat-mode-squad-switching-fullscreen U22: while typing (keyboard up) the chat drops the tabs, "Chat ·", the screen-tail text and Ask, the
// title names the member and the folded question is one line; without the keyboard the tabs, Ask and the ⋯ button are there ("Chat ·" is
// hidden on a phone since PR 778) and the title names no role.
// Without the keyboard Ask also stays on another member's tab, and neither title names an agent. (A phone has no Overview tab.)
const COMPACT = `(() => { const box = document.querySelector(".mbox.chat"), hd = box.querySelector(".mhd"), B = box.getBoundingClientRect(), q = box.querySelector(".chat-dock.folded .chat-dtext");
  const shown = (e) => !!e && getComputedStyle(e).display !== "none" && e.getBoundingClientRect().width > 0;
  const send = box.querySelector(".chat-send").getBoundingClientRect();
  return { tabs: shown(box.querySelector(".chat-tabs")), ntabs: box.querySelectorAll(".chat-tab").length, ask: shown(box.querySelector(".chat-askbtn")), lead: shown(hd.querySelector(".chat-lead")), acts: shown(hd.querySelector(".chat-mctl .acts-btn")), sub: shown(hd.querySelector(".chat-sub")),
    who: shown(hd.querySelector(".chat-who")), role: (hd.querySelector(".chat-who") || {}).textContent, member: (box.querySelector('.chat-tab[aria-selected="true"] .chat-swlabel') || {}).textContent,
    close: shown(hd.querySelector(".mclose")), qlines: q ? q.getBoundingClientRect().height / parseFloat(getComputedStyle(q).lineHeight === "normal" ? 1.35 * parseFloat(getComputedStyle(q).fontSize) : getComputedStyle(q).lineHeight) : null,
    log: Math.round(box.querySelector(".chat-wrap").getBoundingClientRect().height), title: hd.textContent, kb: document.documentElement.classList.contains("kb-open"),
    send: send.height > 0 && send.top >= B.top - 1 && send.bottom <= Math.min(B.bottom, window.visualViewport ? window.visualViewport.height : innerHeight) + 1 && send.right <= innerWidth }; })()`;
for (const kbh of [420, 0]) {
  if (!mine(`375/compact-${kbh ? `kb-${kbh}` : "no-kb"}`)) continue;
  const ctx = await openContext(browser, { viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.addInitScript(KB_STUB);
  const p = await ctx.newPage();
  await p.route("**/api/**", (r: any) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  await load(p, url!);
  const key = `375/compact-${kbh ? `kb-${kbh}` : "no-kb"}`;
  if (!(await openChatOf("builder-platform")(p))) { breaks.push(`${key}: did not open`); await close(ctx); continue; }
  await p.locator(".chat-modal .chat-in").focus();
  if (kbh) await p.evaluate((h: number) => (window as any).__kb(h), kbh);
  await p.waitForTimeout(400);
  const c: any = await p.evaluate(COMPACT);
  await p.screenshot({ path: join(OUT, `${key.replace("/", "-")}.png`), clip: { x: 0, y: 0, width: 375, height: kbh || 812 } });
  let other: any = null;
  if (!kbh) {
    await p.locator('.chat-modal .chat-tab[aria-selected="false"]:not(#chat-tab-team)').first().click(); await p.waitForTimeout(800);
    other = await p.evaluate(COMPACT);
    await p.screenshot({ path: join(OUT, `${key.replace("/", "-")}-other-tab.png`), clip: { x: 0, y: 0, width: 375, height: 812 } });
  }
  await close(ctx);
  const before = breaks.length;
  const need = (ok: boolean, why: string) => { if (!ok) breaks.push(`${key}: ${why} ${JSON.stringify(c)}`); };
  need(c.ntabs >= 3 && c.qlines !== null, "not a chat with three member tabs and a folded question line");
  need(c.send && c.close, "Send or ✕ is not on screen");
  if (kbh) {
    need(c.kb && !c.tabs && !c.ask && !c.lead && !c.sub, "typing: the tabs, Ask, Chat · or the screen-tail text still show");
    need(c.who && !!c.role && c.role.startsWith(String(c.member).replace("…", "")), "typing: the title does not name the shown member");
    need(c.qlines <= 1.5, "typing: the folded question is more than one line");
  } else {
    need(!c.kb && c.tabs && c.ask && !c.lead && c.acts && !c.who, "keyboard down: the tabs, Ask and ⋯ show, Chat · is hidden and the title names no role");
    need(other.ask && other.member !== c.member, `keyboard down: no Ask on another member's tab ${JSON.stringify(other)}`);
    need(![c, other].some((x: any) => /· (claude|codex|muse)/.test(x.title)), `the title names an agent ${JSON.stringify(other)}`);
  }
  if (breaks.length === before) console.log(`ok   ${key}: ${JSON.stringify(c)}`);
}

// chat-mode-squad-switching-fullscreen U24: a long squad name with the keyboard up cuts the squad, not the member's name, and
// leaves no wide gap before ✕. The fixture's squad is renamed on board.json and its crew cut to lead, thinker and builder.
const U24_SQUAD = "chat-mode-squad-switching-fullscreen";
if (mine("375/long-squad-kb-420")) {
  const key = "375/long-squad-kb-420";
  const ctx = await openContext(browser, { viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.addInitScript(KB_STUB);
  const p = await ctx.newPage();
  await p.route("**/api/**", async (r: any) => {
    if (r.request().method() !== "GET") return r.abort();
    if (!r.request().url().includes("/api/chat?")) return r.continue();
    const res = await r.fetch({ url: r.request().url().replace(U24_SQUAD, "manual-testing") }), j = await res.json();
    j.crew = (j.crew ?? []).slice(0, 3).map((m: any) => m.label === "tester" ? { ...m, label: "thinker", role: "thinker" } : m);
    await r.fulfill({ response: res, json: j });
  });
  await p.route("**/board.json*", async (r: any) => { const res = await r.fetch(); await r.fulfill({ response: res, body: (await res.text()).replaceAll("manual-testing", U24_SQUAD) }); });
  await load(p, url!);
  const opened = await openChatOf("thinker")(p);
  if (opened) { await p.locator(".chat-modal .chat-in").focus(); await p.evaluate(() => (window as any).__kb(420)); await p.waitForTimeout(400); }
  const m: any = opened ? await p.evaluate(() => {
    const hd = document.querySelector(".mbox.chat .mhd")!, who = hd.querySelector(".chat-who.chat-who-typing")!, squad = hd.querySelector(".chat-sqbtn .chat-swlabel")!, close = hd.querySelector(".mclose")!;
    const before = [...hd.querySelectorAll(":scope > *")].filter((e) => e !== close && e.getBoundingClientRect().width > 0).map((e) => e.getBoundingClientRect().right);
    return { squad: squad.textContent, squadCut: squad.scrollWidth > squad.clientWidth, who: who.textContent, whoW: who.clientWidth, whoNeeds: who.scrollWidth,
      tabs: document.querySelectorAll(".mbox.chat .chat-tab:not(#chat-tab-team)").length, gap: Math.round(close.getBoundingClientRect().left - Math.max(...before)), closeRight: Math.round(close.getBoundingClientRect().right) };
  }) : null;
  if (opened) await p.screenshot({ path: join(OUT, "375-long-squad-kb-420.png"), clip: { x: 0, y: 0, width: 375, height: 420 } });
  await close(ctx);
  if (!m) breaks.push(`${key}: did not open`);
  else {
    const before = breaks.length;
    const need = (ok: boolean, why: string) => { if (!ok) breaks.push(`${key}: ${why} ${JSON.stringify(m)}`); };
    need(m.squad === U24_SQUAD && m.who === "thinker" && m.tabs === 3, "not the long squad's thinker with three members");
    need(m.whoW > 0 && m.whoNeeds <= m.whoW, "the member's name is cut");
    need(m.squadCut, "the squad name is not the part that gives way");
    need(m.gap <= 12 && m.closeRight <= 375, "a wide gap before ✕, or ✕ off screen");
    if (breaks.length === before) console.log(`ok   ${key}: ${JSON.stringify(m)}`);
  }
}

// U24, the full-screen chat's bottom bar with 8 accounts (set on board.json): at 901 px it fits with a +N chip that opens the
// Accounts table and keeps the crit account; at 1440 px all 8 chips show.
for (const w of [901, 1440]) {
  const key = `${w}/accounts-bar`;
  if (!mine(key)) continue;
  const ctx = await openContext(browser, { viewport: { width: w, height: 800 } });
  await ctx.addInitScript(() => localStorage.setItem("chat:full", "true"));
  const p = await ctx.newPage();
  await p.route("**/api/**", (r: any) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  await p.route("**/board.json*", async (r: any) => {
    const res = await r.fetch(), j = await res.json(), now = Math.floor(Date.now() / 1000);
    j.accounts = Array.from({ length: 8 }, (_, i) => ({ agent: i % 3 === 2 ? "codex" : "claude", account: `acct${i}`, label: `account${i}@example.com`, strip: true, disabled: false,
      session_pct: 20, weekly_pct: i === 7 ? 96 : 40, session_reset: now + 3 * 3600, weekly_reset: now + 5 * 86400, users: [] }));
    j.accounts_summary = { near: [], limited: [], login: [] };
    j.machine = { host: "box", cores: 8, observed_at: now - 20, stale: false, level: "crit", worktrees: 3, terminals: 5, load: { load1: 12, load5: 11, load15: 9, pct: 100, x: 1.5, level: "warn" },
      mem: { pct: 91, total_kb: 1000000, avail_kb: 90000, level: "crit" }, swap: { pct: 100, total_kb: 1000000, level: "crit" }, disk: { path: "/", used_pct: 94, free_pct: 6, total_kb: 1000000, level: "crit" },
      psi: null, total: { cpu: 1, ram_kb: 1000, procs: 1 }, rows: [] };
    j.as_of = { ...j.as_of, accounts: now, machine: now - 20 };
    await r.fulfill({ response: res, json: j });
  });
  await load(p, url!);
  const opened = (await openChat(p)) && (await p.locator(".chat-sbar .sb-acc").count()) > 0;
  const read = () => p.evaluate(() => {
    const bar = document.querySelector(".chat-sbar") as HTMLElement, more = bar.querySelector(".sb-more"), mach = bar.querySelector(".sb-mach");
    return { w: bar.clientWidth, needs: bar.scrollWidth, step: bar.dataset.step, chips: bar.querySelectorAll(".sb-acc").length, more: more && more.textContent,
      crit: [...bar.querySelectorAll(".sb-acc.crit")].map((e) => e.getAttribute("title")!.split("@")[0]), machine: !!mach && mach.getBoundingClientRect().right <= bar.getBoundingClientRect().right };
  });
  const m: any = opened ? await read() : null;
  if (opened) await p.screenshot({ path: join(OUT, `${w}-accounts-bar.png`), clip: { x: 0, y: 740, width: w, height: 60 } });
  const table = opened && m.more ? (await click(p, ".chat-sbar .sb-more")) && (await p.locator(".sb-accounts .arow:not(.head)").count()) : 0;
  // The strip table shares .acct-tbl with the Settings tables: its rows stay one under the other.
  const stacked = !table || await p.evaluate(() => [...document.querySelectorAll(".sb-accounts .arow")].map((e) => e.getBoundingClientRect()).every((r, i, all) => !i || r.top >= all[i - 1].bottom - 1));
  await close(ctx);
  if (!m) breaks.push(`${key}: no bar`);
  else {
    const before = breaks.length;
    const need = (ok: boolean, why: string) => { if (!ok) breaks.push(`${key}: ${why} ${JSON.stringify({ ...m, table })}`); };
    need(m.needs <= m.w, "the bar runs past its edge");
    need(stacked, "the Accounts table rows sit side by side");
    need(m.crit.includes("account7"), "the crit account is not shown");
    if (w === 901) need(m.chips > 0 && m.more === `+${8 - m.chips}` && m.machine && table === 8, "no chips, +N, machine figures or Accounts table");
    else need(m.chips === 8 && m.more === null, "not all 8 chips at full width");
    if (breaks.length === before) console.log(`ok   ${key}: ${JSON.stringify({ ...m, table })}`);
  }
}

// The question window's tab strip at 1280 (thing-wrong U1): seven cards, the sixth a long Linear proposal, set on board.json. The
// strip is not squeezed by the long body, the open card's tab is inside it, a proposal tab names its ticket and no "·" dangles.
if (mine("1280/question-tabs")) {
  const key = "1280/question-tabs";
  const ctx = await openContext(browser, { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  await p.route("**/api/**", (r: any) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  await p.route("**/board.json*", async (r: any) => {
    const res = await r.fetch(), j = await res.json(), q = j.needs_you.find((n: any) => n.kind === "blocking"), prop = j.needs_you.find((n: any) => n.proposal);
    const long = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the ticket body.`).join("\n\n");
    j.needs_you = Array.from({ length: 7 }, (_, i) => i < 4
      ? { ...q, id: `tab${i}`, title: `A question with a title long enough to fill its tab, number ${i + 1}` }
      : { ...prop, squad: "", from: "Linear", age_min: null, proposal_id: `p${i}`, title: `Start squad prd-2696${i - 3}?`, text: `Proposed squad: prd-2696${i - 3}`,
          proposal: { ...prop.proposal, id: `p${i}`, from: "Linear", topic: `prd-2696${i - 3}`, framing: long } });
    await r.fulfill({ response: res, json: j });
  });
  await load(p, url!);
  const opened = (await click(p, ".qnote", /prd-26962/)) && (await p.locator(".mbox > .tabs").count()) > 0;
  const read = () => p.evaluate(() => {
    const strip = document.querySelector(".mbox > .tabs")!, tab = strip.querySelector(".tab.on")!, s = strip.getBoundingClientRect(), t = tab.getBoundingClientRect();
    const meta = [...document.querySelectorAll(".qbody .top > span")].slice(0, -1).map((e) => e.textContent!.trim()).join(" ").trim();
    return { ch: strip.clientHeight, sh: strip.scrollHeight, inside: t.left >= s.left - 1 && t.right <= s.right + 1 && t.top >= s.top - 1 && t.bottom <= s.bottom + 1, tab: tab.textContent!.trim(), title: tab.getAttribute("title"), meta, pageY: scrollY };
  });
  const m = opened ? await read() : null;
  if (opened) await p.screenshot({ path: join(OUT, "1280-question-tabs.png") });
  let first: any = null;
  if (opened) { for (let i = 0; i < 5; i++) await p.keyboard.press("ArrowLeft"); await p.waitForTimeout(300); first = await read(); }
  await close(ctx);
  if (!m) breaks.push(`${key}: did not open`);
  else {
    const before = breaks.length;
    const need = (ok: boolean, why: string) => { if (!ok) breaks.push(`${key}: ${why} ${JSON.stringify({ m, first })}`); };
    need(m.ch >= m.sh, "the tab strip is squeezed");
    need(m.inside, "the open card's tab is not inside the strip");
    need(m.tab.endsWith("Linear: prd-26962") && !m.tab.includes("Start squad"), "the proposal tab does not name its ticket");
    need(m.title === "Start squad prd-26962?", "the tab's title is not the full title");
    need(!m.meta.endsWith("·"), "the header ends in a dangling ·");
    need(first.inside && first.pageY === m.pageY, "going back to the first card does not bring its tab into view");
    if (breaks.length === before) console.log(`ok   ${key}: strip ${m.ch}/${m.sh} tab "${m.tab}" meta "${m.meta}"`);
  }
}
// chat-mode-squad-switching-fullscreen U26, the Home Screen app at 402x874: display-mode standalone is stubbed, visualViewport
// stays 62 px short (812) as iOS 26.1 reports it, and Chromium's safe-area override gives a 34 px home indicator.
const STANDALONE_STUB = `(() => { const real = window.matchMedia.bind(window);
  window.matchMedia = (q) => q === "(display-mode: standalone)" ? { matches: true, addEventListener() {}, removeEventListener() {} } : real(q); })()`;
for (const standalone of [true, false]) {
  const key = `402/${standalone ? "home-screen" : "safari"}-sheet`;
  if (!mine(key)) continue;
  const ctx = await openContext(browser, { viewport: { width: 402, height: 874 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.addInitScript(KB_STUB);
  if (standalone) await ctx.addInitScript(STANDALONE_STUB);
  const p = await ctx.newPage();
  await (await ctx.newCDPSession(p)).send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 34 } });
  await p.route("**/api/**", (r: any) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  await load(p, url!);
  const opened = await openChat(p);
  const read = async (h: number) => {
    await p.evaluate((v: number) => (window as any).__kb(v), h); await p.waitForTimeout(400);
    return p.evaluate(() => {
      const box = document.querySelector(".mbox.chat")!, root = document.documentElement;
      return { bottom: Math.round(box.closest(".modal")!.getBoundingClientRect().bottom), box: Math.round(box.getBoundingClientRect().bottom), foot: Math.round(box.querySelector(":scope>.qfoot")!.getBoundingClientRect().bottom),
        pad: getComputedStyle(box.querySelector(":scope>.qfoot")!).paddingBottom, vvh: root.style.getPropertyValue("--vvh"), kb: root.classList.contains("kb-open") };
    });
  };
  const down: any = opened ? await read(812) : null;
  if (opened) await p.screenshot({ path: join(OUT, `402-${standalone ? "home-screen" : "safari"}-sheet.png`) });
  const up: any = opened ? (await p.locator(".chat-modal .chat-in").focus(), await read(500)) : null;
  await close(ctx);
  if (!opened) breaks.push(`${key}: did not open`);
  else {
    const before = breaks.length, edge = standalone ? 874 : 812;
    const need = (ok: boolean, why: string) => { if (!ok) breaks.push(`${key}: ${why} ${JSON.stringify({ down, up })}`); };
    need(!down.kb && down.vvh === "812px", "62 px short is not the keyboard, and --vvh follows visualViewport");
    need(down.bottom === edge && down.box === edge && down.foot === edge, `keyboard down, the sheet does not end at ${edge}`);
    need(down.pad === "34px", "keyboard down, the bottom row lost the home-indicator inset");
    need(up.kb && up.vvh === "500px" && up.bottom === 500 && up.foot === 500, "keyboard up, the sheet does not follow --vvh");
    need(up.pad === "10px", "keyboard up, the bottom row still carries the inset");
    if (breaks.length === before) console.log(`ok   ${key}: ${JSON.stringify({ down, up })}`);
  }
}

// U26, the readout, from /?viewport and from Settings → Doctor's Show screen figures (the app has no address bar): it shows the display
// mode and the heights, saves nothing and closes with ✕.
for (const from of ["address", "settings"]) {
  const key = `402/viewport-readout-${from}`;
  if (!mine(key)) continue;
  const ctx = await openContext(browser, { viewport: { width: 402, height: 874 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.addInitScript(STANDALONE_STUB);
  const p = await ctx.newPage();
  await (await ctx.newCDPSession(p)).send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 34 } });
  await p.route("**/api/**", (r: any) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  await load(p, url! + (from === "address" ? "?viewport" : ""));
  // The second click goes through the DOM: the open box covers the button on Doctor's short fixture pane.
  if (from === "settings" && (await openSection("Doctor")(p))) { await click(p, "#settings .set-figures"); await p.evaluate(() => (document.querySelector("#settings .set-figures") as HTMLElement).click()); }
  const box = p.locator(".vp-readout");
  const text: string = (await box.count()) ? await box.innerText() : "";
  const shown = await box.count();   // a second click opens no second box
  if (text) await p.screenshot({ path: join(OUT, `402-viewport-readout-${from}.png`) });
  if (text) await box.locator("button").click();
  const left = await box.count();
  await close(ctx);
  const want = ["display mode: standalone", "status bar style: black", "innerHeight: 874", "visualViewport: height 874, offsetTop 0", "screen: ", "100vh: 874", "100dvh: 874", "100svh: 874", "100lvh: 874",
    "fixed top-to-bottom: 874", "safe area: top 0px, right 0px, bottom 34px, left 0px", from === "address" ? "--vvh: not set" : "--vvh: 874px", "user agent: Mozilla"];
  const missing = want.filter((w) => !text.includes(w));
  if (missing.length || shown !== 1 || left) breaks.push(`${key}: missing ${JSON.stringify(missing)}, boxes ${shown}, after ✕ ${left}: ${text}`);
  else console.log(`ok   ${key}: ${text.split("\n").slice(1, -1).join(" | ")}`);
}
// web-terminal-server-access U5, the terminal page at 375x812 and 414x896 (touch) against a stand-in socket: the xterm builds come
// from node_modules (the page's CDN tags are routed there), the status call says the terminal is on, and a fake WebSocket answers
// the hello and records every frame the page sends in window.__sent. Needs `bun install`. At 1280 with a mouse there is no phone input.
const TERM_STUB = `(() => {
  window.__sent = []; window.__socks = [];
  const NativeWS = window.WebSocket;
  window.WebSocket = class {
    constructor(u) { this.url = u; this.readyState = 0; window.__socks.push(this); setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); }, 10); }
    send(d) {
      if (typeof d === "string") { const m = JSON.parse(d); window.__sent.push(m);
        if (m.t === "hello") setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ t: "hello", v: 1, id: "p1", cols: m.cols, rows: m.rows }) }), 10); }
      else window.__sent.push(new TextDecoder().decode(d));
    }
    close() { this.readyState = 3; }
  };
  window.WebSocket.OPEN = 1;
})()`;
const XT = join(ROOT, "node_modules/@xterm");
const TERM_ROUTES: [RegExp, string, string][] = [[/xterm\.css$/, join(XT, "xterm/css/xterm.css"), "text/css"], [/xterm\.js$/, join(XT, "xterm/lib/xterm.js"), "text/javascript"], [/addon-fit\.js$/, join(XT, "addon-fit/lib/addon-fit.js"), "text/javascript"]];
const termPage = async (size: { w: number; h: number }, touch: boolean) => {
  const ctx = await openContext(browser, { viewport: { width: size.w, height: size.h }, deviceScaleFactor: 2, isMobile: touch, hasTouch: touch });
  await ctx.addInitScript(KB_STUB); await ctx.addInitScript(TERM_STUB);
  const p = await ctx.newPage();
  for (const [re, file, type] of TERM_ROUTES) await p.route((u: URL) => u.hostname === "unpkg.com" && re.test(u.pathname), (r: any) => r.fulfill({ status: 200, contentType: type, body: readFileSync(file) }));
  await p.route("**/api/terminal/status", (r: any) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ on: true, access: { ok: true, reason: "" }, session: true }) }));
  await load(p, url! + "terminal", TERMINAL);
  return { ctx, p };
};
// The terminal page has no board data: it is ready once it has attached and said hello.
const TERMINAL: Ready = { what: "the terminal to attach", js: `!!document.querySelector(".xterm-rows") && (window.__sent || []).some((x) => x && x.t === "hello")` };
const FRAMED: Ready = { what: "the page's frame", js: `!!document.querySelector("iframe")` };
const TERM_MEASURE = `(() => {
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height), r: Math.round(b.right), b: Math.round(b.bottom) }; };
  const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).display !== "none"; };
  const box = document.getElementById("tbox");
  return { vw: innerWidth, vh: innerHeight, docW: document.documentElement.scrollWidth, docH: document.documentElement.scrollHeight, scrollY: scrollY,
    keys: [...document.querySelectorAll("[data-key]")].map(r), send: r(document.getElementById("tsend")), type: r(document.getElementById("ttype")), box: r(box), boxFont: box ? parseFloat(getComputedStyle(box).fontSize) : 0,
    term: r(document.getElementById("term")), title: document.getElementById("title").textContent, docTitle: document.title, hdrText: document.querySelector(".thdr").textContent, x: r(document.getElementById("board-link")), xLabel: document.getElementById("board-link").getAttribute("aria-label"), copyBtn: r(document.getElementById("copy")), endBtn: r(document.getElementById("end")), hdr: r(document.querySelector(".thdr")), hdrBtns: [...document.querySelectorAll(".thdr .tbtn")].filter(vis).map(r), phoneShown: vis(document.getElementById("phone")),
    out: [...document.body.querySelectorAll("*")].filter((e) => vis(e) && e.getBoundingClientRect().right > innerWidth + 1 && !e.closest(".xterm")).slice(0, 5).map((e) => e.tagName.toLowerCase() + "." + String(e.className).slice(0, 20)) };
})()`;
// web-terminal-server-access U7: the header reads like the chat's: "Terminal · <host>", Copy and End, and a × at the top right.
const termHeader = (m: any, touch: boolean): string => {
  if (m.title !== "Terminal · " + new URL(url!).hostname || m.docTitle !== m.title) return "the header title is " + JSON.stringify(m.title);
  if (m.hdrText.includes("← Board")) return "the ← Board link is still there";
  if (m.xLabel !== "Close" || !m.x || !m.copyBtn || !m.endBtn) return "the Copy, End or × button is missing";
  if (!(m.copyBtn.r <= m.endBtn.x && m.endBtn.r <= m.x.x && m.x.r >= m.hdr.r - 16 && m.x.y < m.hdr.b)) return "the buttons are not Copy, End, × left to right with the × at the top right";
  if (touch && !(m.x.w >= 44 && m.x.h >= 44)) return "the × is under 44 px on a touch screen";
  if (!touch && !(m.x.h < 44 && m.copyBtn.h < 44)) return "the buttons are not the chat's small size with a mouse";
  return "";
};
for (const size of [{ w: 375, h: 812 }, { w: 414, h: 896 }]) {
  const key = `${size.w}/terminal-phone`;
  if (!mine(key)) continue;
  const { ctx, p } = await termPage(size, true);
  const m: any = await p.evaluate(TERM_MEASURE);
  await p.screenshot({ path: join(OUT, `${key.replace("/", "-")}.png`) });
  const rows0: number = (await p.evaluate(() => (window as any).__sent.filter((x: any) => x && x.t === "hello").map((x: any) => x.rows)))[0];
  // the keyboard: visualViewport 300 px shorter; the key row and the box stay in the visible part, the terminal is refitted
  await p.evaluate(() => { (window as any).__sent.length = 0; (window as any).__kb((window as any).innerHeight - 300); }); await p.waitForTimeout(500);
  const kb: any = await p.evaluate(TERM_MEASURE);
  const resized: any[] = await p.evaluate(() => (window as any).__sent.filter((x: any) => x && x.t === "resize"));
  await p.screenshot({ path: join(OUT, `${key.replace("/", "-")}-keyboard.png`) });
  // Send, Type, Ctrl then c, and the copy sheet
  await p.evaluate(() => { (window as any).__sent.length = 0; (window as any).__kb(null); }); await p.waitForTimeout(300);
  await p.locator("#tbox").fill("ls"); await p.locator("#tsend").tap(); await p.waitForTimeout(150);
  await p.locator("#tbox").fill("q"); await p.locator("#ttype").tap(); await p.waitForTimeout(150);
  await p.locator("#key-ctrl").tap(); await p.locator("#tbox").pressSequentially("c"); await p.waitForTimeout(150);
  await p.locator("[data-key=up]").tap(); await p.waitForTimeout(150);
  const sent: any[] = (await p.evaluate(() => (window as any).__sent)).filter((x: any) => typeof x === "string");
  await p.locator("#copy").tap(); await p.waitForTimeout(300);
  const sheet: any = await p.evaluate(() => { const s = document.getElementById("sheet")!, t = document.getElementById("sheet-text")!, b = s.getBoundingClientRect(); return { shown: !s.hidden, w: Math.round(b.width), h: Math.round(b.height), select: getComputedStyle(t).userSelect, docW: document.documentElement.scrollWidth, vw: innerWidth }; });
  await p.screenshot({ path: join(OUT, `${key.replace("/", "-")}-sheet.png`) });
  await close(ctx);
  const before = breaks.length;
  const need = (ok: boolean, why: string) => { if (!ok) breaks.push(`${key}: ${why} ${JSON.stringify({ m, kb, sent, sheet })}`); };
  need(m.phoneShown && m.keys.length === 7, "the key row is missing on a touch screen");
  need(!termHeader(m, true), termHeader(m, true));
  need(m.keys.every((k: any) => k.w >= 44 && k.h >= 44) && m.send.w >= 44 && m.send.h >= 44 && m.type.w >= 44 && m.type.h >= 44 && m.hdrBtns.every((k: any) => k.w >= 44 && k.h >= 44), "a key or button is under 44 px");
  need(m.boxFont >= 16 && m.box.h >= 44, "the text box is under 16 px or 44 px high");
  need(m.out.length === 0 && m.docW <= m.vw && m.docH <= m.vh && m.scrollY === 0, "something sticks out to the right or the page scrolls");
  need(kb.box.b <= size.h - 300 && kb.keys.every((k: any) => k.b <= size.h - 300) && kb.send.b <= size.h - 300 && kb.docH <= kb.vh, "the keyboard covers the key row or the text box");
  need(resized.length > 0 && resized[resized.length - 1].rows < rows0, "the terminal was not refitted to the shorter page");
  need(JSON.stringify(sent) === JSON.stringify(["ls\r", "q", "\x03", "\x1b[A"]), "Send, Type, Ctrl-c or the up arrow sent the wrong bytes");
  need(sheet.shown && sheet.select === "text" && sheet.docW <= sheet.vw, "the Copy sheet did not open with selectable text");
  if (breaks.length === before) console.log(`ok   ${key}: keys ${m.keys.map((k: any) => k.w + "x" + k.h).join(" ")} box ${m.box.w}x${m.box.h}@${m.boxFont}px, keyboard: box bottom ${kb.box.b} of ${size.h - 300}, rows ${rows0} -> ${resized[resized.length - 1]?.rows}`);
}
// The terminal in the Home Screen app at 402x874, with made-up insets and visualViewport 62 px short as iOS 26.1 reports it: the box sits
// above the home bar, the header below the status bar, at most one text row is left over, and the keyboard takes the home-bar room with it.
if (mine("402/terminal-home-screen")) {
  const key = "402/terminal-home-screen";
  const ctx = await openContext(browser, { viewport: { width: 402, height: 874 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.addInitScript(KB_STUB); await ctx.addInitScript(TERM_STUB); await ctx.addInitScript(STANDALONE_STUB);
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 47, bottom: 34 } });
  for (const [re, file, type] of TERM_ROUTES) await p.route((u: URL) => u.hostname === "unpkg.com" && re.test(u.pathname), (r: any) => r.fulfill({ status: 200, contentType: type, body: readFileSync(file) }));
  await p.route("**/api/terminal/status", (r: any) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ on: true, access: { ok: true, reason: "" }, session: true }) }));
  await load(p, url! + "terminal", TERMINAL);
  await p.evaluate(() => (window as any).__kb(innerHeight - 62));
  const read = async () => {
    await p.waitForTimeout(500);
    return p.evaluate(() => {
      const b = (s: string) => document.querySelector(s)!.getBoundingClientRect(), n = Math.round;
      const rows = document.querySelector(".xterm-rows")!.children, row = rows[0].getBoundingClientRect().height;
      return { w: innerWidth, h: innerHeight, title: n(b("#title").top), titleX: n(b("#title").left), closeR: n(b("#board-link").right), termX: n(b("#term").left), termR: n(b("#term").right),
        keysX: n(b("#keys").left), box: n(b("#tbox").bottom), send: n(b("#tsend").bottom), sendR: n(b("#ttype").right),
        gap: n(b("#phone").top - b(".xterm-screen").bottom), over: n(b(".xterm-screen").bottom - b("#phone").top), row: n(row), rows: rows.length };
    });
  };
  const down: any = await read();
  await p.screenshot({ path: join(OUT, "402-terminal-home-screen.png") });
  await p.evaluate(() => (window as any).__kb(500));
  const up: any = await read();
  await p.evaluate(() => (window as any).__kb(innerHeight - 62));
  const closed: any = await read();
  // the room changes with no viewport event
  await p.evaluate(() => { document.getElementById("hand")!.hidden = false; document.getElementById("hand-text")!.textContent = "one\ntwo\nthree"; });
  const quiet: any = await read();
  await p.evaluate(() => { document.getElementById("hand")!.hidden = true; });
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { left: 47, right: 47, bottom: 21 } });
  await p.setViewportSize({ width: 874, height: 402 });
  await p.evaluate(() => (window as any).__kb(null));
  const side: any = await read();
  await p.screenshot({ path: join(OUT, "402-terminal-home-screen-landscape.png") });
  await close(ctx);
  const before = breaks.length;
  const need = (ok: boolean, why: string) => { if (!ok) breaks.push(`${key}: ${why} ${JSON.stringify({ down, up, closed, quiet, side })}`); };
  const fits = (m: any) => m.over <= 0 && m.gap <= m.row + 6;
  need(down.title >= 47, "the header is under the status bar");
  need(down.box <= 874 - 34 && down.send <= 874 - 34, "keyboard down, the type box or Send is under the home bar");
  need(down.box >= 874 - 34 - 8, "keyboard down, the page stops short of the bottom");
  need(up.box <= 500 && up.box >= 500 - 8, "keyboard up, the type box does not sit right on the keyboard");
  need(closed.box === down.box && closed.rows === down.rows, "after the keyboard closed the page or the fit did not come back");
  need(quiet.rows < closed.rows, "the terminal was not refitted when its room changed without a viewport event");
  need([down, up, closed, quiet, side].every(fits), "more than one text row is left over between the terminal and the keys, or they overlap");
  need(side.titleX >= 47 && side.termX >= 47 && side.keysX >= 47, "landscape, something is under the left inset");
  need(side.closeR <= 874 - 47 && side.termR <= 874 - 47 && side.sendR <= 874 - 47, "landscape, something is under the right inset");
  need(side.box <= 402 - 21, "landscape, the type box is under the home bar");
  if (breaks.length === before) console.log(`ok   ${key}: ${JSON.stringify({ down, up, closed, quiet, side })}`);
}
if (mine("1280/terminal-laptop")) {
  const key = "1280/terminal-laptop";
  const { ctx, p } = await termPage({ w: 1280, h: 800 }, false);
  const m: any = await p.evaluate(TERM_MEASURE);
  await close(ctx);
  if (termHeader(m, false)) breaks.push(`${key}: ${termHeader(m, false)} ${JSON.stringify(m)}`);
  else if (m.phoneShown) breaks.push(`${key}: the phone input shows with a mouse ${JSON.stringify(m)}`); else console.log(`ok   ${key}: no text box or key row`);
}
{
  // Phone landscape (touch, 812x375) is the phone layout; a narrow window with a mouse (375 wide) is the laptop layout.
  for (const [w, h, touch] of [[812, 375, true], [375, 812, false]] as [number, number, boolean][]) {
    const key = `${w}x${h}/terminal-${touch ? "landscape" : "narrow-mouse"}`;
    if (!mine(key)) continue;
    const { ctx, p } = await termPage({ w, h }, touch);
    const m: any = await p.evaluate(TERM_MEASURE);
    await close(ctx);
    if (m.phoneShown !== touch) breaks.push(`${key}: phone input shown=${m.phoneShown}, want ${touch}`); else console.log(`ok   ${key}: phone input ${touch ? "shown" : "hidden"}`);
  }
}
// The Terminal button beside a code block's Copy (plan U6): with the terminal on and the board opened by a name that is not the
// machine itself (laptop.test, every request answered from the fixture board), a question card's code block has Copy and
// Terminal, each at least 44 px; a tap leaves the block in sessionStorage and goes to /terminal.
for (const w of [375, 414]) {
  const key = `${w}/code-terminal`;
  if (!mine(key)) continue;
  const ctx = await openContext(browser, { viewport: { width: w, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  await p.route((u: URL) => u.hostname === "laptop.test", async (r: any) => {
    const req = r.request(), path = new URL(req.url()).pathname;
    if (req.method() !== "GET" || path.endsWith("/api/stream")) return r.abort();
    if (path.endsWith("/terminal")) return r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>terminal</title>" });
    const res = await r.fetch({ url: new URL(req.url().replace(/^http:\/\/laptop\.test\//, ""), url!).href });
    if (!path.endsWith("/board.json")) return r.fulfill({ response: res });
    const j = await res.json(); j.terminal = true;
    if (j.needs_you && j.needs_you[0]) j.needs_you[0].text = "Run this first:\n\n```\ngit status\n```\n";
    return r.fulfill({ response: res, json: j });
  });
  await load(p, "http://laptop.test/");
  const opened = await click(p, ".qrow, .qnote");
  await p.waitForTimeout(400);
  const m: any = await p.evaluate(`(() => { const r = (s) => { const e = document.querySelector(".qbody .md-code " + s); if (!e) return null; const b = e.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), r: Math.round(b.right) }; };
    return { copy: r(".md-code-copy"), term: r(".md-code-term"), vw: document.documentElement.clientWidth }; })()`);
  await p.screenshot({ path: join(OUT, `${w}-code-terminal.png`) });
  let went = "", stored: string | null = null;
  if (m.term) {
    await p.locator(".qbody .md-code .md-code-term").first().tap();
    await p.waitForURL("**/terminal", { timeout: 5000 }).catch(() => {});
    went = new URL(p.url()).pathname; stored = await p.evaluate(() => sessionStorage.getItem("ds-term-handoff"));
  }
  await close(ctx);
  const big = (b: any) => !!b && b.w >= 44 && b.h >= 44 && b.r <= m.vw;
  if (!opened) breaks.push(`${key}: no question to open`);
  else if (!big(m.copy) || !big(m.term)) breaks.push(`${key}: Copy and Terminal are not both shown at 44 px inside the screen ${JSON.stringify(m)}`);
  else if (went !== "/terminal" || stored !== "git status") breaks.push(`${key}: the tap went to ${went} with ${JSON.stringify(stored)} stored`);
  else console.log(`ok   ${key}: copy ${m.copy.w}x${m.copy.h} terminal ${m.term.w}x${m.term.h}, handed over`);
}
// web-terminal-server-access U7: the terminal page's × returns to the board, and a chat named in ds-term-return reopens once.
for (const w of [375, 1280]) {
  const key = `${w}/terminal-return`;
  if (!mine(key)) continue;
  const ctx = await openContext(browser, { viewport: { width: w, height: 812 }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await load(p, url!);
  await p.evaluate(() => sessionStorage.setItem("ds-term-return", JSON.stringify({ project: "x", topic: "y", wt: "z", label: "Lead" })));
  await reload(p);
  const open1 = await p.evaluate(() => !!document.querySelector(".chat-modal")), left = await p.evaluate(() => sessionStorage.getItem("ds-term-return"));
  await reload(p);
  const open2 = await p.evaluate(() => !!document.querySelector(".chat-modal"));
  await close(ctx);
  if (!open1 || left !== null || open2) breaks.push(`${key}: reopened=${open1} key left=${left} reopened again=${open2}`);
  else console.log(`ok   ${key}: the chat in ds-term-return reopens once`);
}
// web-terminal-server-access U8: the terminal in the full-screen chat at 1280x800 with a mouse. The board is opened as laptop.test
// (every request answered from the fixture board, with the terminal on and a code block in the chat), the frame's page gets the
// xterm builds from node_modules and the stand-in socket of termPage. Keys typed in the frame reach the socket; Escape there, and
// after the header's Copy, leaves the chat open; the panel names the device and the idle stop; a code block's Terminal button
// fills the frame's box, both when it mounts the frame and when the frame already shows. A review page's file, in its sandboxed
// frame (an opaque origin), that frames /terminal is refused by frame-ancestors 'self' and opens no socket.
if (mine("1280/terminal-chat")) {
  const key = "1280/terminal-chat";
  const ctx = await openContext(browser, { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(TERM_STUB);
  await ctx.addInitScript(`try { localStorage.setItem("chat:full", "true"); } catch {}`);
  for (const [re, file, type] of TERM_ROUTES) await ctx.route((u: URL) => u.hostname === "unpkg.com" && re.test(u.pathname), (r: any) => r.fulfill({ status: 200, contentType: type, body: readFileSync(file) }));
  await ctx.route((u: URL) => u.hostname === "laptop.test", async (r: any) => {
    const req = r.request(), path = new URL(req.url()).pathname;
    if (req.method() !== "GET" || path.endsWith("/api/stream")) return r.abort();
    if (path.endsWith("/api/terminal/status")) return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ on: true, access: { ok: true, device: "laptop" }, session: true, idle_s: 43200 }) });
    // A review page as /page/ serves it: the file runs in a sandboxed frame (an opaque origin) and frames the terminal.
    if (path === "/sbx") return r.fulfill({ status: 200, contentType: "text/html", body: '<!doctype html><iframe sandbox="allow-scripts" src="http://laptop.test/sbx-file"></iframe>' });
    if (path === "/sbx-file") return r.fulfill({ status: 200, contentType: "text/html", body: '<!doctype html><iframe src="http://laptop.test/terminal"></iframe>' });
    const res = await r.fetch({ url: new URL(req.url().replace(/^http:\/\/laptop\.test\//, ""), url!).href });
    if (path.endsWith("/board.json")) { const j = await res.json(); j.terminal = true; return r.fulfill({ response: res, json: j }); }
    if (path.endsWith("/api/chat")) {
      const j = await res.json(), last = (j.turns ?? []).at(-1);
      j.turns = [...(j.turns ?? []), { ...(last ?? { role: "assistant" }), role: "assistant", text: "Run this first:\n\n```\ngit status\n```\n", at: (last?.at ?? 0) + 1 }];
      return r.fulfill({ response: res, json: j });
    }
    return r.fulfill({ response: res });
  });
  const p = await ctx.newPage();
  const why: string[] = [];
  const need = (ok: boolean, what: string) => { if (!ok) why.push(what); };
  const inFrame = async (fn: string) => { const f = p.frames().find((x: any) => /\/terminal$/.test(x.url())); return f ? f.evaluate(fn).catch(() => null) : null; };
  await load(p, "http://laptop.test/");
  const opened = await openChat(p);
  // The code block in the chat log mounts the frame with the block in its box.
  await p.waitForTimeout(600);
  const fromLog = await click(p, ".chat-modal .chat-log .md-code-term");
  await p.waitForTimeout(4500);   // the frame loads, attaches and waits 3 s for a bracketed paste before it offers the box
  const box1: any = await inFrame(`({ shown: !document.getElementById("hand").hidden, text: document.getElementById("hand-text").textContent })`);
  need(fromLog && !!box1 && box1.shown && box1.text === "git status", "the code block's Terminal button did not fill a new frame's box " + JSON.stringify(box1));
  await inFrame(`document.getElementById("hand-discard").click()`);
  // Keys typed in the frame go to the socket; Escape there leaves the chat open.
  await inFrame(`window.__sent.length = 0`);
  const term = p.frameLocator("iframe.chat-term").locator("#term");
  if (await term.count()) await term.click();
  await p.keyboard.type("ls"); await p.keyboard.press("Escape"); await p.waitForTimeout(300);
  const typed: any = await inFrame(`window.__sent.filter((x) => typeof x === "string").join("")`);
  need(typeof typed === "string" && typed.startsWith("ls"), "typed keys did not reach the socket: " + JSON.stringify(typed));
  need((await p.locator(".chat-modal iframe.chat-term").count()) === 1, "Escape in the frame closed the chat or the terminal");
  // Copy (nothing selected) hands the keys back to the frame, so Escape still stays in the shell.
  const copied = await click(p, ".chat-modal .chat-termcopy");
  const note = await p.locator(".chat-modal .chat-termnote").textContent().catch(() => "");
  await p.keyboard.press("Escape"); await p.waitForTimeout(300);
  need(copied && note === "Select text first", "Copy with no selection said " + JSON.stringify(note));
  need((await p.locator(".chat-modal iframe.chat-term").count()) === 1, "Escape after Copy closed the chat or the terminal");
  const panel = (await p.locator(".chat-termpanel").textContent().catch(() => "")) ?? "";
  need(panel.includes("laptop") && panel.includes("12 h"), "the panel does not name the device and the idle stop: " + JSON.stringify(panel));
  await p.screenshot({ path: join(OUT, "1280-terminal-chat.png") });
  // A code block's Terminal button while the frame already shows: the frame takes it.
  await p.evaluate(() => {
    const box = document.createElement("div"); box.className = "md-code";
    box.innerHTML = '<pre><code>pwd</code></pre><button type="button" class="md-code-term"></button>';
    document.querySelector(".chat-termpanel")!.appendChild(box); (box.querySelector(".md-code-term") as HTMLElement).click();
  });
  await p.waitForTimeout(3800);
  const box2: any = await inFrame(`({ shown: !document.getElementById("hand").hidden, text: document.getElementById("hand-text").textContent })`);
  need(!!box2 && box2.shown && box2.text === "pwd", "a showing frame did not take the code block " + JSON.stringify(box2));
  // A sandboxed page framing /terminal: refused, no socket.
  const q = await ctx.newPage();
  await load(q, "http://laptop.test/sbx", FRAMED);
  await q.waitForTimeout(1500);   // the refused frame has no sign of its own: give it time to open a socket
  let socks = 0;
  for (const f of q.frames()) socks += Number(await f.evaluate(`(window.__socks || []).length`).catch(() => 0));
  need(socks === 0, `a sandboxed frame of /terminal opened ${socks} socket(s)`);
  await close(ctx);
  if (!opened) breaks.push(`${key}: no chat to open`);
  else if (why.length) breaks.push(`${key}: ${why.join("; ")}`);
  else console.log(`ok   ${key}: keys reach the socket, Escape stays, panel ${JSON.stringify(panel.slice(0, 60))}, code blocks fill the box, sandboxed frame refused`);
}
// page.ts itself: a failed first read of board.json still opens the view, on the board's own next read.
if (mine("375/first-read-fails")) {
  const key = "375/first-read-fails"; let reads = 0;
  const r = await shoot(SIZES[0], { name: "first-read-fails", strict: true, open: async (p) => (await p.locator(".row.squad").count()) > 0 }, false,
    (p) => p.route("**/board.json*", (x: any) => (reads++ === 0 ? x.abort() : x.fallback())));
  if (!r.opened) breaks.push(`${key}: did not open (${r.why})`);
  else if (reads < 2) breaks.push(`${key}: board.json was read ${reads} time(s), so no first read failed`); else console.log(`ok   ${key}: opened after a failed first read`);
}
// page.ts itself: with no data ever, opening fails with its reason and leaves a screenshot. That outcome is the pass.
if (mine("375/no-data")) {
  const key = "375/no-data", file = join(OUT, "375-no-data-failed");
  for (const ext of ["png", "txt"]) rmSync(`${file}.${ext}`, { force: true });
  const r = await shoot(SIZES[0], { name: "no-data", strict: true, open: async () => true }, false, (p) => p.route("**/board.json*", (x: any) => x.abort()));
  if (r.opened || !String(r.why).includes("the board's data")) breaks.push(`${key}: opened=${r.opened} why=${r.why}`);
  else if (!existsSync(`${file}.png`) || !existsSync(`${file}.txt`) || !readFileSync(`${file}.txt`, "utf8").includes("board.json failed")) breaks.push(`${key}: no screenshot and page text of the view that did not open`);
  else console.log(`ok   ${key}: did not open (${r.why.split(" at ")[0]}), screenshot and text saved`);
}
// past-answers U1: a past answer opened from the squad page: the window fits the screen, its ✕ is a 44 px target, a long question
// scrolls inside the body, the title row shows more than a sliver, and nothing sticks out to the right.
for (const w of [375, 1280]) {
  const key = `${w}/past-answer`;
  if (!mine(key)) continue;
  const ctx = await openContext(browser, { viewport: { width: w, height: 812 }, deviceScaleFactor: 2, isMobile: w < 500, hasTouch: w < 500 });
  const p = await ctx.newPage();
  await p.route("**/api/**", (r: any) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  const long = Array.from({ length: 60 }, (_, n) => `Line ${n + 1} of a long question with a path /path/to/some/where/a-long-file-name-${n}.ts`).join("\n\n");
  await p.route("**/api/questions?*", (r: any) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ older: null, questions: [{ seq: 1, id: "pa1", asker: "lead", title: "A fairly long title of a past question that has to stay readable", question: long, answer: "approved", via: "board",
    asked_at: Math.floor(Date.now() / 1000) - 7200, answered_at: Math.floor(Date.now() / 1000) - 3600, pr: null, choices: [{ label: "approved", does: "go on" }, { label: "changes: …", does: null }], suggestion: "approved", why: "small", doc_path: null }] }) }));
  await load(p, url!);
  const opened = (await click(p, ".row.squad")) && (await p.locator("details.past").count()) > 0;
  let m: any = null;
  if (opened) {
    await p.evaluate(() => { for (const d of document.querySelectorAll("details.past")) (d as any).open = true; });
    await p.waitForTimeout(300);
    const t = await p.evaluate(() => { const e = document.querySelector(".qrow.pa .t")!.getBoundingClientRect(), a = document.querySelector(".qrow.pa")!.getBoundingClientRect(); return { title: Math.round(e.width), row: Math.round(a.width) }; });
    await click(p, ".qrow.pa");
    m = await p.evaluate(() => { const b = document.querySelector("#past-answer .mbox") as HTMLElement | null, c = document.querySelector("#past-answer .mclose")?.getBoundingClientRect(), body = document.querySelector("#past-answer .pa-body") as HTMLElement | null;
      if (!b || !c || !body) return null; const r = b.getBoundingClientRect();
      return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), vw: document.documentElement.clientWidth, vh: innerHeight, closeW: Math.round(c.width), closeH: Math.round(c.height), scrolls: body.scrollHeight > body.clientHeight, docW: document.documentElement.scrollWidth, focus: document.activeElement?.classList.contains("mclose") }; });
    if (m) m.title = t.title, m.row = t.row;
    await p.screenshot({ path: join(OUT, `${w}-past-answer.png`) });
  }
  await close(ctx);
  if (!opened) console.log(`skip ${key}: no past answers box on the first squad`);
  else if (!m) breaks.push(`${key}: the window did not open`);
  else if (m.left < 0 || m.right > m.vw || m.top < 0 || m.bottom > m.vh || m.docW > m.vw) breaks.push(`${key}: the window is off screen ${JSON.stringify(m)}`);
  else if (w < 500 && (m.closeW < 44 || m.closeH < 44)) breaks.push(`${key}: the ✕ is under 44 px ${JSON.stringify(m)}`);
  else if (!m.scrolls || !m.focus) breaks.push(`${key}: the long question does not scroll inside the window, or focus is not on the ✕ ${JSON.stringify(m)}`);
  else if (m.title < m.row * 0.3) breaks.push(`${key}: the row's title is only ${m.title}px of ${m.row} ${JSON.stringify(m)}`);
  else console.log(`ok   ${key}: ${JSON.stringify(m)}`);
}
// The chat's squad list (column at 1280, menu at 390) with a short name, a 27-character name, five robots, an open question and a
// new reply on the Studio: every squad row's robots start at the same x, every ? ends at the same x, nothing scrolls sideways.
for (const w of [390, 1280]) {
  const key = `${w}/squad-list`;
  if (!mine(key)) continue;
  const ctx = await openContext(browser, { viewport: { width: w, height: 844 }, deviceScaleFactor: 2, isMobile: w < 500, hasTouch: w < 500 });
  const p = await ctx.newPage();
  await p.route("**/api/**", (r: any) => (r.request().method() === "GET" ? r.continue() : r.abort()));
  if (w > 500) await p.addInitScript(() => { try { localStorage.setItem("chat:full", "true"); } catch {} });
  let reply = Math.floor(Date.now() / 1000) - 3600;
  await p.route("**/board.json*", async (r: any) => {
    const res = await r.fetch(), j = await res.json();
    const from = (j.squads ?? []).find((s: any) => (s.members ?? []).some((m: any) => m.wt && (m.role === "lead" || m.role === "thinker")));
    if (from) {
      const m = from.members.find((x: any) => x.wt && (x.role === "lead" || x.role === "thinker"));
      const crew = (roles: string[]) => roles.map((role, i) => ({ ...m, role, suffix: null, label: role + i, wt: i ? m.wt + "-" + i : m.wt }));
      const make = (name: string, roles: string[], ask: boolean) => ({ ...from, topic: name, name, status: "active", members: crew(roles), questions: ask ? [{ id: "q-" + name }] : [] });
      j.squads = [make("fixes", ["lead", "thinker"], true), make("example-invoice-export-page", ["lead", "thinker", "builder", "reviewer", "tester"], true), make("search-filters", ["lead", "thinker", "builder"], true), make("report-headers", ["lead"], false)];
      const label = j.project || from.label;
      j.studio = [{ label, wt: "wt-studio-row", adopted: true, state: "running", working: false, unread: 0, reply_due: 0, reply_at: reply }];
    }
    await r.fulfill({ response: res, json: j });
  });
  await load(p, url!);
  let opened = await openChat(p);
  if (opened) {
    reply += 1800;   // newer than the mark the first poll left: the Studio's new-reply dot
    await p.waitForTimeout(6500);
    if (w < 500) opened = await click(p, ".chat-sqbtn");
  }
  let m: any = null;
  if (opened) {
    m = await p.evaluate((sel: string) => {
      const list = document.querySelector(sel) as HTMLElement | null;
      if (!list) return null;
      const rows = [...list.querySelectorAll(".chat-sq")], x = (e: Element) => e.getBoundingClientRect();
      return { rows: rows.length, robots: rows.map((r) => Math.round(x(r.querySelector(".chat-robots")!).left - x(r).left)),
        below: rows.filter((r) => x(r.querySelector(".chat-robots")!).top >= x(r.querySelector(".chat-swlabel")!).bottom - 1).length,
        asks: [...list.querySelectorAll(".chat-sq .chat-ask")].map((e) => Math.round(x(e).right)),
        dot: list.querySelectorAll(".chat-top .chat-new").length, studio: list.querySelectorAll('.chat-top .robot[data-role="studio"] svg').length,
        short: [...list.querySelectorAll(".chat-mi")].filter((e) => x(e).height < 44).length,
        over: list.scrollWidth - list.clientWidth, page: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    }, w < 500 ? ".chat-sqmenu" : ".chat-side");
    await p.screenshot({ path: join(OUT, `${w}-squad-list.png`) });
  }
  await close(ctx);
  if (!m) breaks.push(`${key}: the squad list did not open`);
  else if (m.rows < 4 || m.below !== m.rows || m.asks.length !== 3 || new Set(m.robots).size !== 1 || new Set(m.asks).size !== 1 || !m.dot || !m.studio || m.over > 0 || m.page > 0 || (w < 500 && m.short)) breaks.push(`${key}: ${JSON.stringify(m)}`);
  else console.log(`ok   ${key}: ${JSON.stringify(m)}`);
}
// The phone chat's header ⋯ for the shown role, on a squad with a long name: a 44 px button between Ask and ×, a header that
// does not overflow, a menu inside the screen without its "chat" entry, and a Restart that posts what the Crew row's Restart posts.
for (const w of [390]) {
  const key = `${w}/chat-member-menu`;
  if (!mine(key)) continue;
  const ctx = await openContext(browser, { viewport: { width: w, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  const posts: string[] = [];
  p.on("dialog", (d: any) => d.accept());
  await p.route("**/api/**", (r: any) => {
    if (r.request().method() === "GET") return r.continue();
    posts.push(new URL(r.request().url()).pathname.replace(/^.*\/api\//, "") + " " + r.request().postData());
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: 1 }) });
  });
  await p.route("**/board.json*", async (r: any) => {
    const res = await r.fetch(), j = await res.json();
    const from = (j.squads ?? []).find((s: any) => (s.members ?? []).some((m: any) => m.wt && m.role === "lead"));
    if (from) {
      const m = from.members.find((x: any) => x.wt && x.role === "lead");
      j.squads = [{ ...from, topic: "example-invoice-export-page-with-a-very-long-name", name: "example-invoice-export-page-with-a-very-long-name", status: "active", pause: null,
        members: [{ ...m, pause: null, down: null, wish: null, stop_checkpoint: null }] }];
    }
    await r.fulfill({ response: res, json: j });
  });
  await load(p, url!);
  // The fixture squad has no question card to open the chat from: the Crew row's chat button opens it.
  const fromRow = (await click(p, ".row.squad")) && await p.evaluate(() => {
    const b = document.querySelector(".crew .member-chat") as HTMLElement | null;
    b?.click();
    return !!b;
  });
  await p.waitForTimeout(1500);
  const opened = fromRow && (await click(p, ".chat-modal .chat-mctl .acts-btn"));
  let m: any = null;
  if (opened) {
    await p.waitForTimeout(400);
    m = await p.evaluate(() => {
      const box = (sel: string) => document.querySelector(".chat-modal " + sel)!.getBoundingClientRect();
      const b = box(".chat-mctl .acts-btn"), ask = box(".chat-askbtn"), x = box(".mhd .mclose"), menu = box(".chat-mctl .amenu");
      const hd = document.querySelector(".chat-modal .mhd") as HTMLElement;
      const items = [...document.querySelectorAll(".chat-modal .chat-mctl .amenu button")];
      const who = document.querySelector(".chat-modal .mhd .chat-who") as HTMLElement | null;
      return { cut: who ? who.scrollWidth - who.clientWidth : -1, size: [Math.round(b.width), Math.round(b.height)], between: ask.right <= b.left + 1 && b.right <= x.left + 1,
        over: hd.scrollWidth - hd.clientWidth, closeRight: Math.round(x.right),
        menu: [Math.round(menu.left), Math.round(menu.top), Math.round(menu.right), Math.round(menu.bottom)],
        inside: menu.width > 0 && menu.left >= 0 && menu.top >= 0 && menu.right <= innerWidth && menu.bottom <= innerHeight,
        chat: items.filter((e) => e.textContent!.trim() === "chat").length, restart: items.filter((e) => e.textContent!.trim() === "Restart").length };
    });
    await p.screenshot({ path: join(OUT, `${w}-chat-member-menu.png`) });
    await p.keyboard.press("Escape");
    await p.waitForTimeout(400);
    m.esc = await p.evaluate(() => !document.querySelector(".chat-modal") ? "chat closed" : document.querySelector(".chat-modal .chat-mctl .amenu:not([hidden])") ? "menu open" : "menu closed");
    if (m.esc === "menu closed" && (await click(p, ".chat-modal .chat-mctl .acts-btn"))) {
      await p.locator(".chat-modal .chat-mctl .amenu button", { hasText: "Restart" }).click();
      await p.waitForTimeout(500);
    }
    const fromChat = posts.splice(0);
    await click(p, ".chat-modal .mhd .mclose");
    await p.waitForTimeout(500);
    // The Crew row may sit in a closed part of the page: its buttons are pressed from the page.
    const crew = await p.evaluate(async () => {
      const t = document.querySelector(".crew .acts-btn:not(.member-chat)") as HTMLElement | null;
      if (!t) return false;
      t.click();
      await new Promise((r) => setTimeout(r, 300));
      const b = [...t.parentElement!.querySelectorAll(".amenu button")].find((e) => e.textContent!.trim() === "Restart") as HTMLElement | undefined;
      b?.click();
      return !!b;
    });
    await p.waitForTimeout(500);
    m = { ...m, fromChat, crew, fromCrew: posts.splice(0) };
  }
  await close(ctx);
  if (!m) breaks.push(`${key}: the chat or its member menu did not open`);
  else if (m.esc !== "menu closed" || m.cut !== 0 || m.size[0] < 44 || m.size[1] < 44 || !m.between || m.over > 0 || m.closeRight > w || !m.inside || m.chat || m.restart !== 1 || m.fromChat.length !== 1 || JSON.stringify(m.fromChat) !== JSON.stringify(m.fromCrew)) breaks.push(`${key}: ${JSON.stringify(m)}`);
  else console.log(`ok   ${key}: ${JSON.stringify(m)}`);
}
// The crew row's chat button: beside ⋯ inside the row, both 44 px on a phone, with and without a pinned member; a tap opens the chat.
for (const w of [375, 414, 1280]) for (const pinned of [false, true]) {
  const key = `${w}/crew-chat-button${pinned ? "-pinned" : ""}`;
  if (!mine(key)) continue;
  const phone = w < 600;
  const ctx = await openContext(browser, { viewport: { width: w, height: phone ? 844 : 800 }, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone });
  const p = await ctx.newPage();
  if (pinned) await p.route("**/board.json*", async (r: any) => {
    const res = await r.fetch(), j = await res.json();
    for (const s of j.squads ?? []) for (const m of s.members ?? []) if (m.wt) m.override = { model: "opus-with-a-long-model-name", effort: "high", account: "someone.with.a.long.address@example.com" };
    await r.fulfill({ response: res, json: j });
  });
  await load(p, url!);
  let m: any = null;
  if (await click(p, ".row.squad")) {
    await p.waitForTimeout(500);
    m = await p.evaluate(() => {
      document.querySelector(".box.crew")?.scrollIntoView();
      const rows = [...document.querySelectorAll(".crew .m:not(.head)")].filter((e) => e.querySelector(".member-chat"));
      const bad: string[] = [];
      for (const row of rows) {
        const r = row.getBoundingClientRect(), a = row.querySelector(".member-chat")!.getBoundingClientRect(), b = row.querySelector(".ovr .acts-btn:not(.member-chat)")!.getBoundingClientRect();
        const cell = row.querySelector(".ovr")!.getBoundingClientRect(), pin = row.querySelector(".ovr .badge.pin")?.getBoundingClientRect();
        const name = row.querySelector(".nm")!.getAttribute("title");
        if (a.right > b.left || a.left < cell.left - 0.5 || b.right > r.right + 0.5 || Math.abs(a.top - b.top) > 1) bad.push(`${name}: buttons overlap or leave the row`);
        if (pin && (pin.right > a.left + 0.5 || pin.left < cell.left - 0.5)) bad.push(`${name}: the pin badge leaves its cell or runs under the chat button`);
        if (innerWidth < 600 && [a, b].some((x) => x.width < 44 || x.height < 44)) bad.push(`${name}: a button under 44 px`);
      }
      const box = document.querySelector(".box.crew") as HTMLElement;
      return { rows: rows.length, pins: document.querySelectorAll(".crew .ovr .badge.pin").length, bad, over: box.scrollWidth - box.clientWidth,
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    await p.locator(".box.crew").screenshot({ path: join(OUT, `${w}-crew-chat${pinned ? "-pinned" : ""}.png`) });
    if (await click(p, ".crew .member-chat")) await p.waitForTimeout(800);
    m.chat = await p.evaluate(() => !!document.querySelector(".chat-modal")?.contains(document.activeElement));
  }
  await close(ctx);
  if (!m || !m.rows || (pinned && !m.pins) || m.bad.length || m.over > 0 || m.page > 0 || !m.chat) breaks.push(`${key}: ${JSON.stringify(m)}`);
  else console.log(`ok   ${key}: ${JSON.stringify(m)}`);
}
if (LIST) process.exit(0);
// calmer-squads-table: on a phone only tappable things are 44 px. A label (the backend chip of a squad on another backend than its project,
// the "Resuming" flag beside the buttons) stays small and centred; the buttons stay 44 px.
if (PART === 1) {
  const key = "375/labels-small";
  const ctx = await openContext(browser, { viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  await p.route("**/board.json*", async (r: any) => {
    const res = await r.fetch(), j = await res.json(), at = Math.floor(Date.now() / 1000) - 60;
    for (const s of j.squads ?? []) { s.backend = "herdr"; for (const m of s.members ?? []) m.pause = { state: "resuming", sources: [{ scope: "squad", project: s.label, squad: s.topic, requested_at: at }] }; }
    for (const pr of j.projects ?? []) pr.studio_backend = "orca";
    const first = (j.projects ?? [])[0];
    if (first) { j.project = first.label; j.project_controls = true; first.pause = { state: "resuming", sources: [{ scope: "project", project: first.label, requested_at: at }] }; }
    await r.fulfill({ response: res, json: j });
  });
  await load(p, url!);
  const measure = () => p.evaluate(() => {
    const vis = (e: Element) => !!(e as HTMLElement).offsetParent;
    const h = (e: Element) => Math.round(e.getBoundingClientRect().height);
    const cy = (e: Element) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; };
    const chips = [...document.querySelectorAll(".sqbackend")].filter(vis).map(h);
    const flagEls = [...document.querySelectorAll(".flag.sq-paused")].filter(vis);
    const flags = flagEls.map(h);
    // centred: the label's middle sits within 3 px of the middle of its row's buttons (or its parent when there are none)
    const off = flagEls.map((f) => { const par = f.parentElement!, b = par.querySelector("button"); return Math.round(Math.abs(cy(f) - cy(b && vis(b) ? b : par))); });
    const btns = [...document.querySelectorAll(".pause-ctl button, .sqctl button")].filter(vis).map(h);
    return { chips, flags, off, btns };
  });
  let m: any = await measure();
  await p.screenshot({ path: join(OUT, "375-labels-small.png") });
  if (await clickIfThere(p, ".sq-all-menu button, .sq-all-menu summary")) { await p.waitForTimeout(400); const o: any = await measure(); await p.screenshot({ path: join(OUT, "375-labels-small-menu.png") }); m = { ...m, menu: o }; }
  await close(ctx);
  if (!m.chips.length && !m.flags.length) console.log(`skip ${key}: no backend chip or resuming label on the first screen`);
  else if (!m.flags.length) breaks.push(`${key}: the resuming project label is not on screen ${JSON.stringify(m)}`);
  else if (m.off.some((x: number) => x > 4)) breaks.push(`${key}: the resuming label is not vertically centred ${JSON.stringify(m)}`);
  else if ([...m.chips, ...m.flags].some((x) => x >= 30)) breaks.push(`${key}: a label is 30 px or taller ${JSON.stringify(m)}`);
  else if (m.btns.some((x) => x < 44)) breaks.push(`${key}: a button is under 44 px ${JSON.stringify(m)}`);
  else console.log(`ok   ${key}: ${JSON.stringify(m)}`);
}
writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 1));
await browser.close(); fixture?.kill();
for (const [k, r] of Object.entries<any>(report)) if (!k.includes("@")) console.log(`${r.opened ? "ok  " : "skip"} ${k}${r.kb ? `  keyboard: sheet=${r.kb.popup?.h} send=${r.kb.primary ? r.kb.primary.y + r.kb.primary.h : "-"} field=${r.kb.field ? r.kb.field.y + r.kb.field.h : "-"} kb-open=${r.kb.kb} · closed: sheet=${r.back.popup?.h}` : ""}${r.m ? `  popup=${r.m.popup ? r.m.popup.w + "x" + r.m.popup.h : "-"} small-inputs=${r.m.small}/${r.m.inputs} tiny-buttons=${r.m.tiny}/${r.m.btns} out=${r.m.out.length}` : ""}`);
console.log(`\nboard-phone part ${PART}/${PARTS}: ran ${ran} of ${seen} views`);
if (breaks.length) { console.error(`\nFAIL (${breaks.length}):\n  ` + breaks.join("\n  ")); process.exit(1); }
console.log(`\nboard-phone: pass; screenshots and report.json in ${OUT}`);
