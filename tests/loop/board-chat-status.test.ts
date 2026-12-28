// chat-mode-squad-switching-fullscreen U19: the accounts and machine bar at the bottom of the full-screen chat,
// mounted on the real page with a stubbed board: its chips, their warnings, the two detail panels, Esc, and the
// parts a narrow bar drops.
import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mount } from "./board-mount";
import { buildBoard } from "../../bin/board/board-data.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { open as openStore } from "../../bin/loop/core/store.ts";

const root = join(import.meta.dir, "../..");
const now = Math.floor(Date.now() / 1000);
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const account = (name: string, over: any = {}) => ({ agent: "claude", account: name, label: name + "@example.com", strip: true, disabled: false,
  session_pct: 20, weekly_pct: 40, session_reset: now + 3 * 3600, weekly_reset: now + 5 * 86400, users: [], ...over });
const ACCOUNTS = [account("one", { weekly_pct: 92 }), account("two", { agent: "codex", label: "two", session_pct: null, weekly_pct: 80 }),
  account("three", { login: { since: now - 60 } }), account("four", { session_pct: null, weekly_pct: null, session_reset: null, weekly_reset: null }),
  account("gone", { strip: false, disabled: true })];
const MACHINE = { host: "box", cores: 8, observed_at: now - 20, stale: false, level: "crit", worktrees: 3, terminals: 5,
  load: { load1: 1, load5: 1, load15: 1, pct: 12, x: 0.1, level: "ok" }, mem: { pct: 29, total_kb: 1000000, avail_kb: 700000, level: "ok" },
  swap: { pct: 100, total_kb: 1000000, level: "crit" }, disk: { path: "/", used_pct: 76, free_pct: 24, total_kb: 1000000, level: "warn" },
  psi: null, total: { cpu: 1, ram_kb: 1000, procs: 1 }, rows: [] };
const member = (role: string, wt: string) => ({ role, suffix: "", label: role, wt, state: "idle", unread: 0, reply_due: 0 });
const ALPHA = { label: "fixture", topic: "alpha", status: "running", display_status: "running", topic_plan: null, plans: [], units: [], prs: [],
  members: [member("lead", "wt-al"), member("thinker", "wt-at")] };
const board = (over: any = {}) => ({ ...empty, project: "fixture", page_version: "v1", as_of: { accounts: now, machine: now - 20 }, squads: [ALPHA],
  accounts: ACCOUNTS, machine: MACHINE, ...over });
const chat = (said: string) => ({ agent: "claude", source: "transcript", working: false, updated_at: 1, sends: [], questions: [],
  crew: ALPHA.members.map((m) => ({ wt: m.wt, label: m.label, role: m.role, unread: 0, reply_due: 0, reply_at: null })),
  turns: [{ role: "assistant", text: said, at: now - 5 }] });

