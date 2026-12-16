// board-mcp-clients.test.ts — hermes-dev-studio-mcp U5: Settings → MCP lists the active clients (name, read-only or
// full, last used) with Remove and no Add; POST /api/mcp-client-remove is same-origin only and the removed token stops
// verifying; a chat sent with via mcp:<name> reads "via mcp:<name>" in the chat panel; a past answer keeps its via.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open } from "../../bin/loop/core/store.ts";
import { addClient, verifyToken } from "../../bin/mcp/clients.ts";
import { chatJson, mcpClientsJson, questionsPage } from "../../bin/board/board-data.ts";
import { mount, until } from "./board-mount";

const ROOT = join(import.meta.dir, "..", "..");
const now = Math.floor(Date.now() / 1000);
const tmp = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "boardmcp-"));
const state = join(tmp, "state");
const tokens: Record<string, string> = {};
let proc: ReturnType<typeof Bun.spawn>, board = "";
const freePort = () => { const p = Bun.serve({ port: 0, fetch: () => new Response() }); const n = p.port!; p.stop(true); return n; };

beforeAll(async () => {
  const s = open(state);
  s.upsert("projects", { label: "p" }, { observed_at: now });
  for (const [name, readOnly] of [["hermes", false], ["viewer", true]] as const) {
    const r = addClient(s, name, { readOnly });
    if (!r.ok) throw new Error(r.why);
    tokens[name] = r.token;
  }
  s.db.run("UPDATE mcp_clients SET last_used_at = ? WHERE name = 'hermes'", [now - 120]);
  s.close();
  const port = freePort();
  board = `http://127.0.0.1:${port}`;
  proc = Bun.spawn([process.execPath, join(ROOT, "bin/board/board-server.ts"), "127.0.0.1", String(port),
    join(ROOT, "web/board.html"), join(ROOT, "bin/board/board-data.ts"), "p"],
  { env: { ...process.env, DS_STATE_ROOT: state }, stdout: "ignore", stderr: "ignore" });
  for (let i = 0; i < 200; i++) { try { if ((await fetch(board + "/healthz")).ok) break; } catch { /* not up yet */ } await Bun.sleep(20); }
});
afterAll(async () => { proc?.kill(); await proc?.exited; rmSync(tmp, { recursive: true, force: true }); });

const remove = (name: unknown, headers: Record<string, string> = {}) => fetch(board + "/api/mcp-client-remove",
  { method: "POST", headers: { Origin: board, "Content-Type": "application/json", ...headers }, body: JSON.stringify({ name }) });
const verifies = (name: string) => { const s = open(state); try { return verifyToken(s, tokens[name]) !== null; } finally { s.close(); } };

const empty = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8"));
const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));

test("the clients list names each active client, never a token or hash", () => {
  const d = mcpClientsJson(state) as any;
  expect(d.clients.map((c: any) => [c.name, c.read_only])).toEqual([["hermes", false], ["viewer", true]]);
  expect(d.add_command).toContain("ds mcp client add");
  expect(JSON.stringify(d)).not.toContain("dsm_");
  expect(JSON.stringify(d)).not.toContain("hash");
});

