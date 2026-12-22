// board-account-relogin.test.ts — way-relogin-board U2: Log in again on the board's account rows. The board is built
// from fixture state (a loop.db with one login-ended account, one healthy one and a disabled login-ended one) and
// mounted: only the ended rows have the button, in the Accounts section and in Settings → Accounts; pressing it
// posts the relogin and opens the login popup, which walks through every state of it; a login the popup is not
// showing is one line above the list, and Continue opens it again. The real route refuses what cannot be logged in again and files the rest.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBoard } from "../../bin/board/board-data.ts";
import { holdLogin } from "../../bin/loop/capacity/login.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { mount } from "./board-mount.ts";

const ROOT = join(import.meta.dir, "..", "..");
const T = Math.floor(Date.now() / 1000);
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "zzboardrelogin-"));
  temps.push(root);
  const s = open(root);
  stores.push(s);
  s.upsert("projects", { label: "fx" }, { studio_wt: "wt-studio", observed_at: T });
  const account = (name: string, extra: Record<string, unknown> = {}) =>
    s.upsert("accounts", { agent: "claude", account: name }, { source: "ds", config_dir: join(root, name), label: `${name}@example.test`, login_id: `id-${name}`, observed_at: T, ...extra });
  account("ended");
  account("fine");
  account("parked", { state: "disabled" });
  account("gone", { removed_at: T });
  for (const a of ["ended", "parked"]) holdLogin(s, { agent: "claude", account: a, from: "probe", notice: "Not logged in" }, T);
  return { s, root };
}

const wait = (ms = 30) => new Promise((x) => setTimeout(x, ms));
const label = (el: any) => el.querySelector(".al .t").textContent;
const withButton = (rows: any[]) => rows.filter((r) => r.querySelector(".acct-relogin")).map(label).sort();
const openAdd = (over: Record<string, unknown> = {}) => ({ id: 9, agent: "claude", name: "ended", relogin: true, label: "ended@example.test", project: "fx", state: "waiting_login",
  queued: false, flow: "paste", host: null, url: "https://example.test/login", device_code: null, why: null, line: null, text: null, error: null, ...over });

async function page(b: any, hash = "", before?: (w: any) => void, reply: (path: string) => any = () => ({ status: 202, body: { ok: true, id: 9 } })) {
  const r = await mount(b, false, { "api/limits": { limits: [], groups: [] } }, before);
  const w = r.window, doc = w.document, posts: [string, any][] = [];
  w.fetch = async (url: string, init?: any) => {
    if (!init?.body) return { ok: true, status: 200, json: async () => (String(url).startsWith("board.json") ? JSON.parse(JSON.stringify(b)) : { limits: [], groups: [] }), text: async () => "{}" };
    posts.push([String(url), JSON.parse(init.body)]);
    const x = reply(String(url));
    return { ok: x.status < 400, status: x.status, json: async () => x.body, text: async () => JSON.stringify(x.body) };
  };
  const refresh = async () => { for (const s of w.__streams) s.onmessage?.({ data: '{"kind":"zz"}' }); await wait(800); };
  const accounts = async () => { const d = doc.getElementById("accounts") as any; d.open = true; d.dispatchEvent(new w.Event("toggle")); await wait(); return d; };
  if (hash) { w.location.hash = hash; for (let k = 0; k < 80 && !doc.querySelector(".acct-pane"); k++) await wait(25); }
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  const $ = (sel: string) => doc.querySelector(sel) as any;
  const all = (sel: string) => [...doc.querySelectorAll(sel)] as any[];
  const body = () => $(".login-dlg .login-body")?.textContent ?? "";
  const boxOff = () => $(".login-dlg .acct-paste input")?.disabled;
  const send = async (code: string) => {
    $(".login-dlg .acct-paste input").value = code;
    $(".login-dlg .acct-paste").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await wait();
  };
  const esc = async () => { doc.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await wait(); };
  return { r, w, doc, posts, refresh, accounts, click, $, all, body, boxOff, send, esc };
}

