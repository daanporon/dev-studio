// board-studio-menu.test.ts — Studio menu U2 on the board server: POST api/request {action: "studio-restart", mode},
// "studio-restart-cancel" and "studio-reload", over a temp loop.db with a running Studio; and the menu in the full-screen
// Studio chat (the small chat panel has none).
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { open } from "../../bin/loop/core/store.ts";
import { MOVE, RESTART_APPROVED, restartWish } from "../../bin/loop/squad/studio.ts";
import { buildBoard } from "../../bin/board/board-data.ts";
import { mount, until } from "./board-mount";

const REPO = join(import.meta.dir, "..", "..");
const NOW = Math.floor(Date.now() / 1000);
const roots: string[] = [];
const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function setup() {
  for (const k of Object.keys(process.env)) if (/^(DS_|ORCA_)/.test(k)) delete process.env[k];
  const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); roots.push(d); return d; };
  const root = tmp("boardmenu-"), conv = tmp("boardmenu-conv-");
  cpSync(join(REPO, "conventions"), conv, { recursive: true });
  const s = open(root);
  importConfig(s, root, conv);
  const project = (label: string, running = true) => {
    mkdirSync(join(root, label, "squads"), { recursive: true });
    const wt = `repo-${label}::${tmp("boardmenu-wt-")}`;
    s.upsert("projects", { label }, { studio_wt: wt, doc: "{}", observed_at: NOW });
    if (!running) return wt;
    s.upsert("observed_terminals", { project: label, handle: "term_" + label }, { wt, title: "claude", doc: JSON.stringify({ identity: "claude" }), gone_at: null, observed_at: NOW });
    s.upsert("members", { project: label, squad: "_studio", wt }, { role: "studio", suffix: "", handle: "term_" + label, agent: "claude", observed_at: NOW, updated_at: NOW });
    s.upsert("members", { project: label, squad: "sq", wt: wt + "-lead" }, { role: "lead", suffix: "", agent: "claude", observed_at: NOW, updated_at: NOW });
    return wt;
  };
  const reloads = () => s.db.query("SELECT project, squad FROM members WHERE reload_at IS NOT NULL ORDER BY project, squad").all().map((r: any) => `${r.project}/${r.squad}`);
  const wish = (label: string) => s.get("episodes", { project: label, subject: MOVE, kind: RESTART_APPROVED });
  return { root, s, project, reloads, wish };
}

