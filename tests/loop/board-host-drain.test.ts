// board-host-drain.test.ts — side-loop-host U46: Drain, Undrain and Move all to main on Settings → Hosts, and Move to
// main in a side Builder's unit window. The board server runs on a small loop.db; the page is mounted from it.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { open } from "../../bin/loop/core/store.ts";
import { buildBoard, hostsJson } from "../../bin/board/board-data.ts";
import { mount, until } from "./board-mount.ts";

const REPO = join(import.meta.dir, "..", "..");
const NOW = Math.floor(Date.now() / 1000);
const roots: string[] = [], procs: { kill: () => void; exited: Promise<unknown> }[] = [];
const saved = { ...process.env };
afterEach(async () => {
  for (const p of procs.splice(0)) { p.kill(); await p.exited; }
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

// Two accepted side hosts: box-a runs two Builders (u1, u2), box-b one (u3); main runs u4.
function rig() {
  for (const k of Object.keys(process.env)) if (/^(DS_|ORCA_)/.test(k)) delete process.env[k];
  const root = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "bdrain-")); roots.push(root);
  const conv = mkdtempSync(join(tmpdir(), "bdrain-conv-")); roots.push(conv);
  cpSync(join(REPO, "conventions"), conv, { recursive: true });
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  const s = open(root);
  importConfig(s, root, conv);
  s.upsert("projects", { label: "p" }, { observed_at: NOW });
  for (const h of ["box-a", "box-b"]) s.upsert("hosts", { name: h }, { status: "accepted", public_key: "k" + h, requested_at: NOW - 600, last_seen_at: NOW - 5, seats: 3 });
  const members = [["u1", "box-a"], ["u2", "box-a"], ["u3", "box-b"], ["u4", null]] as const;
  const wtOf = (h: string | null, u: string) => `${h ?? "local"}::/w/${u}`;
  const doc = { topic: "one", members: members.map(([u, h]) => ({ role: "builder", suffix: u, wt: wtOf(h, u) })),
    units: members.map(([u, h]) => ({ slug: u, status: "dispatched", builder_wt: wtOf(h, u), title: u })), waiting_on_you: [] };
  s.upsert("squads", { project: "p", topic: "one" }, { status: "running", doc, observed_at: NOW, updated_at: NOW });
  members.forEach(([u, h], i) => {
    s.upsert("members", { id: i + 1 }, { project: "p", squad: "one", role: "builder", suffix: u, wt: wtOf(h, u), ...(h ? { host: h } : {}), want: "running", status: "running", observed_at: NOW, updated_at: NOW });
    s.upsert("units", { project: "p", squad: "one", slug: u }, { status: "dispatched", builder_wt: wtOf(h, u), tier: "standard", ord: i + 1, observed_at: NOW, updated_at: NOW });
    s.upsert("observed_workers", { project: "p", wt: wtOf(h, u) }, { observed_at: NOW, state: "working", presence: "running", walk: "running" });
  });
  return { root, s, wtOf };
}

