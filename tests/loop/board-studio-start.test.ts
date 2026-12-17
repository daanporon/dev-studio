// board-studio-start.test.ts — Start Studio on the board: the data a down Studio gets (its entry, its state, the state on a
// Doctor line), POST api/request {action: "studio-start"}, and the button in the header, the full-screen chat and Doctor.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { open } from "../../bin/loop/core/store.ts";
import { buildBoard, chatJson, chatMember } from "../../bin/board/board-data.ts";
import { mount, until } from "./board-mount";

const REPO = join(import.meta.dir, "..", "..");
const empty = JSON.parse(readFileSync(join(REPO, "tests/fixtures/board-empty.json"), "utf8"));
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
  const root = tmp("boardstart-"), conv = tmp("boardstart-conv-");
  cpSync(join(REPO, "conventions"), conv, { recursive: true });
  const s = open(root);
  importConfig(s, root, conv);
  const project = (label: string, folder = true) => {
    mkdirSync(join(root, label, "squads"), { recursive: true });
    const path = folder ? tmp("boardstart-wt-") : join(root, label, "gone");
    const wt = `repo-${label}::${path}`;
    s.upsert("projects", { label }, { studio_wt: wt, doc: "{}", observed_at: NOW });
    return wt;
  };
  const running = (label: string, wt: string) => {
    s.upsert("observed_terminals", { project: label, handle: "term_" + label }, { wt, title: "claude", doc: JSON.stringify({ identity: "claude" }), gone_at: null, observed_at: NOW });
    s.upsert("members", { project: label, squad: "_studio", wt }, { role: "studio", suffix: "", handle: "term_" + label, agent: "claude", observed_at: NOW, updated_at: NOW });
  };
  const wishes = () => s.db.query("SELECT project FROM episodes WHERE subject = 'studio.move' AND kind = 'studio:start-wanted' ORDER BY project").all().map((r: any) => r.project);
  return { root, s, project, running, wishes };
}

test("a Studio whose member is gone, with no worker row, keeps its entry and reads down; a running one reads running", () => {
  const f = setup();
  const wt = f.project("p");
  f.s.upsert("members", { project: "p", squad: "_studio", wt }, { role: "studio", suffix: "", handle: null, status: "gone", agent: "claude", observed_at: NOW, updated_at: NOW });
  expect((buildBoard("p", "", f.root) as any).studio).toMatchObject([{ label: "p", wt, adopted: false, state: "down" }]);
  f.running("p", wt);
  f.s.db.run("UPDATE members SET status = NULL");
  expect((buildBoard("p", "", f.root) as any).studio).toMatchObject([{ label: "p", state: "running" }]);
  f.project("lost", false);
  expect((buildBoard("lost", "", f.root) as any).studio).toMatchObject([{ label: "lost", state: "no-folder" }]);
});

test("a down Studio's chat can be read, and no message can be addressed to it", () => {
  const f = setup();
  const wt = f.project("p");
  process.env.DS_STATE_ROOT = f.root;
  expect((chatJson({ project: "p", topic: "_studio", wt }, f.root) as any).missing).toBeUndefined();
  expect(chatMember(f.s, "p", "_studio", wt)).toBeNull();
  expect((buildBoard("p", "", f.root) as any).studio).toMatchObject([{ wt, off: true }]);
  f.running("p", wt);
  expect(chatMember(f.s, "p", "_studio", wt)).toMatchObject({ role: "studio" });
});

test("a stored Doctor studio line carries its project and that Studio's state now, for any project on the host", () => {
  const f = setup();
  f.project("p");
  f.running("up", f.project("up"));
  f.project("other");
  const line = (project?: string) => ({ check: "studio", status: "warn", detail: "no Studio running", fix: "", ...(project ? { project } : {}) });
  f.s.db.run("INSERT INTO requests (kind, payload, requested_by, created_at, done_at, result) VALUES ('doctor', '{\"by\":\"ds\"}', 'ds', ?, ?, ?)",
    [NOW - 2, NOW, JSON.stringify({ ok: true, hosts: [{ host: "local", checks: [line("other"), line("up"), line()] }] })]);
  const checks = (buildBoard("p", "", f.root) as any).doctor.hosts[0].checks;
  expect(checks.map((c: any) => [c.project, c.studio?.state])).toEqual([["other", "down"], ["up", "running"], [undefined, undefined]]);
});

async function withServer(root: string, args: string[], run: (press: (project: string) => Promise<[number, string]>) => Promise<void>) {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port; probe.stop(true);
  const url = `http://127.0.0.1:${port}`;
  const server = Bun.spawn([process.execPath, join(REPO, "bin/board/board-server.ts"), "127.0.0.1", String(port),
    join(REPO, "web/board.html"), join(REPO, "bin/board/board-data.ts"), ...args], { env: { ...process.env, DS_STATE_ROOT: root }, stdout: "ignore", stderr: "pipe" });
  try {
    for (let i = 0; i < 200; i++) { try { if ((await fetch(url + "/healthz")).ok) break; } catch {} await Bun.sleep(20); }
    await run(async (project) => {
      const r = await fetch(url + "/api/request", { method: "POST", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify({ project, action: "studio-start" }) });
      return [r.status, String(((await r.json()) as any).error ?? "")];
    });
  } finally { server.kill(); await server.exited; }
}