test("Settings → MCP shows both rows with the right flags, and Remove files the POST", async () => {
  const d = mcpClientsJson(state);
  const r = await mount({ ...empty, project: "p" }, false, { "api/limits": { limits: [], groups: [] }, "api/mcp-clients": d });
  try {
    const w = r.window, doc = w.document, posts: { url: string; body: any }[] = [], get = w.fetch;
    w.fetch = async (url: string, o: any) => {
      if (o?.method !== "POST") return get(url, o);
      posts.push({ url: String(url), body: o.body ? JSON.parse(o.body) : null });
      return { ok: true, status: 200, json: async () => ({}) };
    };
    const click = async (el: any) => { expect(el).toBeTruthy(); el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await settle(); };
    const button = (text: string) => [...doc.querySelectorAll("button")].find((b: any) => b.textContent.trim() === text);
    await click([...doc.querySelectorAll("button")].find((b: any) => b.textContent.includes("Settings")));
    await click(button("MCP"));
    const rows = await until(() => { const l = [...doc.querySelectorAll(".mcp-client")] as any[]; return l.length === 2 && l; });
    expect(rows.map((e) => e.getAttribute("data-client"))).toEqual(["hermes", "viewer"]);
    expect(doc.querySelector("#settings .pane-scope")!.textContent).toBe("This host: every project");
    expect(doc.querySelector("#settings .pane-intro")!.textContent).toContain("acts as you");
    expect(doc.querySelector(".mcp-pane .pane-empty")).toBeNull();
    expect(rows[0].querySelector(".bdg").textContent).toBe("can read and act as you");
    expect(rows[0].textContent).toContain("last used 2 minutes ago");
    expect(rows[0].querySelector(".lu").getAttribute("title")).toBe(new Date((now - 120) * 1000).toLocaleString());
    expect(rows[0].querySelector(".lu-full").textContent).toContain(new Date((now - 120) * 1000).toLocaleString());
    expect(rows[1].querySelector(".bdg").textContent).toBe("can read only");
    expect(rows[1].textContent).toContain("never used");
    const cmd = doc.querySelector(".mcp-add .cmd-box code")!.textContent!;
    expect(cmd).toContain("ds mcp client add");
    expect(cmd).not.toContain("--read-only");
    expect(doc.querySelector(".mcp-add .cmd-box button")!.getAttribute("aria-label")).toBe("Copy the add command");
    expect(doc.querySelector(".mcp-add")!.textContent).toContain("Replace <name>");
    expect(doc.querySelector(".mcp-add")!.textContent).toContain("Add --read-only");
    expect(button("Add")).toBeUndefined();
    w.confirm = () => true;
    await click(rows[1].querySelector(".mcp-remove"));
    expect(r.errors).toEqual([]);
    expect(posts).toEqual([{ url: "api/mcp-client-remove", body: { name: "viewer" } }]);
  } finally { await r.window.happyDOM.close(); }
});