async function open(over: any = {}, media: { phone?: boolean; wide?: boolean } = {}, full = true) {
  const b = board(over);
  // The bar's size, stubbed: `need` is what its content takes at each shrink step.
  const size: { client: number; need: number[]; fold?: (shown: number) => number } = { client: 1400, need: [0, 0, 0, 0, 0] }, observers: (() => void)[] = [];
  const r = await mount(b, false, { "board.json": b, ...Object.fromEntries(ALPHA.members.map((m) => ["api/chat?project=fixture&topic=alpha&wt=" + m.wt, chat("alpha " + m.label + " says hi")])) }, (w) => {
    if (full) w.localStorage.setItem("chat:full", "true");
    w.ResizeObserver = class { constructor(public cb: () => void) {} observe() { observers.push(this.cb); this.cb(); } unobserve() {} disconnect() {} };
    const bar = (el: any) => el.classList.contains("chat-sbar");
    Object.defineProperty(w.HTMLElement.prototype, "clientWidth", { configurable: true, get() { return bar(this) ? size.client : 0; } });
    Object.defineProperty(w.HTMLElement.prototype, "scrollWidth", { configurable: true, get() {
      return !bar(this) ? 0 : size.fold ? size.fold(this.querySelectorAll(".sb-acc").length) : size.need[Number(this.dataset.step)]; } });
  });
  const w = r.window, d = w.document, wait = (ms = 40) => new Promise((x) => setTimeout(x, ms));
  const { phone = false, wide = true } = media;
  w.matchMedia = (q: string) => ({ matches: /max-width:600px/.test(q) ? phone : /min-width:900px/.test(q) ? wide : false, addEventListener: () => {}, removeEventListener: () => {} });
  const until = async <T>(get: () => T, what: string): Promise<T> => {
    for (let k = 0; k < 200; k++) { const v = get(); if (v) return v; await wait(25); }
    throw new Error("timed out waiting for " + what);
  };
  const $ = (sel: string) => d.querySelector(sel) as any;
  const all = (sel: string) => [...d.querySelectorAll(sel)] as any[];
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  const esc = async () => { d.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await wait(); };
  const resize = async (client: number, need: number[]) => { size.client = client; size.need = need; for (const cb of observers) cb(); await wait(); };
  const sec = await until(() => d.getElementById("squads") as any, "the Squads section");
  if (!sec.open) { sec.open = true; sec.dispatchEvent(new w.Event("toggle")); await wait(); }
  const trigger = await until(() => $('button.squad-menu[aria-label="Actions for squad alpha"]'), "the row of alpha");
  await click(await until(() => trigger.closest(".c-menu")!.querySelector("button.squad-chat") as any, "the 💬"));
  await until(() => $(".chat-modal .chat-log")?.textContent.includes("alpha thinker says hi"), "the chat");
  const chips = () => all(".chat-sbar .sb-acc");
  const chip = (name: string) => chips().find((x) => x.getAttribute("title").startsWith(name));
  const poll = async () => { for (const s of w.__streams) s.onmessage?.({ data: "{}" }); await wait(500); };
  const text = (el: any) => el.textContent.replace(/\s+/g, " ").trim();
  const squeeze = (client: number, fold: (shown: number) => number) => { size.fold = fold; return resize(client, []); };
  return { r, w, d, $, all, wait, click, esc, resize, squeeze, chips, chip, text, until, board: b, poll, close: () => w.happyDOM.close() };
}