test("POST api/request studio-start: a down Studio gets one start; a second press, a running one and a gone worktree are refused", async () => {
  const f = setup();
  f.project("p");
  f.project("other");
  f.running("up", f.project("up"));
  f.project("lost", false);
  await withServer(f.root, ["p"], async (press) => {
    expect(await press("p")).toEqual([202, ""]);
    expect(await press("p")).toEqual([409, "this Studio is already starting"]);
    expect(await press("up")).toEqual([409, "this Studio is already running"]);
    expect(await press("lost")).toEqual([409, "the Studio's worktree is not there — run `ds up lost` on the host"]);
    expect((await press("nobody"))[0]).toBe(404);
    expect(f.wishes()).toEqual(["p"]);
    // Doctor covers the host, so a one-project board starts another project's Studio too.
    expect(await press("other")).toEqual([202, ""]);
    expect(f.wishes()).toEqual(["other", "p"]);
  });
});

test("POST api/request studio-start: a board limited to one topic refuses it", async () => {
  const f = setup();
  f.project("p");
  await withServer(f.root, ["p", "--topic", "some-topic"], async (press) => {
    expect((await press("p"))[0]).toBe(403);
    expect(f.wishes()).toEqual([]);
  });
});

const studio = (over: any = {}) => ({ label: "fixture", wt: "wt-s", handle: null, adopted: false, state: "down", others: [], unread: 0, reply_due: 0, working: false, reply_at: null, ...over });
const board = (over: any = {}) => ({ ...empty, project: "fixture", studio: [studio()], ...over });
const pressOf = async (b: any, confirmed: boolean | null = null) => {
  const posted: any[] = [], asked: string[] = [];
  const r = await mount(b, false, {}, (w) => {
    const answer = w.fetch;
    w.fetch = async (url: any, o?: any) => (String(url) === "api/request" ? (posted.push(JSON.parse(o.body)), { ok: true, status: 202, json: async () => ({ ok: true }) }) : answer(url));
    w.confirm = (q: string) => (asked.push(q), !!confirmed);
  });
  // mount() delays fetch by wrapping it with the URL only; the post's body needs both arguments.
  const delayed = r.window.fetch;
  r.window.fetch = async (url: any, o?: any) => (String(url) === "api/request" ? (posted.push(JSON.parse(o.body)), { ok: true, status: 202, json: async () => ({ ok: true }) }) : delayed(url));
  (await until(() => r.root.querySelector(".studio-bot") as any)).click();
  await until(() => r.root.querySelector(".studio-bub"));
  return { r, posted, asked, $: () => [...r.root.querySelectorAll(".studio-bub .studio-start")] as any[] };
};

test("corner: a down Studio's bubble has Start me again, posts on one press and then reads Starting…", async () => {
  const t = await pressOf(board());
  try {
    const b = await until(() => t.$()[0]);
    expect(t.$()).toHaveLength(1);
    expect(b.disabled).toBe(false);
    expect(b.textContent.trim()).toBe("Start me again");
    b.click();
    await until(() => t.$()[0].textContent.trim() === "Starting…");
    expect(t.$()[0].disabled).toBe(true);
    expect(t.posted).toEqual([{ project: "fixture", action: "studio-start", source: "header" }]);
    expect(t.asked).toEqual([]);
  } finally { await t.r.window.happyDOM.close(); }
});

test("corner: with other terminals open in the folder the press asks first, naming them, and no means nothing is sent", async () => {
  const t = await pressOf(board({ studio: [studio({ others: ["ds-loop briefing"] })] }), false);
  try {
    (await until(() => t.$()[0])).click();
    await Bun.sleep(80);
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]).toContain("ds-loop briefing");
    expect(t.posted).toEqual([]);
    expect(t.$()[0].textContent.trim()).toBe("Start me again");
  } finally { await t.r.window.happyDOM.close(); }
});

test("corner: starting, a gone worktree and several terminals have no start button and say what to do", async () => {
  for (const [state, why] of [["starting", "once I am up"], ["no-folder", "ds up fixture"], ["unclear", "close the extra one"]]) {
    const t = await pressOf(board({ studio: [studio({ state })] }));
    try {
      expect(t.$().length).toBe(0);
      expect(t.r.root.querySelector(".studio-bub .studio-why")!.textContent).toContain(why);
    } finally { await t.r.window.happyDOM.close(); }
  }
});

test("Settings → Doctor: each studio line is its own row with its own button, a running one has none, and the robot's bubble keeps one button", async () => {
  const line = (project: string, state: string) => ({ check: "studio", status: "warn", detail: `no Studio running for ${project}`, fix: "", project, studio: { state, others: [] } });
  const doctor = { open: null, stuck: null, hosts: [{ host: "main", age_s: 5, request: 1, failed: null,
    checks: [line("one", "down"), line("two", "down"), line("three", "running"), { check: "studio", status: "warn", detail: "an older line", fix: "" }] }] };
  const t = await pressOf(board({ doctor }));
  try {
    const d = t.r.window.document;
    const find = (ok: (b: any) => boolean) => until(() => [...d.querySelectorAll("button")].find(ok) as any);
    expect(t.$()).toHaveLength(1);
    (await find((b) => b.textContent.includes("Settings"))).click();
    (await find((b) => b.textContent.trim() === "Doctor")).click();
    const rows = await until(() => { const x = [...d.querySelectorAll("#settings .doc-pane .doc-row")] as any[]; return x.length === 4 && x; });
    expect(rows.map((x: any) => x.querySelector(".studio-start")?.getAttribute("data-studio") ?? null)).toEqual(["one", "two", null, null]);
    expect(rows[2].textContent).toContain("running now");
    expect(rows[3].querySelector(".doc-studio")).toBeNull();
    rows[1].querySelector(".studio-start").click();
    await until(() => t.posted.length === 1);
    expect(t.posted).toEqual([{ project: "two", action: "studio-start", source: "doctor" }]);
  } finally { await t.r.window.happyDOM.close(); }
});
