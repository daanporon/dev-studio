// The header's project picker: board-data's `boards` field (from the services rows) and the page's menu.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBoard } from "../../bin/board/board-data.ts";
import { open } from "../../bin/loop/core/store.ts";
import { mount } from "./board-mount";

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "boardpick-")); roots.push(root);
  const s = open(root);
  for (const p of ["alpha", "beta", "gamma", "zzdemo"]) {
    mkdirSync(join(root, p), { recursive: true }); writeFileSync(join(root, p, "dispatcher.json"), "{}");
    s.upsert("projects", { label: p }, { observed_at: 1 });
  }
  const svc = (project: string, topic: string, port: number, status: string) =>
    s.upsert("services", { name: "board", project, topic }, { port, status, observed_at: 1, updated_at: 1 });
  svc("alpha", "", 9101, "running");
  svc("beta", "", 9102, "stopped");      // gamma has no row at all
  svc("zzdemo", "", 9103, "running");    // a test project
  svc("alpha", "squad-x", 9104, "running"); // a squad-scoped board
  s.close();
  return root;
}

test("boards: ports, running, current; test projects and squad rows left out", () => {
  const b = buildBoard("alpha", "", fixture()) as any;
  expect(b.boards).toEqual([
    { label: "alpha", port: 9101, running: true, current: true },
    { label: "beta", port: 9102, running: false, current: false },
    { label: "gamma", port: null, running: false, current: false },
  ]);
});

test("a running all-projects board is listed first, and is current on its own page", () => {
  const root = fixture();
  const s = open(root); s.upsert("services", { name: "board", project: "", topic: "" }, { port: 9100, status: "running", observed_at: 1, updated_at: 1 }); s.close();
  expect((buildBoard("alpha", "", root) as any).boards[0]).toEqual({ label: null, port: 9100, running: true, current: false });
  expect((buildBoard("", "", root) as any).boards[0]).toEqual({ label: null, port: 9100, running: true, current: true });
});

const empty = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/board-empty.json"), "utf8"));
const page = { ...empty, project: "alpha", project_url: "https://github.com/example-owner/example-repo", page_version: "v1", squads: [], archived: [],
  flow: { ...empty.flow, cards: [], merged: [] }, gh: { ...(empty.gh || {}), ok: false },
  boards: [{ label: "alpha", port: 9101, running: true, current: true }, { label: "beta", port: 9102, running: true, current: false },
    { label: "delta", port: null, running: false, current: false }] };

test("the name opens a menu of links; the arrow alone goes to GitHub", async () => {
  const r = await mount(page, false);
  try {
    const doc = r.window.document;
    const meta = doc.querySelector(".hdr .meta")!;
    expect(meta.querySelector("a.plink")?.getAttribute("href")).toBe("https://github.com/example-owner/example-repo");
    expect(meta.querySelector("a.plink")?.textContent?.trim()).toBe("↗");
    expect(doc.querySelector(".pick-menu")).toBeNull();
    const btn = meta.querySelector("button.pick-btn")!;
    expect(btn.textContent).toContain("alpha");
    btn.dispatchEvent(new r.window.MouseEvent("click", { bubbles: true }));
    await new Promise((x) => setTimeout(x, 30));
    const rows = [...doc.querySelectorAll(".pick-menu .row")] as any[];
    expect(rows.map((x) => x.textContent)).toEqual(["alpha ✓", "beta", "delta"]);
    expect(rows[0].tagName).toBe("SPAN");
    expect(rows[1].getAttribute("href")).toBe("http://localhost:9102/");
    expect(rows[2].tagName).toBe("SPAN");
    expect(rows[2].getAttribute("title")).toContain("bin/board/board.sh delta --serve");
    expect(r.errors).toEqual([]);
  } finally { await r.window.happyDOM.close(); }
});

test("with no other board the name is plain text", async () => {
  const r = await mount({ ...page, boards: [page.boards[0]] }, false);
  try {
    const meta = r.window.document.querySelector(".hdr .meta")!;
    expect(meta.querySelector("button.pick-btn")).toBeNull();
    expect(meta.textContent).toContain("alpha");
    expect(meta.querySelector("a.plink")?.getAttribute("href")).toBe("https://github.com/example-owner/example-repo");
  } finally { await r.window.happyDOM.close(); }
});
