// The regular board answer leaves out closed squads' document text and the prerequisites no pause names; the page
// reads them when they are opened. Real server on fixture state, real page in happy-dom.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { fixture } from "./pause-fixture.ts";
import { mount, until } from "./board-mount.ts";

const servers: ReturnType<typeof Bun.spawn>[] = [];
afterEach(async () => { for (const p of servers.splice(0)) { p.kill(); await p.exited; } });

async function rig() {
  const f = fixture();
  f.store.upsert("squads", { project: "p", topic: "one" }, { doc: { topic: "one", members: [], worktrees: [f.wt], units: [], waiting_on_you: [] } });
  f.store.upsert("members", f.target, { doc: { role: "builder", suffix: "task", wt: f.wt } });
  f.store.upsert("observed_workers", { project: "p", wt: f.wt }, { state: "working", observed_at: Math.floor(Date.now() / 1000) });
  f.store.upsert("observed_prs", { project: "p", ref: "owner/repo#12" }, { repo: "owner/repo", pr: 12, state: "OPEN", observed_at: 1 });
  const doc = (path: string, body: string) => f.store.upsert("documents", { project: "p", path: `p/archive/${path}` }, { mtime: 1, observed_at: 1, body });
  doc("done1.json", JSON.stringify({ topic: "done1", status: "done", closed_at: "2026-11-20T10:00:00Z", units: [], debrief: "DEBRIEF-TEXT" }));
  doc("done1-first-plan.md", "PLAN-TEXT");
  doc("done1-try-it.md", "TRY-TEXT");
  const listener = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = listener.port; listener.stop(true);
  const url = `http://127.0.0.1:${port}`;
  const server = Bun.spawn([process.execPath, join(import.meta.dir, "../../bin/board/board-server.ts"), "127.0.0.1", String(port),
    join(import.meta.dir, "../../web/board.html"), join(import.meta.dir, "../../bin/board/board-data.ts"), "p"],
    { env: { ...process.env, DS_STATE_ROOT: f.root }, stdout: "ignore", stderr: "pipe" });
  servers.push(server);
  await until(async () => (await fetch(url + "/healthz")).ok);
  const get = async (path: string) => { const r = await fetch(`${url}/${path}`); return { status: r.status, body: await r.json() as any }; };
  const post = (path: string, body: unknown) => fetch(`${url}/api/${path}`, { method: "POST", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  // The page against this server. `down` names the requests that fail; `cards` are added to the board answer.
  const down = new Set<string>(), cards: any[] = [];
  const open = async (stored: string[] = []) => {
    const r = await mount(null, false, {}, (w) => {
      w.sessionStorage.setItem("b:open", JSON.stringify(stored));
      w.fetch = async (path: string, init?: any) => {
        if ([...down].some((d) => String(path).startsWith(d))) return { ok: false, status: 500, json: async () => ({ error: "boom" }) };
        const res = await fetch(`${url}/${path}`, init);
        if (!String(path).startsWith("board.json")) return res;
        const b: any = await res.json();
        b.needs_you.push(...cards);
        return { ok: true, status: 200, json: async () => b, text: async () => JSON.stringify(b) };
      };
    });
    const w = r.window, d = w.document;
    const click = (el: any) => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    const text = () => String(d.getElementById("root").textContent);
    const button = (label: string) => [...d.querySelectorAll("button")].find((x: any) => x.textContent.trim() === label);
    const shows = (s: string) => until(() => text().includes(s));
    const refresh = async () => {
      const seen = r.urls.filter((u) => u.startsWith("board.json")).length;
      w.__streams.at(-1).onmessage({ data: "1" });
      await until(() => r.urls.filter((u) => u.startsWith("board.json")).length > seen);
      await new Promise((done) => setTimeout(done, 50));
    };
    const asked = (start: string) => r.urls.filter((u) => u.startsWith(start)).length;
    return { ...r, d, click, text, button, shows, refresh, asked };
  };
  return { ...f, get, post, open, down, cards };
}

const KEY = "arch:done1:2026-11-20T10:00:00Z";
const row = (p: any) => p.d.querySelector('[aria-controls="sqd-' + KEY + '"]');

test("the regular answer holds no closed squad's document text and no unnamed prerequisite", async () => {
  const f = await rig();
  const b = (await f.get("board.json")).body;
  expect(b.archived.map((a: any) => [a.topic, a.file])).toEqual([["done1", "done1.json"]]);
  expect(Object.keys(b.archived[0]).filter((k) => ["debrief", "plans", "try_it"].includes(k))).toEqual([]);
  expect(JSON.stringify(b)).not.toMatch(/DEBRIEF-TEXT|PLAN-TEXT|TRY-TEXT/);
  expect(b.prerequisites).toEqual([]);
  const one = await f.get("api/closed-squad?project=p&file=done1.json");
  expect([one.status, one.body.debrief, one.body.plans[0].markdown, one.body.try_it.markdown]).toEqual([200, "DEBRIEF-TEXT", "PLAN-TEXT", "TRY-TEXT"]);
  expect((await f.get("api/closed-squad?project=other&file=done1.json")).status).toBe(403);
  expect((await f.get("api/closed-squad?project=p&file=gone.json")).status).toBe(404);
  expect((await f.get("api/closed-squad?project=p")).status).toBe(400);
  expect((await f.get("api/prerequisites")).body.prerequisites.map((r: any) => r.ref)).toContain("owner/repo#12");
});

test("an open closed squad says Loading, keeps its text across a refresh and is read again after a reload", async () => {
  const f = await rig();
  const p = await f.open();
  expect(p.asked("api/closed-squad")).toBe(0);
  p.click(row(p));
  await p.shows("Loading…");
  await p.shows("first-plan");
  p.click(p.d.querySelector('[title="the squad\'s debrief"]'));
  await p.shows("DEBRIEF-TEXT");
  // A changed board, so the page redraws from new data.
  f.cards.push({ squad: "_studio", label: "p", kind: "studio", id: "note-1", options: ["Mark read"], title: "A new card", text: "NEW-CARD", age_min: 1 });
  await p.refresh();
  await p.shows("NEW-CARD");
  expect(p.text()).toContain("DEBRIEF-TEXT");
  expect(p.text()).toContain("first-plan");
  expect(p.text()).not.toContain("Loading…");
  expect(p.asked("api/closed-squad")).toBe(1);
  const again = await f.open([KEY]);
  await again.shows("first-plan");
  expect(again.asked("api/closed-squad")).toBe(1);
  expect(p.errors.concat(again.errors)).toEqual([]);
});

test("a failed read of a closed squad offers Retry and never says there is no debrief", async () => {
  const f = await rig();
  f.down.add("api/closed-squad");
  const p = await f.open([KEY]);
  await p.shows("Could not load: boom");
  expect(p.text()).not.toContain("no debrief");
  f.down.clear();
  p.click(p.button("Retry"));
  await p.shows("first-plan");
  expect(p.text()).not.toContain("Could not load");
});

test("Open on a debrief card reads the closed squad's debrief, with Retry when that fails", async () => {
  const f = await rig();
  f.cards.push({ squad: "_studio", label: "p", kind: "studio", id: "sweep-debrief-done1-1", debrief: "done1", options: ["Mark read"], title: "Debrief: done1", text: "CARD-TEXT", age_min: 1 });
  f.down.add("api/closed-squad");
  const p = await f.open();
  p.click(p.d.querySelector('.qnote [data-ev="open-debrief"]'));
  await p.shows("Could not load: boom");
  f.down.clear();
  p.click(p.button("Retry"));
  await p.shows("DEBRIEF-TEXT");
});

test("the dependency picker reads its list when opened; a paused unit still names and links what it waits for", async () => {
  const f = await rig();
  f.down.add("api/prerequisites");
  const p = await f.open(["p/one"]);
  p.click(await until(() => p.button("Wait for dependencies")));
  await p.shows("Could not load: boom");
  expect(p.text()).not.toContain("No tracked prerequisites yet.");
  f.down.clear();
  p.click(p.button("Retry"));
  await p.shows("owner/repo#12");
  // Opened again with a list on hand, a failed read still says so and offers Retry.
  f.down.add("api/prerequisites");
  p.click(p.d.querySelector(".dlg-x, [aria-label=\"Close\"]") ?? p.button("Close"));
  p.click(await until(() => p.button("Wait for dependencies")));
  await p.shows("Could not load: boom");
  expect(p.text()).toContain("owner/repo#12");
  expect(p.button("Retry")).toBeTruthy();
  f.down.clear();
  p.click(p.button("Retry"));
  await until(() => !p.text().includes("Could not load"));
  const target = { scope: "member", project: "p", topic: "one", wt: f.wt };
  expect((await f.post("pause", { ...target, prerequisites: [{ kind: "pr", project: "p", ref: "owner/repo#12" }] })).status).toBe(200);
  expect((await f.get("board.json")).body.prerequisites.map((r: any) => r.ref)).toEqual(["owner/repo#12"]);
  const after = await f.open(["p/one"]);
  await until(() => after.d.querySelectorAll('a[href="https://github.com/owner/repo/pull/12"]').length);
  expect(after.text()).toContain("waits for owner/repo#12");
  expect(after.asked("api/prerequisites")).toBe(0);
});
