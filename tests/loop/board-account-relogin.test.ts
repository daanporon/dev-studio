// board-account-relogin.test.ts — way-relogin-board U2: Log in again on the board's account rows. The board is built
// from fixture state (a loop.db with one login-ended account, one healthy one and a disabled login-ended one) and
// mounted: only the ended rows have the button, in the Accounts section and in Settings → Accounts; pressing it
// posts the relogin and scrolls to its progress block, which says "logging in again" and ends "logged in again" or
// with its failure. The real route refuses what cannot be logged in again and files the rest.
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

async function page(b: any, hash = "") {
  const r = await mount(b, false, { "api/limits": { limits: [], groups: [] } });
  const w = r.window, doc = w.document, posts: [string, any][] = [], scrolled: string[] = [];
  w.HTMLElement.prototype.scrollIntoView = function () { scrolled.push((this as any).getAttribute("data-request") ?? ""); };
  w.fetch = async (url: string, init?: any) => {
    if (!init?.body) return { ok: true, status: 200, json: async () => (String(url).startsWith("board.json") ? JSON.parse(JSON.stringify(b)) : { limits: [], groups: [] }), text: async () => "{}" };
    posts.push([String(url), JSON.parse(init.body)]);
    return { ok: true, status: 200, json: async () => ({ ok: true, id: 9 }), text: async () => "{}" };
  };
  const refresh = async () => { for (const s of w.__streams) s.onmessage?.({ data: '{"kind":"zz"}' }); await wait(800); };
  const accounts = async () => { const d = doc.getElementById("accounts") as any; d.open = true; d.dispatchEvent(new w.Event("toggle")); await wait(); return d; };
  if (hash) { w.location.hash = hash; for (let k = 0; k < 80 && !doc.querySelector(".acct-pane"); k++) await wait(25); }
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  return { r, w, doc, posts, scrolled, refresh, accounts, click };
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
    // The block of the filed request comes with a later board read, and is scrolled into view.
    b.account_adds = [openAdd()];
    await d.refresh();
    expect(d.scrolled).toContain("9");

    d.w.location.hash = "#settings/accounts";
    for (let k = 0; k < 80 && !d.doc.querySelector(".acct-pane"); k++) await wait(25);
    const table = [...d.doc.querySelectorAll(".acct-pane .trow:not(.thead)")] as any[];
    expect(table.map(label)).toContain("fine@example.test");
    expect(withButton(table)).toEqual(["ended@example.test", "parked@example.test"]);   // a disabled one too
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("an open relogin shows its link and paste box; the button reads logging in… and only scrolls there", async () => {
  const { s, root } = fixture();
  s.requestAny("account-add", { agent: "claude", name: "ended", project: "fx", relogin: true }, { project: "fx", by: "board" });
  s.db.run("UPDATE requests SET result = ? WHERE kind = 'account-add'", [JSON.stringify({ state: "waiting_login", flow: "paste", url: "https://example.test/login" })]);
  const b = buildBoard("fx", "", root) as any;
  expect(b.account_adds).toEqual([expect.objectContaining({ name: "ended", relogin: true, label: "ended@example.test" })]);
  const id = String(b.account_adds[0].id);
  const d = await page(b, "#settings/accounts");
  try {
    for (const box of [d.doc.querySelector(".acct-pane"), await d.accounts()] as any[]) {
      const block = box.querySelector(".acct-pending");
      expect(block.querySelector(".al .t").textContent).toBe("ended@example.test");
      expect(block.querySelector(".al .bdg").textContent).toBe("logging in again");
      expect(block.querySelector("a").getAttribute("href")).toBe("https://example.test/login");
      expect(block.querySelector(".acct-paste input")).not.toBeNull();
      const btn = box.querySelector(".acct-relogin");
      expect(btn.textContent).toBe("logging in…");
      d.scrolled.length = 0;
      await d.click(btn);
      expect(d.scrolled).toEqual([id]);
    }
    expect(d.posts).toEqual([]);
    expect(d.r.errors).toEqual([]);
  } finally { await d.w.happyDOM.close(); }
});

test("a done relogin says logged in again; a failed one keeps its text and the button for a new try", async () => {
  const { root } = fixture();
  const b = buildBoard("fx", "", root) as any;
  b.account_adds = [
    openAdd({ id: 11, state: "done", url: null, text: "logged in again: ended@example.test" }),
    openAdd({ id: 10, state: "failed", url: null, error: "a different login, not ended@example.test's" }),
  ];
  const d = await page(b, "#settings/accounts");
  try {
    const blocks = [...d.doc.querySelectorAll(".acct-pane .acct-pending")] as any[];
    expect(blocks.map((x) => x.querySelector(".al .bdg").textContent)).toEqual(["logged in again", "failed"]);
    expect(blocks[1].textContent).toContain("a different login");
    expect(blocks.map((x) => x.textContent).join()).not.toContain("added");
    const btn = d.doc.querySelector(".acct-pane .acct-relogin") as any;
    expect(btn.textContent).toBe("Log in again");
    await d.click(btn);
    expect(d.posts.length).toBe(1);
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
