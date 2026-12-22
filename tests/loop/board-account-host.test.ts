// board-account-host.test.ts — side-loop-host U20 (issue #127): the board's Add account takes a host. The board is
// built from fixture state (a loop.db with one online and one offline accepted host and an add open on the online
// one) and mounted: the dialog lists main and the hosts (an offline one disabled), a picked host hides the folder box
// and is posted; the open add shows where it logs in. The real route refuses a host whose link is down and a host
// with a folder, and files the add with its host.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nameProblem } from "../../bin/lib/account-folder.ts";
import { buildBoard, loginOffer } from "../../bin/board/board-data.ts";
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
  const root = mkdtempSync(join(tmpdir(), "zzboardaccthost-"));
  temps.push(root);
  const s = open(root);
  stores.push(s);
  s.upsert("projects", { label: "fx" }, { studio_wt: "wt-studio", observed_at: T });
  const host = (name: string, down: boolean) => s.db.run(
    "INSERT INTO hosts (name, status, public_key, fingerprint, seats, requested_at, accepted_at, last_seen_at, unreachable_since) VALUES (?, 'accepted', 'a2V5', 'aaaa', 2, ?, ?, ?, ?)",
    [name, T, T, T, down ? T : null]);
  host("side-a", false);
  host("side-b", true);
  s.db.run("INSERT INTO hosts (name, status, public_key, fingerprint, seats, requested_at) VALUES ('side-c', 'pending', 'a2V5', 'cccc', 1, ?)", [T]);
  s.requestAny("account-add", { agent: "claude", name: "realp", project: "fx", host: "side-a" }, { project: "fx", by: "cli" });
  s.db.run("UPDATE requests SET result = ? WHERE kind = 'account-add'", [JSON.stringify({ state: "waiting_login", flow: "paste", url: "https://example.test/login" })]);
  return { s, root };
}

const texts = (el: any, sel: string) => [...el.querySelectorAll(sel)].map((n: any) => n.textContent.trim());

