// A unit's pictures on the board: the served board lists and serves them, and the unit's details show them.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBoard } from "../../bin/board/board-data.ts";
import { savePictures } from "../../bin/lib/unit-pictures.ts";
import { open } from "../../bin/loop/core/store.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { mount, until } from "./board-mount";

const REPO = join(import.meta.dir, "..", "..");
const NOW = Math.floor(Date.now() / 1000);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const roots: string[] = [], procs: Bun.Subprocess[] = [];
const saved = { ...process.env };
afterEach(() => {
  for (const p of procs.splice(0)) p.kill();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** A store with one squad and two units; u1 has a picture. */
function rig() {
  for (const k of Object.keys(process.env)) if (/^(DS_|ORCA_)/.test(k)) delete process.env[k];
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-pictures-"))); roots.push(tmp);
  const root = join(tmp, "state"), conv = join(tmp, "conventions"), wt = join(tmp, "wt");
  cpSync(join(REPO, "conventions"), conv, { recursive: true });
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  mkdirSync(wt);
  const s = open(root);
  importConfig(s, root, conv);
  s.upsert("projects", { label: "p" }, { observed_at: NOW });
  const units = ["u1", "u2"].map((slug) => ({ slug, status: "dispatched", title: `Made-up unit ${slug}` }));
  s.upsert("squads", { project: "p", topic: "one" }, { status: "running", doc: { topic: "one", members: [], units, waiting_on_you: [] }, observed_at: NOW, updated_at: NOW });
  units.forEach((u, i) => s.upsert("units", { project: "p", squad: "one", slug: u.slug }, { status: "dispatched", doc: u, tier: "standard", ord: i + 1, observed_at: NOW, updated_at: NOW }));
  writeFileSync(join(wt, "after.png"), PNG);
  savePictures(root, "p", "one", "u1", wt, wt, ["after.png"]);
  return { root };
}

function freePort(): number {
  const l = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = l.port;
  l.stop(true);
  return port;
}

async function serve(root: string): Promise<string> {
  const port = freePort(), base = `http://127.0.0.1:${port}`;
  procs.push(Bun.spawn([process.execPath, join(REPO, "bin/board/board-server.ts"), "127.0.0.1", String(port), join(REPO, "web/board.html"), join(REPO, "bin/board/board-data.ts")],
    { env: { ...process.env, DS_STATE_ROOT: root } as Record<string, string>, stdout: "ignore", stderr: "ignore" }));
  for (let i = 0; i < 200; i++) { try { if ((await fetch(base + "/healthz")).ok) return base; } catch { /* not up yet */ } await Bun.sleep(20); }
  throw new Error("the board did not start");
}

const LIST = [{ name: "1-after.png", url: "page/p/pages/one/pictures/u1/1-after.png" }];

test("the board lists a unit's pictures, serves their bytes and serves no dot-dot path", async () => {
  const base = await serve(rig().root);
  const list = async (q: string) => { const r = await fetch(`${base}/api/unit-pictures?${q}`); return [r.status, ((await r.json()) as any).pictures]; };
  expect(await list("project=p&topic=one&unit=u1")).toEqual([200, LIST]);
  expect(await list("project=p&topic=one&unit=u2")).toEqual([200, []]);
  for (const bad of ["..", "%2e%2e%2fu1", ".new-x"]) expect((await list(`project=p&topic=one&unit=${bad}`))[0]).toBe(400);
  const img = await fetch(`${base}/${LIST[0].url}`);
  expect([img.status, img.headers.get("content-type")]).toEqual([200, "image/png"]);
  expect(Buffer.from(await img.arrayBuffer())).toEqual(PNG);
  expect((await fetch(`${base}/page/p/pages/one/pictures/u1/%2e%2e%2fu1%2f1-after.png`)).status).toBe(404);
});

/** The details window of `slug`, mounted on the store's board; returns the pictures' addresses. */
async function details(root: string, slug: string): Promise<string[]> {
  const r = await mount({ ...buildBoard("p", "", root), page_version: "v1" }, false, { "api/unit-pictures?project=p&topic=one&unit=u1": { pictures: LIST } });
  const w = r.window, doc = w.document;
  const click = async (sel: () => any) => (await until(sel)).dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  try {
    await click(() => doc.querySelector(".row.squad"));
    await click(() => [...doc.querySelectorAll("button.unit-open")].find((e: any) => e.textContent === slug));
    await until(() => doc.querySelector(".ud-status"));
    await until(() => r.urls.some((u) => u.startsWith("api/unit-pictures")));
    if (slug === "u1") await until(() => doc.querySelectorAll(".ud-pics img").length);
    else await new Promise((done) => setTimeout(done, 200));
    expect(r.errors.filter((e) => !e.includes("mermaid"))).toEqual([]);   // happy-dom loads no CDN script
    return [...doc.querySelectorAll(".ud-pics img")].map((e: any) => e.getAttribute("src"));
  } finally { await w.happyDOM.close(); }
}

test("the unit's details show its picture", async () => {
  expect(await details(rig().root, "u1")).toEqual([LIST[0].url]);
});

test("a unit without pictures has no pictures row", async () => {
  expect((await details(rig().root, "u2")).length).toBe(0);
});
