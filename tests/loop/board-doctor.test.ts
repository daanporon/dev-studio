// board-doctor.test.ts — ds-doctor U13: the board's `doctor` data (each host's newest stored doctor block, read only)
// and POST api/host {action: "doctor"} (Check now: one all-hosts request, joined while it is unanswered and recent).
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { open } from "../../bin/loop/core/store.ts";
import { buildBoard } from "../../bin/board/board-data.ts";
import { accept, requestJoin } from "../../bin/link/host-keys.ts";

import { mount, PAGE_LAG, until } from "./board-mount";
const empty = JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures/board-empty.json"), "utf8"));
const REPO = join(import.meta.dir, "..", "..");
const NOW = Math.floor(Date.now() / 1000);
const roots: string[] = [];
const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
const newKey = () => generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).toString("base64");

function setup() {
  for (const k of Object.keys(process.env)) if (/^(DS_|ORCA_)/.test(k)) delete process.env[k];
  const root = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "boarddoc-")); roots.push(root);
  const conv = mkdtempSync(join(tmpdir(), "boarddoc-conv-")); roots.push(conv);
  cpSync(join(REPO, "conventions"), conv, { recursive: true });
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  const s = open(root);
  importConfig(s, root, conv);
  s.upsert("projects", { label: "p" }, { observed_at: NOW });
  const side = (name: string) => { requestJoin(s, { name, public_key: newKey() }, NOW - 600); accept(s, name, { seats: 2 }, NOW - 500); };
  const check = (status: string, name = "disk") => ({ check: name, status, detail: `${name} ${status}`, fix: status === "pass" ? "" : `fix ${name}` });
  // An answered doctor request: filed and done `ago` seconds back; `host` makes it a one-host run.
  const answer = (hosts: any[] | null, o: { ago?: number; host?: string; result?: unknown } = {}) => {
    const at = NOW - (o.ago ?? 0);
    s.db.run("INSERT INTO requests (kind, payload, requested_by, created_at, done_at, result) VALUES ('doctor', ?, 'ds', ?, ?, ?)",
      [JSON.stringify(o.host ? { by: "ds", host: o.host } : { by: "ds" }), at - 2, at, JSON.stringify(o.result ?? { ok: true, hosts })]);
  };
  const ask = (ago: number) => s.db.run("INSERT INTO requests (kind, payload, requested_by, created_at) VALUES ('doctor', '{\"by\":\"ds\"}', 'ds', ?)", [NOW - ago]);
  const doc = () => (buildBoard("p", "", root) as any).doctor;
  return { root, s, side, check, answer, ask, doc };
}
const hostOf = (d: any, n: string) => d.hosts.find((h: any) => h.host === n);

test("with no doctor run the board lists main as not checked", () => {
  const f = setup();
  const d = f.doc();
  expect(d.hosts).toEqual([{ host: "main", checks: [], age_s: null, request: null, failed: null }]);
  expect(d.open).toBeNull();
  expect(d.stuck).toBeNull();
});

test("the newest block per host wins; a --host local run updates only local", () => {
  const f = setup();
  f.side("mac");
  f.answer([{ host: "local", checks: [f.check("pass")] }, { host: "mac", checks: [f.check("fail")] }], { ago: 600 });
  f.answer([{ host: "local", checks: [f.check("warn")] }], { ago: 30, host: "local" });
  const d = f.doc();
  expect(hostOf(d, "main").checks.map((c: any) => c.status)).toEqual(["warn"]);
  expect(hostOf(d, "main").age_s).toBeGreaterThanOrEqual(30);
  expect(hostOf(d, "main").age_s).toBeLessThan(40);
  expect(hostOf(d, "mac").checks.map((c: any) => c.status)).toEqual(["fail"]);
  expect(hostOf(d, "mac").age_s).toBeGreaterThanOrEqual(600);
  expect(hostOf(d, "mac").failed).toBeNull();
});

test("a host whose newest block is older than 20 --host local rows is still found", () => {
  const f = setup();
  f.side("mac");
  f.answer([{ host: "local", checks: [f.check("pass")] }, { host: "mac", checks: [f.check("fail")] }], { ago: 5000 });
  for (let i = 0; i < 25; i++) f.answer([{ host: "local", checks: [f.check("pass")] }], { ago: 100 - i, host: "local" });
  expect(hostOf(f.doc(), "mac").checks[0].status).toBe("fail");
});

test("an accepted host with no block reads not checked; one accepted after the newest run is not failed", () => {
  const f = setup();
  f.answer([{ host: "local", checks: [f.check("pass")] }], { ago: 60 });
  f.side("late");
  const h = hostOf(f.doc(), "late");
  expect(h).toEqual({ host: "late", checks: [], age_s: null, request: null, failed: null });
});