test("Add account: main and the accepted hosts, an offline one disabled; a picked host hides the folder and is posted", async () => {
  const { root } = fixture();
  const b = buildBoard("fx", "", root) as any;
  expect(b.account_hosts).toEqual([{ name: "side-a", online: true }, { name: "side-b", online: false }]);
  expect(b.account_adds).toEqual([expect.objectContaining({ name: "realp", host: "side-a", state: "waiting_login" })]);

  const r = await mount(b, false, { "api/limits": { limits: [], groups: [] } });
  const w = r.window, doc = w.document, posts: [string, any][] = [];
  try {
    w.fetch = async (url: string, init?: any) => {
      if (!init?.body) return { ok: true, status: 200, json: async () => (String(url).startsWith("board.json") ? b : { limits: [], groups: [] }), text: async () => "{}" };
      posts.push([String(url), JSON.parse(init.body)]);
      return { ok: true, status: 202, json: async () => ({ ok: true, id: 9 }), text: async () => "{}" };
    };
    const wait = (ms = 30) => new Promise((x) => setTimeout(x, ms));
    w.location.hash = "#settings/accounts";
    for (let k = 0; k < 80 && !doc.querySelector(".acct-pane"); k++) await wait(25);
    // The open add says where it logs in.
    expect(texts(doc.querySelector(".acct-pane"), ".bdg.where")).toContain("on side-a");

    const opener = doc.querySelector(".acct-add") as any;
    opener.focus();
    opener.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await wait();
    const dlg = doc.querySelector(".acct-dlg form") as any;
    expect(doc.activeElement === dlg).toBe(true);   // the form's box, not a text box
    for (const el of dlg.querySelectorAll("select,input,button,select,input,button,input,select,input")) el.focus();
    opener.focus();   // focus put behind the form comes back
    expect(dlg.contains(doc.activeElement)).toBe(true);
    const sel = dlg.querySelector(".add-host");
    expect(texts(sel, "option")).toEqual(["main", "side-a", "side-b (offline)"]);
    expect([...sel.querySelectorAll("option")].map((o: any) => o.disabled)).toEqual([false, false, true]);
    expect(dlg.querySelector(".add-dir")).not.toBeNull();   // main: the folder box is there

    sel.value = "side-a";
    sel.dispatchEvent(new w.Event("change", { bubbles: true }));
    await wait();
    expect(dlg.querySelector(".add-dir")).toBeNull();
    const name = dlg.querySelector(".add-name");
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value")!.set!.call(name, "work");
    name.dispatchEvent(new w.Event("input", { bubbles: true }));
    await wait();
    dlg.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
    await wait();
    expect(posts).toEqual([["api/account-add", { project: "fx", agent: "claude", name: "work", host: "side-a" }]]);
    // The form hands over to the login popup, which holds the focus and gives it back to Add account.
    expect(doc.activeElement === doc.querySelector(".login-dlg .mbox")).toBe(true);
    doc.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await wait();
    expect(doc.querySelectorAll(".login-dlg").length).toBe(0);
    expect(doc.activeElement === opener).toBe(true);
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

test("Add account with no accepted host shows no host choice", async () => {
  const { s, root } = fixture();
  s.db.run("DELETE FROM hosts");
  const b = buildBoard("fx", "", root) as any;
  expect(b.account_hosts).toEqual([]);
  const r = await mount(b, false, { "api/limits": { limits: [], groups: [] } });
  const w = r.window, doc = w.document;
  try {
    const wait = (ms = 30) => new Promise((x) => setTimeout(x, ms));
    w.location.hash = "#settings/accounts";
    for (let k = 0; k < 80 && !doc.querySelector(".acct-pane"); k++) await wait(25);
    doc.querySelector(".acct-add").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await wait();
    expect(doc.querySelector(".acct-dlg .add-host")).toBeNull();
    expect(doc.querySelector(".acct-dlg .add-dir")).not.toBeNull();
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

test("the route: a host whose link is down, an unknown host and a host with a folder are refused; an online host is filed", async () => {
  const { s, root } = fixture();
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port; probe.stop(true);
  const url = `http://127.0.0.1:${port}`;
  const p = Bun.spawn([process.execPath, join(ROOT, "bin/board/board-server.ts"), "127.0.0.1", String(port),
    join(ROOT, "web/board.html"), join(ROOT, "bin/board/board-data.ts"), "fx"], { env: { ...process.env, DS_STATE_ROOT: root }, stdout: "ignore", stderr: "pipe" });
  try {
    for (let i = 0; i < 200; i++) { try { if ((await fetch(url + "/healthz")).ok) break; } catch { /* not up yet */ } await Bun.sleep(20); }
    const post = async (body: unknown) => {
      const res = await fetch(url + "/api/account-add", { method: "POST", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, error: ((await res.json()) as any).error as string | undefined };
    };
    expect(await post({ project: "fx", agent: "claude", name: "two", host: "side-b" })).toEqual({ status: 409, error: "host side-b is not online: add it once its link is up" });
    expect(await post({ project: "fx", agent: "claude", name: "two", host: "side-c" })).toEqual({ status: 409, error: "no accepted host 'side-c'" });
    expect(await post({ project: "fx", agent: "claude", name: "two", host: "side-a", dir: "/tmp" })).toMatchObject({ status: 400, error: expect.stringContaining("leave it out to log in on side-a") });
    expect(await post({ project: "fx", agent: "claude", name: "two", host: "side-a" })).toMatchObject({ status: 202 });
    const rows = s.db.query("SELECT payload FROM requests WHERE kind = 'account-add' ORDER BY id").all() as Row[];
    expect(rows.map((x) => JSON.parse(String(x.payload)))).toEqual([
      expect.objectContaining({ name: "realp", host: "side-a" }),
      expect.objectContaining({ name: "two", host: "side-a", by: "board" }),
    ]);
  } finally { p.kill(); await p.exited; }
});

// Log in on <host>, from an account's row: the offer list, the route's refusals and the button.
function offerFixture(o: { hosts?: ("side-a" | "side-b")[] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "zzboardaccthost-"));
  temps.push(root);
  const s = open(root);
  stores.push(s);
  s.upsert("projects", { label: "fx" }, { studio_wt: "wt-studio", observed_at: T });
  for (const name of o.hosts ?? ["side-a", "side-b"]) s.db.run(
    "INSERT INTO hosts (name, status, public_key, fingerprint, seats, requested_at, accepted_at, last_seen_at, unreachable_since) VALUES (?, 'accepted', 'a2V5', 'aaaa', 2, ?, ?, ?, ?)",
    [name, T, T, T, name === "side-b" ? T : null]);
  const acct = (agent: string, account: string, login: string | null) => {
    const dir = join(root, "folders", agent, account);
    mkdirSync(dir, { recursive: true });
    s.upsert("accounts", { agent, account }, { label: account, config_dir: dir, source: "ds", login_id: login, observed_at: T });
  };
  const linked = (account: string, host: string) => s.db.run("INSERT INTO account_folders (agent, account, host, dir) VALUES ('claude', ?, ?, ?)", [account, host, `/side/${account}`]);
  acct("claude", "has-a", "login-1"); linked("has-a", "side-a");
  acct("claude", "lacks", "login-2");
  acct("claude", "has-both", "login-3"); linked("has-both", "side-a"); linked("has-both", "side-b");
  acct("claude", "twin-one", "login-4");
  acct("claude", "twin-two", "login-4");
  acct("claude", "scanned", "login-5");
  s.db.run("INSERT INTO observed_account_folders (host, dir, agent, login_id, logged_in, observed_at) VALUES ('side-a', 'side-a::/side/x', 'claude', 'login-5', 1, ?)", [T]);
  acct("claude", "unknown", null);
  acct("codex", "cx", "login-6");
  acct("muse", "mu", "login-7");
  return { s, root };
}
const offers = (root: string) => Object.fromEntries((buildBoard("fx", "", root) as any).accounts
  .map((a: any) => [a.account, a.login_hosts.map((h: any) => h.name + (h.online ? "" : " off"))]));

test("the offer list: the accepted hosts a Claude row's known login is not on, an offline one marked", () => {
  const { root } = offerFixture();
  const got = offers(root);
  expect(got["has-a"]).toEqual(["side-b off"]);
  expect(got.lacks).toEqual(["side-a", "side-b off"]);
  expect(got["has-both"]).toEqual([]);
  expect(got.scanned).toEqual(["side-b off"]);
  expect(got.unknown).toEqual([]);
  expect(got.cx).toEqual([]);
  expect(got.mu).toEqual([]);
  // Two rows of one login: one row offers, the one the other is shown in.
  expect([got["twin-one"], got["twin-two"]].filter((x) => x.length)).toEqual([["side-a", "side-b off"]]);
  expect(loginOffer("claude", "lacks", root)).toEqual([{ name: "side-a", online: true }, { name: "side-b", online: false }]);
  expect(loginOffer("codex", "cx", root)).toEqual([]);
});

test("the offer list: a login linked to a twin row counts for the row that shows it", () => {
  const { s, root } = offerFixture();
  s.db.run("INSERT INTO account_folders (agent, account, host, dir) VALUES ('claude', 'twin-two', 'side-a', '/side/twin')");
  const rows = (buildBoard("fx", "", root) as any).accounts.filter((a: any) => a.account.startsWith("twin") && !a.merged_into);
  expect(rows).toHaveLength(1);
  expect(rows[0].hosts).toContain("side-a");
  expect(rows[0].login_hosts).toEqual([{ name: "side-b", online: false }]);
});

test("the offer list is empty with no side host", () => {
  const { root } = offerFixture({ hosts: [] });
  expect(Object.values(offers(root)).every((x: any) => x.length === 0)).toBe(true);
});

test("the route: an account's login gets a made name; what the row does not offer and a second open login are refused", async () => {
  const { s, root } = offerFixture();
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port; probe.stop(true);
  const url = `http://127.0.0.1:${port}`;
  const p = Bun.spawn([process.execPath, join(ROOT, "bin/board/board-server.ts"), "127.0.0.1", String(port),
    join(ROOT, "web/board.html"), join(ROOT, "bin/board/board-data.ts"), "fx"], { env: { ...process.env, DS_STATE_ROOT: root }, stdout: "ignore", stderr: "pipe" });
  try {
    for (let i = 0; i < 200; i++) { try { if ((await fetch(url + "/healthz")).ok) break; } catch { /* not up yet */ } await Bun.sleep(20); }
    const post = async (body: object) => {
      const res = await fetch(url + "/api/account-add", { method: "POST", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify({ project: "fx", agent: "claude", ...body }) });
      return { status: res.status, error: ((await res.json()) as any).error as string | undefined };
    };
    const no = (account: string, agent = "claude") => ({ status: 409, error: `${agent}:${account} cannot be logged in on side-a: it has a login there already, or its row does not offer it` });
    expect(await post({ account: "has-a", host: "side-a" })).toEqual(no("has-a"));
    expect(await post({ account: "scanned", host: "side-a" })).toEqual(no("scanned"));
    expect(await post({ account: "unknown", host: "side-a" })).toEqual(no("unknown"));
    expect(await post({ account: "nobody", host: "side-a" })).toEqual(no("nobody"));
    expect(await post({ agent: "codex", account: "cx", host: "side-a" })).toEqual(no("cx", "codex"));
    expect(await post({ agent: "muse", account: "mu", host: "side-a" })).toMatchObject({ status: 400 });
    expect(await post({ account: "lacks", host: "side-b" })).toEqual({ status: 409, error: "host side-b is not online: add it once its link is up" });
    expect(await post({ account: "lacks" })).toMatchObject({ status: 400, error: expect.stringContaining("only for a login on a side host") });
    expect(await post({ account: "lacks", host: "side-a", relogin: true })).toMatchObject({ status: 400 });
    expect(await post({ account: "lacks", host: "side-a", dir: "/tmp" })).toMatchObject({ status: 400 });
    expect(s.db.query("SELECT COUNT(*) AS n FROM requests WHERE kind = 'account-add'").get()).toEqual({ n: 0 });

    expect(await post({ account: "lacks", host: "side-a" })).toMatchObject({ status: 202 });
    expect(await post({ account: "lacks", host: "side-a" })).toMatchObject({ status: 409, error: expect.stringContaining("already in progress") });
    s.db.run("UPDATE requests SET done_at = ? WHERE kind = 'account-add'", [T]);
    expect(await post({ account: "lacks", host: "side-a" })).toMatchObject({ status: 202 });
    const rows = (s.db.query("SELECT payload FROM requests WHERE kind = 'account-add' ORDER BY id").all() as Row[]).map((x) => JSON.parse(String(x.payload)));
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r).toMatchObject({ agent: "claude", account: "lacks", host: "side-a", by: "board" });
      expect(nameProblem(r.name, [])).toBeNull();
      expect(r.name).toStartWith("lacks-");
    }
    expect(rows[0].name).not.toBe(rows[1].name);
  } finally { p.kill(); await p.exited; }
});

test("the row's button: one host by name, offline as text, several as a list, an open and a just-ended login", async () => {
  const { s, root } = offerFixture();
  const b = buildBoard("fx", "", root) as any;
  const r = await mount(b, false, { "api/limits": { limits: [], groups: [] } });
  const w = r.window, doc = w.document, posts: [string, any][] = [];
  const wait = (ms = 30) => new Promise((x) => setTimeout(x, ms));
  const row = (name: string) => [...doc.querySelectorAll(".acct-list .trow")].find((n: any) => n.querySelector('[data-l="Account"] .t')?.textContent === name) as any;
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  try {
    w.fetch = async (url: string, init?: any) => {
      if (!init?.body) return { ok: true, status: 200, json: async () => (String(url).startsWith("board.json") ? b : { limits: [], groups: [] }), text: async () => "{}" };
      posts.push([String(url), JSON.parse(init.body)]);
      return { ok: true, status: 202, json: async () => ({ ok: true, id: 9 }), text: async () => "{}" };
    };
    w.location.hash = "#settings/accounts";
    for (let k = 0; k < 80 && !doc.querySelector(".acct-pane"); k++) await wait(25);

    expect(row("has-both").querySelectorAll(".acct-side").length).toBe(0);
    const off = row("has-a").querySelector(".acct-side-login");
    expect(off.textContent).toBe("Log in on side-b");
    expect(off.disabled).toBe(true);
    expect(row("has-a").querySelector(".acct-side .lu").textContent).toBe("side-b is offline");

    const many = row("lacks").querySelector(".acct-side-login");
    expect(many.textContent).toBe("Log in on…");
    expect(row("lacks").querySelector(".acct-side .lu").textContent).toBe("side-b is offline");
    expect(row("lacks").querySelectorAll(".acct-side-host").length).toBe(0);
    await click(many);
    const items = [...row("lacks").querySelectorAll(".acct-side-host")] as any[];
    expect(items.map((x) => [x.textContent, x.disabled])).toEqual([["side-a", false], ["side-b · offline", true]]);
    await click(items[0]);
    expect(posts).toEqual([["api/account-add", { project: "fx", agent: "claude", account: "lacks", host: "side-a" }]]);
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }

  const id = Number(s.requestAny("account-add", { agent: "claude", name: "lacks-1", project: "fx", account: "lacks", host: "side-a" }, { project: "fx", by: "board" }).row.id);
  const render = async () => {
    const nb = buildBoard("fx", "", root) as any;
    const m = await mount(nb, false, { "api/limits": { limits: [], groups: [] } });
    const d = m.window.document;
    m.window.location.hash = "#settings/accounts";
    for (let k = 0; k < 80 && !d.querySelector(".acct-pane"); k++) await wait(25);
    const cell = [...d.querySelectorAll(".acct-list .trow")].find((n: any) => n.querySelector('[data-l="Account"] .t')?.textContent === "lacks") as any;
    const btn = cell.querySelector(".acct-side-login");
    const out = { text: btn.textContent, disabled: btn.disabled, block: d.querySelector(`.acct-pending[data-request="${id}"] .al`)?.textContent ?? "" };
    await m.window.happyDOM.close();
    return out;
  };
  // Several hosts: the closed button says a login is open. Then one online host, named by the button itself.
  expect(await render()).toMatchObject({ text: "Continue login", disabled: false });
  s.db.run("DELETE FROM hosts WHERE name = 'side-b'");
  expect(await render()).toMatchObject({ text: "Continue login", disabled: false, block: expect.stringContaining("lacks") });
  s.db.run("UPDATE requests SET done_at = ?, result = ? WHERE id = ?", [T, JSON.stringify({ ok: true, state: "done" }), id]);
  expect(await render()).toMatchObject({ text: "logged in, updating…", disabled: true });
  s.db.run("UPDATE requests SET result = ? WHERE id = ?", [JSON.stringify({ ok: false, state: "failed", error: "nope" }), id]);
  expect(await render()).toMatchObject({ text: "Log in on side-a", disabled: false });
}, 30_000);