async function withServer(root: string, args: string[], run: (press: (body: any) => Promise<[number, string]>) => Promise<void>) {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port; probe.stop(true);
  const url = `http://127.0.0.1:${port}`;
  const server = Bun.spawn([process.execPath, join(REPO, "bin/board/board-server.ts"), "127.0.0.1", String(port),
    join(REPO, "web/board.html"), join(REPO, "bin/board/board-data.ts"), ...args], { env: { ...process.env, DS_STATE_ROOT: root }, stdout: "ignore", stderr: "pipe" });
  try {
    for (let i = 0; i < 200; i++) { try { if ((await fetch(url + "/healthz")).ok) break; } catch {} await Bun.sleep(20); }
    await run(async (body) => {
      const r = await fetch(url + "/api/request", { method: "POST", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return [r.status, String(((await r.json()) as any).error ?? "")];
    });
  } finally { server.kill(); await server.exited; }
}

test("studio-restart: idle files one wish, a second idle press is refused, now upgrades it, then Cancel is refused", async () => {
  const f = setup();
  f.project("p");
  await withServer(f.root, ["p"], async (press) => {
    const restart = (mode: any, project = "p") => press({ project, action: "studio-restart", mode, source: "chat" });
    expect((await restart("soon"))[0]).toBe(400);
    expect(f.wish("p")).toBeNull();
    expect(await restart("idle")).toEqual([202, ""]);
    expect(restartWish(f.s, "p")).toMatchObject({ handle: "term_p", mode: "idle", source: "chat" });
    expect((buildBoard("p", "", f.root) as any).studio[0].restart).toEqual({ mode: "idle", waiting: true });
    expect(await restart("idle")).toEqual([409, "a restart is already waiting for the Studio to be idle"]);
    expect(await restart("now")).toEqual([202, ""]);
    expect(restartWish(f.s, "p")).toMatchObject({ mode: "now" });
    expect((buildBoard("p", "", f.root) as any).studio[0].restart).toEqual({ mode: "now", waiting: false });
    expect(await restart("now")).toEqual([409, "the Studio is already restarting"]);
    expect(await press({ project: "p", action: "studio-restart-cancel" })).toEqual([409, "the restart is already under way"]);
  });
});

test("studio-restart-cancel: ends a waiting restart; with none waiting it is refused; a Studio that is down cannot be restarted", async () => {
  const f = setup();
  f.project("p");
  f.project("down", false);
  await withServer(f.root, [], async (press) => {
    expect(await press({ project: "p", action: "studio-restart-cancel" })).toEqual([409, "no restart is waiting"]);
    expect(await press({ project: "p", action: "studio-restart", mode: "idle" })).toEqual([202, ""]);
    expect(await press({ project: "p", action: "studio-restart-cancel" })).toEqual([202, ""]);
    expect(f.wish("p")).toMatchObject({ state: "cancelled" });
    expect((buildBoard("p", "", f.root) as any).studio[0].restart).toBeNull();
    expect(await press({ project: "down", action: "studio-restart", mode: "now" })).toEqual([409, "the Studio is not running"]);
    expect(f.wish("down")).toBeNull();
    expect((await press({ project: "nobody", action: "studio-restart", mode: "now" }))[0]).toBe(404);
  });
});

test("after a restart's move the Studio stays starting and restarting until a listing has seen its new terminal; after a first start it is only starting", () => {
  const f = setup();
  const wt = f.project("p", false);
  f.s.upsert("members", { project: "p", squad: "_studio", wt }, { role: "studio", suffix: "", handle: "term_new", agent: "claude", observed_at: NOW, updated_at: NOW });
  const studio = () => { const e = (buildBoard("p", "", f.root) as any).studio[0]; return { state: e.state, restart: e.restart }; };
  f.s.event("studio_moved", { project: "p", squad: "_studio", member: wt, payload: { handle: "term_new", why: "restart" } });
  expect(studio()).toEqual({ state: "starting", restart: { mode: "now", waiting: false } });
  f.s.event("studio_moved", { project: "p", squad: "_studio", member: wt, payload: { handle: "term_new", why: "start" } });
  expect(studio()).toEqual({ state: "starting", restart: null });
  f.s.event("studio_moved", { project: "p", squad: "_studio", member: wt, payload: { handle: "term_new", why: "restart" } });
  f.s.upsert("observed_terminals", { project: "p", handle: "term_new" }, { wt, title: "claude", doc: JSON.stringify({ identity: "claude" }), gone_at: null, observed_at: NOW });
  expect(studio()).toEqual({ state: "running", restart: null });
});

test("studio-reload: one reload wish on the Studio alone, none on its squads; a second press waits on the loop", async () => {
  const f = setup();
  f.project("p");
  f.project("down", false);
  await withServer(f.root, ["p"], async (press) => {
    expect(await press({ project: "p", action: "studio-reload" })).toEqual([202, ""]);
    expect(f.reloads()).toEqual(["p/_studio"]);
    expect((await press({ project: "p", action: "studio-reload" }))[0]).toBe(409);
    expect(f.reloads()).toEqual(["p/_studio"]);
  });
  await withServer(f.root, ["down"], async (press) => {
    expect(await press({ project: "down", action: "studio-reload" })).toEqual([409, "the Studio is not running"]);
  });
});

test("the Studio actions are refused on a board limited to one topic or to another project", async () => {
  const f = setup();
  f.project("p");
  f.project("q");
  await withServer(f.root, ["p", "--topic", "sq"], async (press) => {
    for (const action of ["studio-restart", "studio-restart-cancel", "studio-reload"]) expect((await press({ project: "p", action, mode: "now" }))[0]).toBe(403);
  });
  await withServer(f.root, ["p"], async (press) => {
    expect((await press({ project: "q", action: "studio-restart", mode: "now" }))[0]).toBe(403);
  });
  expect(f.wish("p")).toBeNull();
  expect(f.wish("q")).toBeNull();
  expect(f.reloads()).toEqual([]);
});

// The full-screen Studio chat has the Studio menu in its header; the small panel has none. A restart keeps the chat open.
const empty = JSON.parse(readFileSync(join(REPO, "tests/fixtures/board-empty.json"), "utf8"));
const entry = (over: any = {}) => ({ label: "fixture", wt: "wt-s", handle: "term_s", adopted: true, state: "running", others: [], unread: 0, reply_due: 0, working: false, reply_at: null, restart: null, ...over });
const chat = { agent: "claude", source: "transcript", working: false, updated_at: 1, turns: [{ role: "assistant", text: "hi", at: 1 }], sends: [], crew: [] };

async function studioChat(st: any, full: boolean) {
  const b = { ...empty, project: "fixture", studio: [st] };
  const posted: any[] = [];
  const r = await mount(b, false, { "api/chat?project=fixture&topic=_studio&wt=wt-s": chat }, (w) => { w.localStorage.setItem("chat:full", JSON.stringify(full)); });
  const w = r.window, doc = w.document;
  const delayed = w.fetch;
  w.fetch = async (url: any, o?: any) => (String(url) === "api/request" ? (posted.push(JSON.parse(o.body)), { ok: true, status: 202, json: async () => ({ ok: true }) }) : delayed(url));
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await Bun.sleep(40); };
  await click(await until(() => r.root.querySelector(".studio-bot")));
  await click(await until(() => r.root.querySelector(".studio-chat")));
  await until(() => doc.querySelector(".chat-turn"));
  return { r, w, doc, posted, click, menus: () => doc.querySelectorAll(".chat-modal .chat-acts .acts-btn").length };
}

test("the full-screen Studio chat has the Studio menu; the small panel has none", async () => {
  const small = await studioChat(entry(), false);
  try { expect(small.menus()).toBe(0); } finally { await small.w.happyDOM.close(); }
  const t = await studioChat(entry(), true);
  try {
    expect(t.menus()).toBe(1);
    await t.click(t.doc.querySelector(".chat-modal .chat-acts .acts-btn"));
    const items = [...t.doc.querySelectorAll(".chat-modal .chat-acts .amenu button")].map((b: any) => b.textContent.trim());
    expect(items).toEqual(["Reload instructions", "Restart Studio…"]);
    await t.click([...t.doc.querySelectorAll(".chat-modal .chat-acts .amenu button")].find((b: any) => b.textContent.trim() === "Reload instructions"));
    expect(t.posted).toEqual([{ project: "fixture", action: "studio-reload" }]);
  } finally { await t.w.happyDOM.close(); }
});

test("a waiting restart offers Restart now and Cancel restart in the chat's menu; Restart now posts mode now from the chat", async () => {
  const t = await studioChat(entry({ restart: { mode: "idle", waiting: true } }), true);
  try {
    await t.click(t.doc.querySelector(".chat-modal .chat-acts .acts-btn"));
    const buttons = () => [...t.doc.querySelectorAll(".chat-modal .chat-acts .amenu button")] as any[];
    expect(buttons().map((b) => b.textContent.trim())).toEqual(["Reload instructions", "Restart now", "Cancel restart"]);
    await t.click(buttons().find((b) => b.textContent.trim() === "Restart now"));
    expect(t.posted).toEqual([{ project: "fixture", action: "studio-restart", mode: "now", source: "chat" }]);
  } finally { await t.w.happyDOM.close(); }
});

test("the chat stays open while the Studio restarts and says so, with no Start Studio button", async () => {
  const t = await studioChat(entry({ restart: { mode: "now", waiting: false } }), true);
  try {
    expect(t.doc.querySelectorAll(".chat-modal").length).toBe(1);
    expect(t.doc.querySelectorAll(".chat-modal .studio-start").length).toBe(0);
  } finally { await t.w.happyDOM.close(); }
});