test("only a login-ended row has Log in again, in the Accounts section and in Settings; it posts the relogin", async () => {
  const { root } = fixture();
  const b = buildBoard("fx", "", root) as any;
  const d = await page(b);
  try {
    const sec = await d.accounts();
    const rows = [...sec.querySelectorAll(".arow:not(.head)")] as any[];
    expect(rows.map(label)).toContain("fine@example.test");
    expect(withButton(rows)).toEqual(["ended@example.test"]);
    expect(sec.textContent).not.toContain("run /login");
    const btn = sec.querySelector(".acct-relogin");
    expect(btn.textContent).toBe("Log in again");
    await d.click(btn);
    expect(d.posts).toEqual([["api/account-add", { project: "fx", agent: "claude", name: "ended", relogin: true }]]);
    expect(btn.closest(".arow").getAttribute("aria-expanded")).toBe("false");   // the press does not open the row
    // The popup is there before a board read lists the request: both steps, the box waiting.
    expect(d.$(".login-dlg .mbox").getAttribute("aria-label")).toBe("Log in again");
    expect(d.body()).toContain("ended@example.test");
    expect(d.body()).toContain("Getting the link…");
    expect(d.boxOff()).toBe(true);
    expect(btn.textContent).toBe("Continue login");
    b.account_adds = [openAdd()];
    await d.refresh();
    expect(d.$(".login-dlg a.login-open").getAttribute("href")).toBe("https://example.test/login");
    expect(d.boxOff()).toBe(false);
    expect(d.all(".acct-pending").length).toBe(0);   // not said twice

    await d.esc();
    expect(d.all(".login-dlg").length).toBe(0);
    d.w.location.hash = "#settings/accounts";
    for (let k = 0; k < 80 && !d.doc.querySelector(".acct-pane"); k++) await wait(25);
    const table = [...d.doc.querySelectorAll(".acct-pane .trow:not(.thead)")] as any[];
    expect(table.map(label)).toContain("fine@example.test");
    expect(withButton(table)).toEqual(["ended@example.test", "parked@example.test"]);   // a disabled one too
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("a login the popup is not showing is one line with Continue; Continue login and Continue open it without a post", async () => {
  const { s, root } = fixture();
  s.requestAny("account-add", { agent: "claude", name: "ended", project: "fx", relogin: true }, { project: "fx", by: "board" });
  s.db.run("UPDATE requests SET result = ? WHERE kind = 'account-add'", [JSON.stringify({ state: "waiting_login", flow: "paste", url: "https://example.test/login" })]);
  const b = buildBoard("fx", "", root) as any;
  expect(b.account_adds).toEqual([expect.objectContaining({ name: "ended", relogin: true, folder: false, label: "ended@example.test" })]);
  const d = await page(b, "#settings/accounts");
  try {
    for (const box of [d.$(".acct-pane"), await d.accounts()] as any[]) {
      const line = box.querySelector(".acct-pending");
      expect(line.querySelector(".al .t").textContent).toBe("ended@example.test");
      expect(line.querySelector(".al .bdg").textContent).toBe("logging in again");
      expect(line.querySelectorAll("a, input, .dcode").length).toBe(0);
      const btn = box.querySelector(".acct-relogin");
      expect(btn.textContent).toBe("Continue login");
      for (const opener of [() => btn, () => box.querySelector(".acct-continue")]) {
        await d.click(opener());
        expect(d.body()).toContain("Open login page");
        expect(box.querySelectorAll(".acct-pending").length).toBe(0);
        await d.click(d.$(".login-dlg .mclose"));
        expect(d.all(".login-dlg").length).toBe(0);
      }
    }
    expect(d.posts).toEqual([]);
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("the popup follows its login: every state, the same why twice, the end it keeps and Close", async () => {
  const { root } = fixture();
  const b = buildBoard("fx", "", root) as any;
  let fire: (() => void) | null = null;
  const d = await page(b, "#settings/accounts", (w) => {
    const real = w.setTimeout.bind(w);
    w.setTimeout = (f: any, ms: number, ...a: any[]) => { if (ms === 20000) fire = f; return real(f, ms, ...a); };
  });
  const show = async (over: Record<string, unknown>) => { b.account_adds = [openAdd(over)]; await d.refresh(); };
  const copied: string[] = [];
  Object.defineProperty(d.w, "isSecureContext", { configurable: true, value: true });
  Object.defineProperty(d.w.navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => { copied.push(t); } } });
  try {
    await d.click(d.$(".acct-pane .acct-relogin"));
    await show({ state: "terminal_open", url: null, text: "login terminal open: the Studio's terminal" });
    expect(d.body()).toContain("Getting the link…");

    await show({ state: "terminal_open", url: null, why: "no login link seen; log in in the terminal" });
    expect(d.body()).toContain("no login link seen; log in in the terminal");
    expect(d.body()).toContain("login terminal open: the Studio's terminal");
    expect(d.all(".login-dlg input").length).toBe(0);

    await show({ state: "terminal_open", url: null, line: "claude /login --zz", text: "no Studio terminal to open" });
    expect(d.$(".login-dlg code").textContent).toBe("claude /login --zz");

    await show({ state: "queued", queued: true, url: null });
    expect(d.body()).toContain("Runs when project fx resumes");

    await show({});
    const [open, box] = [d.$(".login-dlg a.login-open"), d.$(".login-dlg .acct-paste input")];
    expect([open.getAttribute("target"), open.getAttribute("rel")]).toEqual(["_blank", "noopener noreferrer"]);
    await d.click([...d.all(".login-dlg button")].find((x) => x.textContent === "Copy link"));
    expect(copied).toEqual(["https://example.test/login"]);

    await d.send("SENTINEL-code");
    expect(d.posts.at(-1)).toEqual(["api/account-login-code", { request: 9, code: "SENTINEL-code" }]);
    expect([box.value, d.boxOff(), d.$(".login-dlg .login-say").textContent]).toEqual(["", true, "Checking the code…"]);
    await show({ state: "code_typed" });
    expect(d.$(".login-dlg .login-say").textContent).toBe("Checking the code…");
    await show({ why: "the code was not accepted: copy the code again and paste it" });
    expect([d.boxOff(), d.$(".login-dlg .login-say").textContent]).toEqual([false, "the code was not accepted: copy the code again and paste it"]);
    expect(d.$(".login-dlg .acct-paste input") === box).toBe(true);   // a board read does not remount the box

    // The loop can write the same why again: nothing changes, so the box comes back after a while.
    await d.send("SENTINEL-two");
    await show({ why: "the code was not accepted: copy the code again and paste it" });
    expect(d.$(".login-dlg .login-say").textContent).toBe("Checking the code…");
    fire!(); await wait();
    expect([d.boxOff(), d.$(".login-dlg .login-say").textContent]).toEqual([false, "the code was not accepted: copy the code again and paste it"]);
    expect(d.doc.body.innerHTML.includes("SENTINEL")).toBe(false);
    expect(JSON.stringify({ ...d.w.sessionStorage, ...d.w.localStorage }).includes("SENTINEL")).toBe(false);

    await show({ state: "logged_in", why: null });
    expect(d.$(".login-dlg .login-say").textContent).toBe("Checking the code…");

    await show({ state: "done", url: null, text: "logged in again: ended@example.test" });
    expect(d.body()).toContain("logged in again: ended@example.test");
    b.account_adds = [];   // an ended login leaves the board after a while
    await d.refresh();
    expect(d.body()).toContain("logged in again: ended@example.test");
    b.account_adds = [openAdd({ state: "done", url: null, text: "logged in again: ended@example.test" })];
    await d.click(d.$(".login-dlg .login-close"));
    await d.refresh();
    expect([d.all(".login-dlg").length, d.all(".acct-pending").length]).toEqual([0, 0]);
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
}, 30_000);

test("a device login shows its code to copy first and no box", async () => {
  const { root } = fixture();
  const b = buildBoard("fx", "", root) as any;
  b.account_adds = [openAdd({ agent: "codex", relogin: false, name: "two", label: "two", flow: "device", device_code: "WXYZ-1234" })];
  const d = await page(b, "#settings/accounts");
  try {
    await d.click(d.$(".acct-pane .acct-continue"));
    expect(d.all(".login-dlg .login-steps li").map((x) => x.textContent)).toEqual(["WXYZ-1234Copy", "Open login page"]);
    expect(d.all(".login-dlg input").length).toBe(0);
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("a refused request and a failed login say why, and Try again files the same request", async () => {
  const { root } = fixture();
  const b = buildBoard("fx", "", root) as any;
  let status = 409;
  const d = await page(b, "#settings/accounts", undefined, () => status === 409 ? { status, body: { error: "a login is already running" } } : { status, body: { ok: true, id: 9 } });
  const again = { project: "fx", agent: "claude", name: "ended", relogin: true };
  try {
    await d.click(d.$(".acct-pane .acct-relogin"));
    expect(d.body()).toContain("a login is already running");
    expect(d.$(".acct-pane .acct-relogin").textContent).toBe("Log in again");
    status = 202;
    await d.click(d.$(".login-dlg .login-again"));
    expect(d.body()).toContain("Getting the link…");
    b.account_adds = [openAdd({ state: "failed", url: null, error: "a different login, not ended@example.test's" })];
    await d.refresh();
    expect(d.body()).toContain("a different login");
    await d.click(d.$(".login-dlg .login-again"));
    expect(d.posts).toEqual([["api/account-add", again], ["api/account-add", again], ["api/account-add", again]]);
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("a failed add goes back to its form with agent kept and the name empty; a failed line keeps its reason", async () => {
  const { root } = fixture();
  const b = buildBoard("fx", "", root) as any;
  b.account_adds = [openAdd({ id: 8, relogin: false, name: "two", label: "two", agent: "codex" })];
  const d = await page(b, "#settings/accounts");
  try {
    await d.click(d.$(".acct-pane .acct-continue"));
    b.account_adds = [openAdd({ id: 8, relogin: false, name: "two", label: "two", agent: "codex", state: "failed", url: null, error: "no credentials file" })];
    await d.refresh();
    await d.click(d.$(".login-dlg .login-again"));
    expect([d.$(".add-agent").value, d.$(".add-name").value]).toEqual(["codex", ""]);
    expect(d.all(".acct-pending").length).toBe(0);   // the popup already said it
    expect(d.posts).toEqual([]);
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("a reload opens the popup again while its login runs, not once it ended", async () => {
  const { root } = fixture();
  const b = buildBoard("fx", "", root) as any;
  for (const [state, popups] of [["waiting_login", 1], ["done", 0]] as const) {
    b.account_adds = [openAdd({ state })];
    const d = await page(b, "", (w) => w.sessionStorage.setItem("b:login", "9"));
    try {
      await wait(200);
      expect(d.all(".login-dlg").length).toBe(popups);
      expect(d.w.sessionStorage.getItem("b:login")).toBe(popups ? "9" : null);
      expect(d.r.errors).toEqual([]);
    } finally { await d.w.happyDOM.close(); }
  }
});

test("Escape over Settings closes the popup only", async () => {
  const { root } = fixture();
  const d = await page(buildBoard("fx", "", root) as any, "#settings/accounts");
  try {
    await d.click(d.$(".acct-pane .acct-relogin"));
    await d.esc();
    expect([d.all(".login-dlg").length, d.all("#settings").length]).toEqual([0, 1]);
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("the route: an unknown or removed account is refused, an open one is 409, an existing name is filed", async () => {
  const { s, root } = fixture();
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port; probe.stop(true);
  const url = `http://127.0.0.1:${port}`;
  const p = Bun.spawn([process.execPath, join(ROOT, "bin/board/board-server.ts"), "127.0.0.1", String(port),
    join(ROOT, "web/board.html"), join(ROOT, "bin/board/board-data.ts"), "fx"], { env: { ...process.env, DS_STATE_ROOT: root }, stdout: "ignore", stderr: "pipe" });
  try {
    for (let i = 0; i < 200; i++) { try { if ((await fetch(url + "/healthz")).ok) break; } catch { /* not up yet */ } await Bun.sleep(20); }
    const post = async (body: Record<string, unknown>) => {
      const res = await fetch(url + "/api/account-add", { method: "POST", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify({ project: "fx", agent: "claude", relogin: true, ...body }) });
      return { status: res.status, error: ((await res.json()) as any).error as string | undefined };
    };
    expect(await post({ name: "nobody" })).toMatchObject({ status: 400, error: expect.stringContaining("no claude account 'nobody'") });
    expect(await post({ name: "gone" })).toMatchObject({ status: 400, error: "claude:gone was removed" });
    expect(await post({ name: "ended", agent: "muse" })).toMatchObject({ status: 400 });
    expect(await post({ name: "ended", host: "side-a" })).toMatchObject({ status: 400, error: expect.stringContaining("leave out host and dir") });
    expect(await post({ name: "ended" })).toMatchObject({ status: 202 });
    expect(await post({ name: "ended" })).toMatchObject({ status: 409, error: expect.stringContaining("already in progress") });
    const rows = s.db.query("SELECT payload FROM requests WHERE kind = 'account-add'").all() as Row[];
    expect(rows.map((x) => JSON.parse(String(x.payload)))).toEqual([{ agent: "claude", name: "ended", project: "fx", relogin: true, by: "board" }]);
  } finally { p.kill(); await p.exited; }
});

// The `login ended` card (capacity/login-card.ts) as the loop raises it, and one for an account that cannot log in here.
function cards(s: Store, account = "ended") {
  const id = `loop-login.card_claude_${account}-k`;
  s.upsert("observed_alerts", { project: "fx", id }, { observed_at: T, doc: JSON.stringify({ id, kind: "login_ended", title: `${account}: login ended`,
    text: `${account}: login ended`, since: new Date(T * 1000).toISOString(), login: { agent: "claude", account }, options: ["Logged in", "Switch it off"] }) });
}
const cardRow = (d: any) => d.$("#needs ~ .qlist .qnote") as any;

test("the login ended card and its window have Log in again, which opens the popup and answers nothing", async () => {
  const { s, root } = fixture();
  cards(s);
  const b = buildBoard("fx", "", root) as any;
  expect(b.needs_you.map((n: any) => n.login)).toEqual([{ agent: "claude", account: "ended" }]);
  const d = await page(b);
  try {
    const btn = () => [...cardRow(d).querySelectorAll("button")].find((x: any) => /Log in again|Continue login/.test(x.textContent)) as any;
    expect(btn().textContent).toBe("Log in again");
    await d.click(btn());
    expect(d.posts).toEqual([["api/account-add", { project: "fx", agent: "claude", name: "ended", relogin: true }]]);
    expect(d.$(".login-dlg .mbox").getAttribute("aria-label")).toBe("Log in again");
    expect(d.all(".modal .tabs").length).toBe(0);   // the press on the card opens no card window
    expect(btn().textContent).toBe("Continue login");
    await d.esc();
    expect(d.all(".login-dlg").length).toBe(0);

    // From the card's window: the popup lies on top, and the window takes no key while it is open.
    await d.click(cardRow(d));
    const inWindow = d.$(".modal .qfoot .acct-relogin");
    expect(inWindow.textContent).toBe("Continue login");
    await d.click(inWindow);
    expect(d.all(".login-dlg").length).toBe(1);
    const box = d.$(".login-dlg .acct-paste input");
    for (const key of ["2", "Enter"]) box.dispatchEvent(new d.w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await wait();
    expect(d.posts.filter((p) => p[0] === "api/answer").length).toBe(0);
    expect(d.posts.length).toBe(1);
    await d.esc();
    expect(d.all(".login-dlg").length).toBe(0);
    expect(d.all(".modal .tabs").length).toBe(1);   // Escape closed the popup only
    expect(d.all(".modal .opt.on").length).toBe(0);

    // With an option picked, Enter on the button presses the button only: the pick is not sent.
    d.doc.body.dispatchEvent(new d.w.KeyboardEvent("keydown", { key: "2", bubbles: true, cancelable: true }));
    await wait();
    expect(d.all(".modal .opt.on").length).toBe(1);
    d.$(".modal .qfoot .acct-relogin").dispatchEvent(new d.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await wait();
    expect(d.posts.filter((p) => p[0] === "api/answer").length).toBe(0);
    // Only Enter stays on the button (the closed popup returns focus there): a number still picks.
    d.$(".modal .qfoot .acct-relogin").dispatchEvent(new d.w.KeyboardEvent("keydown", { key: "1", bubbles: true, cancelable: true }));
    await wait();
    expect(d.$(".modal .opt.on").textContent).toContain("Logged in");
  } finally { await d.w.happyDOM.close(); }
});

test("a card for an account that cannot be logged in here has no button", async () => {
  const { s, root } = fixture();
  cards(s, "fine");   // its row has no button: the login has not ended by the board's account data
  const d = await page(buildBoard("fx", "", root));
  try {
    expect(d.all("#needs ~ .qlist .qnote").length).toBe(1);
    expect([...cardRow(d).querySelectorAll("button")].filter((x: any) => /log in|login/i.test(x.textContent)).length).toBe(0);
    await d.click(cardRow(d));
    expect(d.all(".modal .tabs").length).toBe(1);
    expect(d.all(".modal .acct-relogin").length).toBe(0);
  } finally { await d.w.happyDOM.close(); }
});

// The DOM here moves no focus on Tab and clicks nothing on Enter: play the browser for what the board did not stop.
async function keyboard(d: any) {
  const press = async (key: string, shiftKey = false) => {
    const at = d.doc.activeElement;
    const stopped = !at.dispatchEvent(new d.w.KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
    if (!stopped && key === "Tab") {
      const list = d.all("a[href],button,input,select,textarea,[tabindex]").filter((el: any) => !el.disabled && el.getAttribute("tabindex") !== "-1");
      const i = list.indexOf(at);
      list[(i + (shiftKey ? -1 : 1) + list.length) % list.length]?.focus();
    }
    if (!stopped && key === "Enter" && at.tagName === "BUTTON" && !at.classList.contains("mclose")) at.click();
    await wait();
  };
  const inside = () => !!d.doc.activeElement.closest(".login-dlg");
  // Tab both ways, Enter at each stop; returns how many stops were outside the popup.
  const round = async () => {
    let out = 0;
    for (const shift of [false, true]) for (let k = 0; k < 6; k++) { await press("Tab", shift); out += inside() ? 0 : 1; await press("Enter"); }
    return out;
  };
  return { press, inside, round };
}

test("the login popup holds the keyboard over the card's window, and gives the focus back", async () => {
  const { s, root } = fixture();
  cards(s);
  const b = buildBoard("fx", "", root) as any;
  const d = await page(b);
  try {
    await d.click(cardRow(d));
    const opener = d.$(".modal .qfoot .acct-relogin");
    opener.focus();
    await d.click(opener);
    expect(d.doc.activeElement === d.$(".login-dlg .mbox")).toBe(true);
    const k = await keyboard(d);
    expect(await k.round()).toBe(0);
    expect(d.posts.map((p) => p[0])).toEqual(["api/account-add"]);
    // Focus put behind the popup comes back.
    d.$(".modal .qfoot .acct-relogin").focus();
    expect(k.inside()).toBe(true);
    // The focused button goes away when the login ends: the next Tab is still inside.
    b.account_adds = [openAdd({})];
    await d.refresh();
    d.$(".login-dlg .login-open").focus();
    b.account_adds = [openAdd({ state: "done", url: null, text: "logged in again: ended@example.test" })];
    await d.refresh();
    expect(k.inside()).toBe(true);
    await k.press("Tab");
    expect(k.inside()).toBe(true);
    await d.esc();
    expect(d.all(".login-dlg").length).toBe(0);
    expect(d.doc.activeElement === opener).toBe(true);
    expect(d.posts.length).toBe(1);
  } finally { await d.w.happyDOM.close(); }
}, 30_000);

test("over Settings the popup holds the keyboard: no other row's login starts, and a refresh leaves the code box", async () => {
  const { s, root } = fixture();
  holdLogin(s, { agent: "claude", account: "fine", from: "probe", notice: "Not logged in" }, T);   // a second row to press
  const b = buildBoard("fx", "", root) as any;
  const d = await page(b, "#settings/accounts");
  try {
    expect(d.all(".acct-pane .acct-relogin").length).toBeGreaterThan(1);
    await wait(200);   // Settings puts its search box in focus late in this DOM
    const opener = d.$(".acct-pane .acct-relogin");
    opener.focus();
    await d.click(opener);
    const k = await keyboard(d);
    expect(await k.round()).toBe(0);
    expect(d.posts.length).toBe(1);
    b.account_adds = [openAdd({})];
    await d.refresh();
    const box = d.$(".login-dlg .acct-paste input");
    expect(box.getAttribute("placeholder")).toBe("paste the code");
    box.focus();
    box.value = "half";
    b.account_adds = [openAdd({ why: "that code was refused" })];
    await d.refresh();
    expect(d.doc.activeElement === box).toBe(true);
    expect(box.value).toBe("half");
    await d.esc();
    expect([d.all(".login-dlg").length, d.all("#settings").length]).toEqual([0, 1]);
    expect(d.doc.activeElement === opener).toBe(true);
  } finally { await d.w.happyDOM.close(); }
}, 30_000);