test("Settings → MCP with no client shows an empty state that says how to add one", async () => {
  const r = await mount({ ...empty, project: "p" }, false, { "api/limits": { limits: [], groups: [] }, "api/mcp-clients": { clients: [], add_command: "ds mcp client add <name>" } });
  try {
    const w = r.window, doc = w.document;
    const click = async (el: any) => { expect(el).toBeTruthy(); el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await settle(); };
    await click([...doc.querySelectorAll("button")].find((b: any) => b.textContent.includes("Settings")));
    await click([...doc.querySelectorAll("button")].find((b: any) => b.textContent.trim() === "MCP"));
    const state = await until(() => doc.querySelector(".mcp-pane .pane-empty") as any);
    expect(state.querySelector(".pane-empty-what")!.textContent).toBe("No MCP client yet.");
    expect(state.querySelector(".pane-empty-how")!.textContent).toContain("act for you");
    expect(doc.querySelector(".mcp-add .cmd-box code")!.textContent).toBe("ds mcp client add <name>");
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

test("Remove: refused cross-origin, accepted same-origin, and the token stops verifying", async () => {
  expect(verifies("viewer")).toBe(true);
  expect((await remove("viewer", { Origin: "http://evil.example" })).status).toBe(403);
  expect((await remove("viewer", { Origin: "null" })).status).toBe(403);
  expect((await remove("viewer", { "Content-Type": "text/plain" })).status).toBe(415);
  expect((await remove("Bad Name")).status).toBe(400);
  expect(verifies("viewer")).toBe(true);
  expect((await remove("viewer")).status).toBe(200);
  expect(verifies("viewer")).toBe(false);
  expect(verifies("hermes")).toBe(true);
  expect((await remove("viewer")).status).toBe(404);
  const list = await (await fetch(board + "/api/mcp-clients")).json() as any;
  expect(list.clients.map((c: any) => c.name)).toEqual(["hermes"]);
});

test("a chat sent with via mcp:hermes reads \"via mcp:hermes\" in the chat panel; a free-text via is dropped", async () => {
  const s = open(state);
  s.upsert("squads", { project: "p", topic: "sq" }, { status: "running", observed_at: now, updated_at: now, doc: { topic: "sq", members: [], worktrees: [], units: [], waiting_on_you: [] } });
  s.upsert("members", { id: 1 }, { project: "p", squad: "sq", role: "lead", wt: "wt-l", observed_at: now, updated_at: now });
  const send = (via: string, text: string) => s.db.run("INSERT INTO requests (project, squad, member, kind, payload, created_at) VALUES ('p', 'sq', 'wt-l', 'chat', ?, ?)",
    [JSON.stringify({ text, via }), now - 5]);
  send("mcp:hermes", "hello from hermes"); send("<b>evil</b>", "other");
  s.close();
  const d = chatJson({ project: "p", topic: "sq", wt: "wt-l" }, state) as any;
  const sends = d?.sends ?? [];
  expect(sends.map((x: any) => [x.text, x.via ?? null])).toEqual([["hello from hermes", "mcp:hermes"], ["other", null]]);

  // The panel: a delivered send paired with the member's operator turn, and a still-queued one.
  const board2 = { ...empty, project: "fixture", page_version: "v1", as_of: { accounts: now }, squads: [{
    label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [],
    members: [{ role: "builder", label: "builder-u6", wt: "wt-b", state: "working" }],
    units: [{ slug: "u6", state: "working", title: "Building unit", about: null, done_text: null, check_text: null, plan: null, plan_unit: null, deps: [], dependents: [], ext_deps: [],
      builder_wt: "wt-b", builder: { model_label: "m" }, tier: "std", pr: null, held: false }] }],
  flow: { ...empty.flow, cards: [{ key: "fixture/sq/u6", project: "fixture", squad: "sq", slug: "u6", stage: "building", needs_you: false, ask: null, stuck: false, slow: false, group: null }], merged: [] } };
  const chat = { agent: "claude", source: "transcript", working: false, updated_at: 1,
    turns: [{ role: "user", from: "operator", text: "please rebase", at: now - 90 }],
    sends: [{ id: 1, text: "please rebase", state: "turn started", at: now - 95, via: "mcp:hermes" }, { id: 2, text: "wait for me", state: "queued", at: now - 5, via: "mcp:hermes" }] };
  const r = await mount(board2, false, { "api/chat": chat });
  try {
    const doc = r.window.document;
    const click = async (el: any) => { el.dispatchEvent(new r.window.MouseEvent("click", { bubbles: true })); await settle(30); };
    (await until(() => doc.getElementById("flow"))).open = true;
    await click(await until(() => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === "u6")));
    await click(await until(() => doc.querySelector(".ud-chat")));
    await until(() => doc.querySelectorAll(".chat-turn").length >= 2);
    const vias = [...doc.querySelectorAll(".chat-turn.op")].map((e: any) => e.textContent);
    expect(vias.filter((t: string) => t.includes("via mcp:hermes")).length).toBe(2);
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

test("a past answer with answered_via mcp:hermes still reads via mcp:hermes", () => {
  const s = open(state);
  const cols = (s.db.query("PRAGMA table_info(questions)").all() as any[]).map((c) => c.name);
  expect(cols).toContain("answered_via");
  s.db.run("INSERT INTO questions (project, squad, id, status, answer, answered_via, answered_at, asked_at, title, seq) VALUES ('p', 'sq', 'q1', 'answered', 'yes', 'mcp:hermes', ?, ?, 'Ship it?', 1)", [now, now - 10]);
  s.close();
  const page = questionsPage({ project: "p", squad: "sq" }, state) as any;
  expect(JSON.stringify(page)).toContain('"via":"mcp:hermes"');
});