test("failed carries the error of the newest all-hosts row when it has ok false or no hosts", () => {
  const f = setup();
  f.answer([{ host: "local", checks: [f.check("pass")] }], { ago: 600 });
  f.answer(null, { ago: 10, result: { ok: false, error: "doctor broke" } });
  let h = hostOf(f.doc(), "main");
  expect(h.failed).toBe("doctor broke");
  expect(h.checks[0].status).toBe("pass");          // the older check stays below it
  f.answer(null, { ago: 5, result: { ok: true } }); // no hosts
  h = hostOf(f.doc(), "main");
  expect(h.failed).toBe("no result");
});

test("a removed host's block is ignored", () => {
  const f = setup();
  f.side("gone");
  f.answer([{ host: "local", checks: [f.check("pass")] }, { host: "gone", checks: [f.check("fail")] }]);
  f.s.upsert("hosts", { name: "gone" }, { status: "removed", removed_at: NOW });
  expect(f.doc().hosts.map((h: any) => h.host)).toEqual(["main"]);
});

test("open and stuck around 120 s", () => {
  const f = setup();
  f.ask(30);
  expect(f.doc().open.age_s).toBeGreaterThanOrEqual(30);
  expect(f.doc().stuck).toBeNull();
  f.s.db.run("DELETE FROM requests");
  f.ask(200);
  const d = f.doc();
  expect(d.open).toBeNull();
  expect(d.stuck).toBeGreaterThanOrEqual(200);
});

test("POST api/host {action: doctor}: files one request, a second press joins it, one after 120 s files a new one", async () => {
  const f = setup();
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port; probe.stop(true);
  const url = `http://127.0.0.1:${port}`;
  const server = Bun.spawn([process.execPath, join(REPO, "bin/board/board-server.ts"), "127.0.0.1", String(port),
    join(REPO, "web/board.html"), join(REPO, "bin/board/board-data.ts"), "p"], { env: { ...process.env, DS_STATE_ROOT: f.root }, stdout: "ignore", stderr: "pipe" });
  try {
    for (let i = 0; i < 200; i++) { try { if ((await fetch(url + "/healthz")).ok) break; } catch {} await Bun.sleep(20); }
    const post = async () => (await (await fetch(url + "/api/host", { method: "POST", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify({ action: "doctor" }) })).json()) as any;
    const a = await post(), b = await post();
    expect(a.ok).toBe(true);
    expect(b.id).toBe(a.id);
    const rows = () => f.s.db.query("SELECT id, kind, project, squad, requested_by AS by_ FROM requests WHERE kind = 'doctor'").all();
    expect(rows()).toEqual([{ id: a.id, kind: "doctor", project: null, squad: null, by_: "board" }]);
    f.s.db.run("UPDATE requests SET created_at = ? WHERE id = ?", [NOW - 200, a.id]);
    const c = await post();
    expect(c.id).not.toBe(a.id);
    expect(rows().length).toBe(2);
  } finally { server.kill(); await server.exited; }
});