test("full screen: a chip per strip account with what is left, the board's warnings, and the machine's figures", async () => {
  const t = await open();
  try {
    expect(t.chips().map((x) => x.querySelector(".sb-nm").textContent)).toEqual(["one", "two", "three", "four"]);
    const one = t.chip("one@");
    expect([...one.querySelectorAll(".sb-v")].map((x: any) => x.textContent)).toEqual(["80%", "8%"]);
    expect(one.classList.contains("crit")).toBe(true);
    expect(one.querySelector(".sb-reset").textContent).toMatch(/^(2h 59m|3h 0m)$/);
    expect(one.getAttribute("title")).toContain("7-day: 8% left · resets ");
    expect([...t.chip("two ").querySelectorAll(".sb-v")].map((x: any) => x.textContent)).toEqual(["—", "20%"]);
    expect(t.chip("two ").classList.contains("warn")).toBe(true);
    expect(t.chip("three@").querySelector(".sb-flag").textContent).toBe("login ended");
    expect(t.chip("three@").querySelector(".sb-slot")).toBeNull();
    expect(t.text(t.chip("four@").querySelector(".sb-unk"))).toBe("usage unknown");
    const mach = t.$(".chat-sbar .sb-mach");
    expect(t.text(mach)).toBe("load 0.1× · mem 29% · swap 100% · disk 24% free");
    expect(mach.querySelector(".crit svg.glyph").getAttribute("aria-label")).toBe("critical");
    expect([...mach.querySelectorAll("span")].map((x: any) => x.className)).toEqual(["ok", "ok", "crit", "warn"]);
    expect(t.$(".chat-sbar .sb-asof").textContent).toMatch(/^\d\d:\d\d$/);
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("a chip's colour and reset follow the board: near, limited, broken skills, a disabled account on hold, the nearer slot", async () => {
  const accounts = [account("near", { session_pct: 40, weekly_pct: 10 }), account("lim", { limited: true, limited_until: now + 7200 }),
    account("skill", { skills: "broken: ds-q" }), account("off", { disabled: true }), account("held", { disabled: true, login: { since: now - 60 } })];
  const t = await open({ accounts, accounts_summary: { near: [{ agent: "claude", account: "near" }], limited: [], login: [] } });
  try {
    const cls = (n: string) => t.chip(n + "@").className.replace("chat-chip sb-acc", "").trim();
    expect(["near", "lim", "skill", "off", "held"].map(cls)).toEqual(["warn", "crit", "", "off", "warn off"]);
    expect(t.chip("lim@").querySelector(".sb-reset").textContent).toMatch(/^(1h 59m|2h 0m)$/);
    expect(t.chip("skill@").querySelectorAll(".sb-slot").length).toBe(2);
    expect(t.chip("skill@").getAttribute("title")).toContain("skills broken");
    expect(t.chip("held@").querySelector(".sb-flag").textContent).toBe("login ended");
    await t.resize(1200, [1300, 1100, 900, 700, 500]);
    expect(t.chip("near@").querySelector(".sb-k").textContent).toBe("5h");
    await t.click(t.chip("near@"));
    const row = () => t.all(".chat-spop .acct-tbl .arow:not(.head)")[1];
    row().dispatchEvent(new t.w.MouseEvent("pointerdown", { bubbles: true }));
    await t.click(row());
    expect(row().getAttribute("aria-expanded")).toBe("true");
    t.$(".chat-spop .ainfo .abtn").dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await t.wait();
    expect(t.$(".chat-spop")).toBeNull();
    expect(t.$(".chat-modal")).not.toBeNull();
  } finally { await t.close(); }
});

test("the windowed chat and the phone have no bar, and nor has a board without accounts or machine data", async () => {
  for (const [over, media, full] of [[{}, {}, false], [{}, { phone: true, wide: false }, true], [{ accounts: [], machine: null }, {}, true]] as const) {
    const t = await open(over, media, full);
    try { expect(t.$(".chat-status")).toBeNull(); } finally { await t.close(); }
  }
});

test("a chip opens the Accounts table with its row open; Esc, outside and the chip close it; Manage opens Settings", async () => {
  const t = await open();
  try {
    const one = () => t.chip("one@");
    await t.click(one());
    expect(one().getAttribute("aria-expanded")).toBe("true");
    const rows = t.all(".chat-spop .acct-tbl .arow:not(.head)");
    expect(rows.length).toBe(4);
    expect(rows.map((x) => x.getAttribute("aria-expanded"))).toEqual(["true", "false", "false", "false"]);
    expect(t.$(".chat-spop .sb-hd small").textContent).toContain("4 · 5-hour and 7-day usage left");
    await t.click(t.$(".chat-sbar .sb-mach"));
    expect(t.all(".chat-spop").length).toBe(1);
    expect(t.all(".chat-spop .mcol .l").map((x) => x.textContent)).toEqual(["Load", "Memory", "Swap", "Disk"]);
    expect(t.all(".chat-spop .mmore").length).toBe(1);
    expect(t.all(".chat-spop .mhosts").length).toBe(0);
    expect(t.$(".chat-spop .mtop")).not.toBeNull();
    await t.esc();
    expect(t.$(".chat-spop")).toBeNull();
    expect(t.$(".chat-modal")).not.toBeNull();
    await t.click(one());
    await t.click(one());
    expect(t.$(".chat-spop")).toBeNull();
    await t.click(one());
    t.$(".chat-modal .chat-log").dispatchEvent(new t.w.MouseEvent("pointerdown", { bubbles: true }));
    await t.wait();
    expect(t.$(".chat-spop")).toBeNull();
    t.board.accounts = ACCOUNTS.slice(1);
    await t.click(one());
    await t.poll();
    expect(t.$(".chat-spop")).toBeNull();
    await t.click(t.chips()[0]);
    await t.click(t.$(".chat-spop .amanage"));
    expect(t.w.location.hash).toBe("#settings/accounts");
    expect(t.$(".chat-modal")).toBeNull();
  } finally { await t.close(); }
});

test("side hosts: the bar names the worst one, and the panel has tiles for each that has a sample", async () => {
  const side = { ...MACHINE, host: "side-a", worktrees: undefined, terminals: undefined };
  const stale = { host: "side-b", stale: true, observed_at: now - 900, age_s: 900 };
  const t = await open({ machine: { ...MACHINE, sides: [side, stale], worst: { ...side, worse: [] } } });
  try {
    expect(t.text(t.$(".chat-sbar .sb-mach"))).toStartWith("side-a");
    await t.click(t.$(".chat-sbar .sb-mach"));
    expect(t.all(".chat-spop .mhost-line").length).toBe(3);
    expect(t.all(".chat-spop .mcols").map((x) => x.children.length)).toEqual([4, 4]);
    expect(t.text(t.all(".chat-spop .mhost-line")[0])).toContain("swap 100% critical · disk 76% high");
    expect(t.text(t.all(".chat-spop .mhost-line")[2])).toBe("side-b No numbers for 15m. It may be off or asleep.");
    expect(t.all(".chat-spop .mhosts").length).toBe(0);
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("a narrow bar drops one slot, then the ok machine figures, then the reset time, then the bar and name", async () => {
  const t = await open();
  const need = [1300, 1100, 900, 700, 500];
  const parts = () => { const c = t.chip("one@"); return [t.$(".chat-sbar").dataset.step, [...c.querySelectorAll(".sb-k")].map((x: any) => x.textContent).join(","),
    !!c.querySelector(".sb-reset"), !!c.querySelector(".sb-nm"), !!c.querySelector(".sb-bar"), t.text(t.$(".chat-sbar .sb-mach"))]; };
  const whole = "load 0.1× · mem 29% · swap 100% · disk 24% free", bad = "swap 100% · disk 24% free";
  try {
    for (const [client, want] of [[1400, ["0", "5h,7d", true, true, true, whole]], [1200, ["1", "7d", true, true, true, whole]],
      [1000, ["2", "7d", true, true, true, bad]], [800, ["3", "7d", false, true, true, bad]], [600, ["4", "7d", false, false, false, bad]],
      [1400, ["0", "5h,7d", true, true, true, whole]]] as const) {
      await t.resize(client, need);
      expect(parts()).toEqual([...want]);
      if (client === 1200) expect(t.chip("one@").querySelector(".sb-reset").textContent).toMatch(/^(4d 23h|5d 0h)$/);
    }
  } finally { await t.close(); }
  const fine = { ...MACHINE, swap: { ...MACHINE.swap, pct: 1, level: "ok" }, disk: { ...MACHINE.disk, level: "ok" } };
  const ok = await open({ machine: fine });
  try {
    await ok.resize(800, need);
    expect(ok.text(ok.$(".chat-sbar .sb-mach"))).toBe("machine ok");
  } finally { await ok.close(); }
});

test("a bar still too wide folds accounts into +N, ok ones first; +N opens the table with no row open", async () => {
  const accounts = [account("a"), account("b"), account("c", { weekly_pct: 95 }), account("d"), account("e", { weekly_pct: 80 }), account("f")];
  const t = await open({ accounts });
  const names = () => t.chips().map((x) => x.getAttribute("title").split("@")[0]);
  const more = () => t.$(".chat-sbar .sb-more");
  try {
    expect(more()).toBeNull();
    await t.squeeze(500, (shown) => shown * 100 + 200);
    expect(names()).toEqual(["a", "c", "e"]);
    expect([t.text(more()), more().getAttribute("title"), t.$(".chat-sbar").dataset.step]).toEqual(["+3", "3 more accounts", "5"]);
    expect(more().nextElementSibling.className).toBe("sp");
    await t.squeeze(300, (shown) => shown * 100 + 200);
    expect([names(), t.text(more())]).toEqual([["c"], "+5"]);
    await t.squeeze(100, () => 900);
    expect([names(), t.text(more()), !!t.$(".chat-sbar .sb-mach")]).toEqual([[], "+6", true]);
    await t.click(more());
    expect(more().getAttribute("aria-expanded")).toBe("true");
    expect(t.all(".sb-accounts .acct-tbl .arow:not(.head)").map((x) => x.getAttribute("aria-expanded"))).toEqual(Array(6).fill("false"));
    await t.poll();
    expect(t.$(".sb-accounts")).not.toBeNull();
    await t.click(more());
    expect(t.$(".chat-spop")).toBeNull();
    await t.squeeze(100, () => 900);
    await t.click(more());
    await t.squeeze(1400, () => 900);   // +N goes while its panel is open: Escape still closes only the panel
    expect([more(), t.chips().length, !!t.$(".sb-accounts")]).toEqual([null, 6, true]);
    await t.esc();
    expect([!!t.$(".chat-spop"), !!t.$(".chat-modal")]).toEqual([false, true]);
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("an account with no 5-hour limit shows only the 7-day slot", async () => {
  const limits = (...windows: string[]) => ({ state: "reported", limits: windows.map((window) => ({ id: window, label: window, window, used_pct: 4, resets_at: null })) });
  const none = { session_pct: null, session_reset: null, weekly_pct: 4 };
  const t = await open({ accounts: [account("ultra", { ...none, limits: limits("weekly") }), account("cx", { ...none, agent: "codex", limits: limits("weekly") }),
    account("max", { limits: limits("session", "weekly") }), account("quiet", { ...none, limits: { state: "not_reported" } })] });
  try {
    const slots = (name: string) => [...t.chip(name).querySelectorAll(".sb-slot")].map((x: any) => t.text(x));
    for (const name of ["ultra@", "cx@"]) {
      expect(slots(name)).toEqual(["7d96%"]);
      expect(t.chip(name).getAttribute("title")).toContain("5-hour: no limit\n7-day: 96% left");
    }
    expect(slots("max@")).toEqual(["5h80%", "7d60%"]);
    expect(slots("quiet@")).toEqual(["5h—", "7d96%"]);
    await t.resize(1200, [1300, 1100, 900, 700, 500]);
    expect(slots("ultra@")).toEqual(["7d96%"]);
  } finally { await t.close(); }
});

// A usage-limit bar above the composer: the board data of a squad whose Thinker has an open `limited` episode.
test("a limited member: the board data has its reset and a readable line, and the chat shows the bar with Restart", async () => {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (/^(DS_|ORCA_)/.test(k)) delete process.env[k];
  const dir = mkdtempSync(join(tmpdir(), "zzlimitbar-")), conv = mkdtempSync(join(tmpdir(), "zzlimitbar-conv-"));
  try {
    cpSync(join(root, "conventions"), conv, { recursive: true });
    mkdirSync(join(dir, "fixture", "squads"), { recursive: true });
    const s = openStore(dir);
    importConfig(s, dir, conv);
    s.upsert("projects", { label: "fixture" }, { observed_at: now });
    const wt = "local::/w/thinker", reset = now + 2 * 3600 + 37 * 60;
    const doc = { topic: "alpha", members: [{ role: "thinker", wt, account: "acct1" }, { role: "lead", wt: "local::/w/lead" }], units: [], waiting_on_you: [] };
    s.upsert("squads", { project: "fixture", topic: "alpha" }, { status: "running", doc, observed_at: now, updated_at: now });
    s.upsert("members", { id: 1 }, { project: "fixture", squad: "alpha", role: "thinker", wt, want: "running", status: "running", limited_until: reset, observed_at: now, updated_at: now });
    s.upsert("observed_accounts", { agent: "claude", account: "acct1" }, { label: "work@example.com", session_pct: "100", observed_at: now });
    s.upsert("episodes", { project: "fixture", subject: wt, kind: "limited" }, { squad: "alpha", started_at: now - 60, ended_at: reset, state: "usage", count: 1, episode_key: "claude/acct1|x", source: "loop", observed_at: now });
    s.upsert("observed_limited", { project: "fixture", wt }, { doc: JSON.stringify({ wt, who: "thinker", topic: "alpha", line: "account acct1 at 100% (session)", since: now - 60 }), mtime: now, observed_at: now });
    const b = buildBoard("fixture", "", dir) as any;
    s.close();
    const m = b.squads.find((q: any) => q.topic === "alpha").members.find((x: any) => x.role === "thinker");
    expect(m.limited.wait_until).toBe(reset);
    expect(m.limited.line).toBe("work@example.com at 100% of its 5-hour limit");
    expect(m.limited.wait_label).toMatch(/^resets \d\d:\d\d/);
    expect(m.limited.usage).toBe(true);
    const alpha = { ...ALPHA, members: ALPHA.members.map((x) => (x.role === "thinker" ? { ...x, limited: m.limited } : x)) };
    const t = await open({ squads: [alpha] }, {}, false);
    try {
      const bar = await t.until(() => t.$(".chat-limit"), "the usage-limit bar");
      expect(t.text(bar)).toMatch(/^Usage limit · resets \d\d:\d\d \(in 2 h 3\d m\) · messages wait until then\s?Restart$/);
      expect(bar.querySelector("button").textContent).toBe("Restart");
      expect(bar.querySelector(".cl-txt svg.glyph").getAttribute("data-icon")).toBe("pause");
      expect(t.$(".chat-send").getAttribute("title")).toContain("waits for the usage limit");
    } finally { t.close(); }
    // The same member stopped by its login: named as that on the bar, with no reset time.
    const again = openStore(dir);
    again.db.run("UPDATE episodes SET state = 'login' WHERE kind = 'limited'");
    const lb = buildBoard("fixture", "", dir) as any;
    again.close();
    const lm = lb.squads.find((q: any) => q.topic === "alpha").members.find((x: any) => x.role === "thinker");
    const t2 = await open({ squads: [{ ...ALPHA, members: ALPHA.members.map((x) => (x.role === "thinker" ? { ...x, limited: lm.limited } : x)) }] }, {}, false);
    try {
      const bar = await t2.until(() => t2.$(".chat-limit"), "the login bar");
      expect(t2.text(bar)).toBe("Login ended · send /login to see the fix");
    } finally { t2.close(); }
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    rmSync(dir, { recursive: true, force: true }); rmSync(conv, { recursive: true, force: true });
  }
});

test("the Studio entry carries its usage limit: reset time and a readable line, none without an open episode", () => {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (/^(DS_|ORCA_)/.test(k)) delete process.env[k];
  const dir = mkdtempSync(join(tmpdir(), "zzstudiolimit-")), conv = mkdtempSync(join(tmpdir(), "zzstudiolimit-conv-"));
  try {
    cpSync(join(root, "conventions"), conv, { recursive: true });
    mkdirSync(join(dir, "fixture", "squads"), { recursive: true });
    const s = openStore(dir);
    importConfig(s, dir, conv);
    s.upsert("projects", { label: "fixture" }, { observed_at: now });
    const wt = "local::/w/studio", reset = now + 3 * 3600;
    s.upsert("members", { id: 1 }, { project: "fixture", squad: "_studio", role: "studio", wt, want: "running", status: "running", agent: "claude", limited_until: reset, observed_at: now, updated_at: now });
    s.upsert("observed_accounts", { agent: "claude", account: "acct1" }, { label: "work@example.com", session_pct: "100", observed_at: now });
    const none = (buildBoard("fixture", "", dir) as any).studio[0];
    expect(none.limited).toBeNull();
    s.upsert("episodes", { project: "fixture", subject: wt, kind: "limited" }, { squad: "_studio", started_at: now - 60, ended_at: reset, state: "usage", count: 1, episode_key: "claude/acct1|x", source: "loop", observed_at: now });
    s.upsert("observed_limited", { project: "fixture", wt }, { doc: JSON.stringify({ wt, who: "studio", topic: "_studio", line: "account acct1 at 100% (weekly)", since: now - 60 }), mtime: now, observed_at: now });
    const st = (buildBoard("fixture", "", dir) as any).studio[0];
    s.close();
    expect(st.limited.wait_until).toBe(reset);
    expect(st.limited.line).toBe("work@example.com at 100% of its weekly limit");
    expect(st.limited.usage).toBe(true);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    rmSync(dir, { recursive: true, force: true }); rmSync(conv, { recursive: true, force: true });
  }
});

test("a paused role's chat has a Resume bar in place of the box, and the typed text is back after it", async () => {
  const alpha = structuredClone(ALPHA) as any;
  const t = await open({ squads: [alpha] }, {}, false);
  try {
    const box = await t.until(() => t.$(".chat-in"), "the message box");
    box.value = "can you listen again?";
    box.dispatchEvent(new t.w.Event("input", { bubbles: true }));
    await t.wait();
    const thinker = t.board.squads[0].members.find((m: any) => m.role === "thinker");
    thinker.pause = { state: "paused", sources: [{ scope: "squad", squad: "alpha", project: "fixture", requested_at: now }] };
    await t.poll();
    const bar = await t.until(() => t.$(".chat-pause"), "the pause bar");
    expect(t.text(bar)).toContain("· the whole squad is paused · it reads nothing until you resume");
    expect(bar.querySelector("button").textContent).toBe("Resume squad");
    expect(t.$(".chat-in")).toBeNull();
    thinker.pause = { state: "active" };
    await t.poll();
    await t.until(() => t.$(".chat-in")?.value === "can you listen again?", "the draft back in the box");
    expect(t.$(".chat-pause")).toBeNull();
    expect(t.r.errors).toEqual([]);
  } finally { t.close(); }
});

test("a login pressed in the accounts panel opens a popup that stays when the panel closes", async () => {
  const t = await open({ accounts: [account("three", { login: { since: now - 60 }, hosts: ["main"] })], account_kinds: [{ agent: "claude", flow: "paste" }] });
  try {
    await t.click(t.chip("three@"));
    await t.click(await t.until(() => t.$(".sb-accounts .acct-relogin"), "the button"));
    expect(t.all(".login-dlg").length).toBe(1);
    // The chat and its panel are behind: the popup holds the focus, and Tab from there goes into it.
    const box = t.$(".login-dlg .mbox");
    expect(t.d.activeElement === box).toBe(true);
    t.$(".chat-modal .chat-in").focus();
    expect(t.d.activeElement === box).toBe(true);
    box.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(t.d.activeElement === t.$(".login-dlg .mclose")).toBe(true);
    t.$(".login-dlg .login-body").dispatchEvent(new t.w.Event("pointerdown", { bubbles: true }));
    await t.wait();
    expect([t.all(".sb-accounts").length, t.all(".login-dlg").length]).toEqual([0, 1]);
    await t.esc();
    expect([t.all(".login-dlg").length, t.all(".chat-modal").length]).toEqual([0, 1]);
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});