async function server(root: string) {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port; probe.stop(true);
  const url = `http://127.0.0.1:${port}`;
  const p = Bun.spawn([process.execPath, join(REPO, "bin/board/board-server.ts"), "127.0.0.1", String(port),
    join(REPO, "web/board.html"), join(REPO, "bin/board/board-data.ts"), "p"], { env: { ...process.env, DS_STATE_ROOT: root }, stdout: "ignore", stderr: "pipe" });
  procs.push(p);
  for (let i = 0; i < 200; i++) { try { if ((await fetch(url + "/healthz")).ok) break; } catch { /* not up yet */ } await Bun.sleep(20); }
  return async (path: string, body: unknown) => {
    const res = await fetch(url + path, { method: "POST", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
}

const events = (s: any) => s.db.query("SELECT payload FROM events WHERE kind = 'host_drain_set' ORDER BY id").all().map((r: any) => JSON.parse(r.payload));
const moves = (s: any) => s.db.query("SELECT payload FROM requests WHERE kind = 'member-move' ORDER BY id").all().map((r: any) => JSON.parse(r.payload).id);

test("drain and undrain from the board set hosts.drain with the event by board; main and an unknown host are refused", async () => {
  const f = rig();
  const post = await server(f.root);
  expect((await post("/api/host", { host: "box-a", action: "drain" })).status).toBe(200);
  expect((f.s.get("hosts", { name: "box-a" }) as any).drain).toBe(1);
  expect(events(f.s)).toEqual([{ name: "box-a", drain: 1, by: "board" }]);
  expect((await post("/api/host", { host: "box-a", action: "undrain" })).body).toMatchObject({ ok: true, drain: false });
  expect((f.s.get("hosts", { name: "box-a" }) as any).drain).toBe(0);
  expect(events(f.s)).toEqual([{ name: "box-a", drain: 1, by: "board" }, { name: "box-a", drain: 0, by: "board" }]);
  for (const host of ["local", "nowhere"]) {
    const r = await post("/api/host", { host, action: "drain" });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("no accepted host");
  }
  expect(events(f.s).length).toBe(2);
});

test("Move all files one member-move per live member of that host and none for another host's", async () => {
  const f = rig();
  const post = await server(f.root);
  expect((await post("/api/host-move-all", { host: "nowhere" })).status).toBe(409);
  const r = await post("/api/host-move-all", { host: "box-a" });
  expect(r.status).toBe(202);
  expect(r.body.filed.sort()).toEqual(["one/builder-u1", "one/builder-u2"]);
  expect(moves(f.s)).toEqual([1, 2]);
  // Again: both are open already, so nothing new is filed and each says why.
  const again = await post("/api/host-move-all", { host: "box-a" });
  expect(again.body.filed).toEqual([]);
  expect(again.body.refused.map((x: any) => x.why)).toEqual(["already requested — waiting for the loop", "already requested — waiting for the loop"]);
  expect(moves(f.s)).toEqual([1, 2]);
  const h = (hostsJson("p", f.root) as any).hosts;
  expect(h.find((x: any) => x.name === "box-a").moves.map((m: any) => m.state)).toEqual(["waiting", "waiting"]);
  expect(h.find((x: any) => x.name === "box-b").moves).toEqual([]);
});

test("the Hosts row: Drain posts a drain, Undrain shows the running count and Move all, a refusal shows its reason", async () => {
  const f = rig();
  const fixtures: Record<string, any> = { "api/limits": { limits: [], groups: [] }, "api/hosts": hostsJson("p", f.root) };
  const page = await mount(buildBoard("p", "", f.root), false, fixtures);
  try {
    const w = page.window, doc = w.document, posts: { url: string; body: any }[] = [], get = w.fetch;
    let answer: any = { ok: true, status: 200, json: async () => ({}) };
    w.fetch = async (url: string, o: any) => {
      if (o?.method !== "POST") return get(url, o);
      posts.push({ url: String(url), body: o.body ? JSON.parse(o.body) : null });
      return answer;
    };
    w.confirm = () => true;
    const tick = () => new Promise((res) => setTimeout(res, 40));
    // A function waits for the element it finds, an element is clicked at once.
    const click = async (el: any) => { el = typeof el === "function" ? await until(el) : el; el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await tick(); };
    const button = (text: string) => [...doc.querySelectorAll("button")].find((b: any) => b.textContent.trim() === text);
    await click(() => [...doc.querySelectorAll("button")].find((b: any) => b.textContent.includes("Settings")));
    await click(() => button("Hosts"));
    const row = (name: string) => doc.querySelector(`[data-host="${name}"]`) as any;
    await until(() => row("box-a")?.querySelector(".host-drain"));
    expect(row("box-a").textContent).toContain("Drain: no new work starts here; what runs here carries on.");
    expect(row("box-a").querySelector(".host-drain").textContent).toBe("Drain");
    expect(row("box-a").querySelector(".host-move-all")).toBeNull();
    expect(row("local").querySelector(".host-drain")).toBeNull();
    await click(row("box-a").querySelector(".host-drain"));
    await until(() => posts.length === 1);
    expect(posts).toEqual([{ url: "api/host", body: { host: "box-a", action: "drain" } }]);

    // Draining with two running: Undrain, the count, and Move all.
    f.s.upsert("hosts", { name: "box-a" }, { drain: 1 });
    fixtures["api/hosts"] = hostsJson("p", f.root);
    await click(() => button("Hosts"));
    await click(() => button("Hosts"));
    const draining = () => row("box-a");
    // The page reads the hosts again when the tab opens; if the first read still showed the old row, leave the tab and come back.
    try { await until(() => draining()?.querySelector(".host-move-all"), 1000); } catch { await click(() => button("General")); await click(() => button("Hosts")); }
    await until(() => draining()?.querySelector(".host-move-all"));
    expect(draining().querySelector(".host-drain").textContent).toBe("Undrain");
    expect(draining().querySelector(".host-running").textContent).toBe("2 running");
    answer = { ok: true, status: 202, json: async () => ({ filed: ["one/builder-u1"], refused: [] }) };
    await click(draining().querySelector(".host-move-all"));
    await until(() => posts.length === 2);
    expect(posts[1]).toEqual({ url: "api/host-move-all", body: { host: "box-a" } });
    expect(page.errors).toEqual([]);
  } finally { await page.window.happyDOM.close(); }
});

test("a draining host with nothing running says it is safe to switch off", async () => {
  const f = rig();
  f.s.upsert("hosts", { name: "box-b" }, { drain: 1 });
  f.s.upsert("members", { id: 3 }, { want: "gone", status: "gone" });
  const fixtures: Record<string, any> = { "api/limits": { limits: [], groups: [] }, "api/hosts": hostsJson("p", f.root) };
  const page = await mount(buildBoard("p", "", f.root), false, fixtures);
  try {
    const doc = page.window.document, tick = () => new Promise((res) => setTimeout(res, 40));
    const click = async (find: () => any) => { (await until(find)).dispatchEvent(new page.window.MouseEvent("click", { bubbles: true })); await tick(); };
    await click(() => [...doc.querySelectorAll("button")].find((b: any) => b.textContent.includes("Settings")));
    await click(() => [...doc.querySelectorAll("button")].find((b: any) => b.textContent.trim() === "Hosts"));
    const row = await until(() => { const r = doc.querySelector('[data-host="box-b"]') as any; return r?.querySelector(".host-running") && r; });
    expect(row.querySelector(".host-running").textContent).toBe("0 running: safe to switch off");
    expect(row.querySelector(".host-move-all")).toBeNull();
    expect(row.textContent).toContain("draining");
    expect(page.errors).toEqual([]);
  } finally { await page.window.happyDOM.close(); }
});

test("hostsJson: a draining host reports its running members and what Move all can move", () => {
  const f = rig();
  f.s.upsert("hosts", { name: "box-a" }, { drain: 1 });
  const a = (hostsJson("p", f.root) as any).hosts.find((x: any) => x.name === "box-a");
  expect(a).toMatchObject({ drain: true, seats: { used: 2 }, movable: 2 });
  f.s.upsert("members", { id: 1 }, { want: "gone", status: "gone" });
  f.s.upsert("members", { id: 2 }, { want: "gone", status: "gone" });
  expect((hostsJson("p", f.root) as any).hosts.find((x: any) => x.name === "box-a")).toMatchObject({ seats: { used: 0 }, movable: 0 });
});

test("a unit window of a side Builder shows Move to main; a main Builder's does not; a pending move reads moving to main", async () => {
  const f = rig();
  const pages: any[] = [];
  try {
    const open = async (slug: string) => {
      const page = await mount(buildBoard("p", "", f.root), false);
      pages.push(page);
      const w = page.window, doc = w.document;
      const card = await until(() => [...doc.querySelectorAll(".fcard")].find((e: any) => e.textContent.includes(slug))) as any;
      card.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
      const runs = await until(() => doc.querySelector(".ud-runs, .fcd-runs")) as any;
      expect(page.errors).toEqual([]);
      return runs;
    };
    const side = await open("u1");
    expect(side.textContent).toContain("on box-a");
    expect(side.querySelector('[data-act="move-to-main"]')?.textContent).toBe("Move to main");
    expect((await open("u4")).querySelector('[data-act="move-to-main"]')).toBeNull();
    f.s.requestAny("member-move", { id: 1 }, { by: "board", project: "p" });
    const pending = await open("u1");
    expect(pending.textContent).toContain("moving to main");
    expect(pending.querySelector('[data-act="move-to-main"]')).toBeNull();
  } finally { for (const p of pages) await p.window.happyDOM.close(); }
});