// Doctor's "all checks" toggle is a segmented control: both states shown, the open one pressed, one host at a time.
test("Settings → Doctor opens and closes one host's checks with a segmented control", async () => {
  const ck = (check: string, status: string) => ({ check, status, detail: check + " " + status, fix: "" });
  const doctor = { open: null, stuck: null, hosts: [
    { host: "main", age_s: 5, request: 1, failed: null, checks: [ck("git", "pass"), ck("tmux", "warn")] },
    { host: "mac", age_s: 5, request: 1, failed: null, checks: [ck("disk", "pass")] },
  ] };
  const r = await mount({ ...empty, project: "p", doctor }, false, { "api/limits": { limits: [], groups: [] } });
  try {
    const w = r.window, doc = w.document;
    const click = async (el: any) => { expect(el).toBeTruthy(); el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await Bun.sleep(30); };
    await click([...doc.querySelectorAll("button")].find((b: any) => b.textContent.includes("Settings")));
    await click([...doc.querySelectorAll("button")].find((b: any) => b.textContent.trim() === "Doctor"));
    const pane = await until(() => doc.querySelector("#settings .doc-pane") as any);
    expect(doc.querySelector("#settings .pane-scope")!.textContent).toBe("This host: every project");
    const host = (i: number) => pane.querySelectorAll(".doc-host")[i] as any;
    const seg = (i: number) => [...host(i).querySelectorAll(".seg button")] as any[];
    expect(seg(0).map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([["problems only", "true"], ["all 2 checks", "false"]]);
    expect(host(0).textContent).not.toContain("git pass");
    await click(seg(0)[1]);
    expect(host(0).textContent).toContain("git pass");
    expect(seg(0)[1].getAttribute("aria-pressed")).toBe("true");
    expect(host(1).textContent).not.toContain("disk pass");
    await click(seg(0)[0]);
    expect(host(0).textContent).not.toContain("git pass");
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

// The doctor's cards: the viewer's time zone, a box with a copy button for each command in a fix, and the card states.
test("Settings → Doctor shows one card per host: local times, command boxes, and the card states", async () => {
  const tz = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  const ck = (check: string, fix: string, detail = check + " warn") => ({ check, status: "warn", detail, fix });
  const host = (name: string, over: object) => ({ host: name, age_s: 5, request: 1, failed: null, checks: [], ...over });
  const doctor = { open: null, stuck: null, hosts: [
    host("main", { checks: [
      ck("link", "", "link down since 2026-01-02 03:04Z"),
      ck("github login", "run `gh auth login` (and `gh auth setup-git` for https remotes)"),
      ck("git signing", "unlock the agent, or set `commit.gpgsign false` on this host"),
      ck("git identity", 'git config --global user.name "<name>" and git config --global user.email "<email>"'),
      ck("backend", "bun bin/backend/herdr.ts install"),
      ck("disk", "free space: <img src=x> remove old worktrees"),
    ] }),
    host("broken", { failed: "no link since 2026-01-02 03:04Z", checks: [ck("tmux", "install tmux")] }),
    host("fresh", { age_s: null }),
    host("stale", { age_s: 200000, checks: [{ check: "git", status: "pass", detail: "git pass", fix: "" }] }),
  ] };
  const local = new Date("2026-01-02T03:04:00Z").toLocaleString([], { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const r = await mount({ ...empty, project: "p", doctor }, false, { "api/limits": { limits: [], groups: [] } });
  try {
    const w = r.window, doc = w.document;
    const click = async (el: any) => { expect(el).toBeTruthy(); el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await Bun.sleep(30); };
    await click([...doc.querySelectorAll("button")].find((b: any) => b.textContent.includes("Settings")));
    await click([...doc.querySelectorAll("button")].find((b: any) => b.textContent.trim() === "Doctor"));
    await until(() => doc.querySelector("#settings .doc-pane") as any);
    const card = (name: string) => doc.querySelector(`#settings .doc-host[data-host="${name}"]`) as any;
    const row = (check: string) => [...card("main").querySelectorAll(".doc-row")].find((x: any) => x.querySelector(".doc-nm").textContent === check) as any;
    const boxes = (check: string) => [...row(check).querySelectorAll(".cmd-box code")].map((c: any) => c.textContent);

    expect(row("link").querySelector(".doc-dt").textContent).toBe("link down since " + local);
    expect(row("disk").querySelector(".doc-dt").textContent).toBe("disk warn");
    expect(boxes("github login")).toEqual(["gh auth login", "gh auth setup-git"]);
    const labels = (check: string) => [...row(check).querySelectorAll(".cmd-box button")].map((b: any) => b.getAttribute("aria-label"));
    expect(labels("github login")).toEqual(["Copy the fix for github login: gh auth login", "Copy the fix for github login: gh auth setup-git"]);
    expect(labels("git identity")).toEqual(['Copy the fix for git identity: git config --global user.name "<name>"', 'Copy the fix for git identity: git config --global user.email "<email>"']);
    expect(boxes("git signing")).toEqual([]);
    expect(row("git signing").querySelector(".doc-fix code").textContent).toBe("commit.gpgsign false");
    expect(boxes("git identity")).toEqual(['git config --global user.name "<name>"', 'git config --global user.email "<email>"']);
    expect(boxes("backend")).toEqual(["bun bin/backend/herdr.ts install"]);
    expect(boxes("disk")).toEqual([]);
    expect(row("disk").querySelector(".doc-fix").textContent).toBe("fix: free space: <img src=x> remove old worktrees");
    expect(row("disk").querySelector("img")).toBeNull();

    expect(card("main").querySelector(".doc-res").textContent).toBe("warn");
    expect(card("broken").querySelector(".doc-res").textContent).toBe("fail");
    expect(card("broken").querySelector(".doc-failed").textContent).toBe("last check failed: no link since " + local);
    expect(card("broken").querySelector(".doc-row")).toBeNull();
    expect(card("fresh").querySelector(".doc-res").textContent).toBe("not checked");
    expect(card("fresh").querySelector(".doc-age")).toBeNull();
    expect(card("stale").querySelector(".doc-res").textContent).toBe("pass");
    expect(card("stale").querySelector(".doc-age.old").textContent).toBe("2 d ago (old)");
    expect(doc.querySelector("#settings .set-figures")!.classList.contains("btn")).toBe(false);
    expect(r.errors).toEqual([]);
  } finally {
    await r.window.happyDOM.close();
    if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
  }
});

// Check now: the button reads "checking…" from the click until the result is on the card.
async function checkNow(post: { id?: number; fail?: boolean }, was: object = {}) {
  const data = (over: object = {}, host: object = {}) => ({ ...empty, project: "p", doctor: { open: null, stuck: null, ...was, ...over,
    hosts: [{ host: "main", age_s: 7200, request: 1, failed: null, checks: [], ...host }] } });
  const fixtures: Record<string, any> = { "board.json": data(), "api/limits": { limits: [], groups: [] }, "api/host": { ok: true, id: post.id } };
  const r = await mount(data(), false, fixtures, post.fail ? (w) => {
    const fetch = w.fetch;
    w.fetch = async (url: string) => String(url) === "api/host" ? { ok: false, status: 500, json: async () => ({ error: "database is locked" }) } : fetch(url);
  } : undefined);
  const w = r.window, doc = w.document;
  const click = async (el: any) => { expect(el).toBeTruthy(); el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await Bun.sleep(30); };
  await click([...doc.querySelectorAll("button")].find((b: any) => b.textContent.includes("Settings")));
  await click([...doc.querySelectorAll("button")].find((b: any) => b.textContent.trim() === "Doctor"));
  const button = await until(() => doc.querySelector("#settings .doc-now") as any);
  const seen: string[] = [];
  let timer: any;
  const press = async () => {
    button.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await until(() => button.textContent === "checking…");
    timer = setInterval(() => seen.push(button.textContent), 5);
  };
  // An event, as the loop sends it: the page polls board.json again.
  const event = (e: object) => w.__streams[0].onmessage({ data: JSON.stringify(e) });
  // New board data, and time enough for the page to have fetched and shown it.
  const poll = async (next: object) => {
    fixtures["board.json"] = next;
    const n = r.urls.filter((u) => u.startsWith("board.json")).length;
    event({ kind: "tick" });
    await until(() => r.urls.filter((u) => u.startsWith("board.json")).length > n);
    await Bun.sleep(PAGE_LAG + 60);
  };
  const age = () => doc.querySelector("#settings .doc-age").textContent;
  const close = async () => { clearInterval(timer); await w.happyDOM.close(); };
  return { r, data, button, seen, press, event, poll, age, close };
}

test("Check now stays on checking… until the result is in, then the card shows its age", async () => {
  const t = await checkNow({ id: 7 });
  try {
    await t.press();
    await Bun.sleep(PAGE_LAG + 100);                                  // the POST has returned
    await t.poll(t.data());                                           // data from before the request
    await t.poll(t.data({ open: { id: 7, age_s: 1 } }));
    expect(new Set(t.seen)).toEqual(new Set(["checking…"]));
    expect(t.button.disabled).toBe(true);
    await t.poll(t.data({}, { age_s: 3, request: 7 }));
    await until(() => t.button.textContent === "Check now");
    expect(t.age()).toBe("just now");
    expect(t.button.disabled).toBe(false);
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("Check now: a result the page never saw open releases the button", async () => {
  const t = await checkNow({ id: 7 });
  try {
    await t.press();
    await Bun.sleep(PAGE_LAG + 100);
    expect(t.button.textContent).toBe("checking…");
    await t.poll(t.data({}, { age_s: 3, request: 8 }));               // a newer request's result
    await until(() => t.button.textContent === "Check now");
    expect(t.age()).toBe("just now");
  } finally { await t.close(); }
});

test("Check now: a failed POST releases the button", async () => {
  const t = await checkNow({ fail: true });
  try {
    await t.press();
    await until(() => t.button.textContent === "Check now");
    expect(t.button.disabled).toBe(false);
    expect(t.r.window.document.body.textContent).toContain("check failed: database is locked");
  } finally { await t.close(); }
});

test("Check now: a failed run releases the button", async () => {
  const t = await checkNow({ id: 7 });
  try {
    await t.press();
    await Bun.sleep(PAGE_LAG + 100);
    expect(t.button.textContent).toBe("checking…");
    t.event({ kind: "request_done", payload: { id: 7, kind: "doctor", result: { ok: false, error: "doctor broke" } } });
    await until(() => t.button.textContent === "Check now");
  } finally { await t.close(); }
});

test("Check now: no answer releases the button, and an older stuck request does not", async () => {
  const t = await checkNow({ id: 7 });
  try {
    await t.press();
    await Bun.sleep(PAGE_LAG + 100);
    await t.poll(t.data({ stuck: 200 }));
    await until(() => t.button.textContent === "Check now");
  } finally { await t.close(); }
  const old = await checkNow({ id: 7 }, { stuck: 200 });
  try {
    await old.press();
    await Bun.sleep(PAGE_LAG + 100);
    await old.poll(old.data({ stuck: 205 }));                          // still the older one
    expect(new Set(old.seen)).toEqual(new Set(["checking…"]));
  } finally { await old.close(); }
});
