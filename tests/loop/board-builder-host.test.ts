// board-builder-host.test.ts — side-loop-host U41: the board says where a Builder runs, and a live Builder whose
// activity state was not read is not "no Builder".
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { open } from "../../bin/loop/core/store.ts";
import { mount } from "./board-mount.ts";
import { buildBoard } from "../../bin/board/board-data.ts";

const REPO = join(import.meta.dir, "..", "..");
const NOW = Math.floor(Date.now() / 1000);
const roots: string[] = [];
const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

// A squad with one dispatched unit u1 whose Builder runs on `host` (wt `<host>::/w/u1`) with the given worker row.
function rig(host: string | null, worker: Record<string, unknown> | null) {
  for (const k of Object.keys(process.env)) if (/^(DS_|ORCA_)/.test(k)) delete process.env[k];
  const root = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "bldhost-")); roots.push(root);
  const conv = mkdtempSync(join(tmpdir(), "bldhost-conv-")); roots.push(conv);
  cpSync(join(REPO, "conventions"), conv, { recursive: true });
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  const s = open(root);
  importConfig(s, root, conv);
  s.upsert("projects", { label: "p" }, { observed_at: NOW });
  const wt = `${host ?? "local"}::/w/u1`;
  if (host) s.upsert("hosts", { name: host }, { status: "accepted", public_key: "k", requested_at: NOW - 600, last_seen_at: NOW - 5 });
  const doc = { topic: "one", members: [{ role: "builder", suffix: "u1", wt }], units: [{ slug: "u1", status: "dispatched", builder_wt: wt, title: "t" }], waiting_on_you: [] };
  s.upsert("squads", { project: "p", topic: "one" }, { status: "running", doc, observed_at: NOW, updated_at: NOW });
  s.upsert("members", { id: 1 }, { project: "p", squad: "one", role: "builder", suffix: "u1", wt, ...(host ? { host } : {}), want: "running", status: "running", observed_at: NOW, updated_at: NOW });
  s.upsert("units", { project: "p", squad: "one", slug: "u1" }, { status: "dispatched", builder_wt: wt, tier: "standard", ord: 1, observed_at: NOW, updated_at: NOW });
  if (worker) s.upsert("observed_workers", { project: "p", wt }, { observed_at: NOW, ...worker });
  const b = buildBoard("p", "", root) as any;
  const card = b.flow.cards.find((c: any) => c.slug === "u1");
  const unit = b.squads.find((q: any) => q.topic === "one").units.find((u: any) => u.slug === "u1");
  const member = b.squads.find((q: any) => q.topic === "one").members.find((m: any) => m.suffix === "u1");
  return { card, unit, member, b, root };
}

test("a Builder on a side host: the card and the unit carry the host; one on main shows nothing", () => {
  const side = rig("macbook-pro", { state: "unknown", presence: "running", walk: "running" });
  expect(side.card.host).toBe("macbook-pro");
  expect(side.unit.host).toBe("macbook-pro");
  const main = rig(null, { state: "working" });
  expect(main.card).not.toHaveProperty("host");
  expect(main.unit).not.toHaveProperty("host");
});

test("running with state unknown is building, not stuck · no Builder", () => {
  const f = rig("macbook-pro", { state: "unknown", presence: "running", walk: "running" });
  expect(f.card.no_builder).toBe(false);
  expect(f.card.why ?? "").not.toContain("no Builder");
  expect(f.unit.state).toBe("building");
  expect(f.member.state).toBe("running · state not read");
});

test("unknown with no worker row at all is still stuck · no Builder", () => {
  const f = rig("macbook-pro", null);
  expect(f.card.no_builder).toBe(true);
  expect(f.card.why).toBe("stuck · no Builder");
});

test("the page: the flow card says `on macbook-pro`, and the details window's Runs on row ends with it", async () => {
  const f = rig("macbook-pro", { state: "unknown", presence: "running", walk: "running" });
  const page = await mount(f.b, false);
  try {
    const w = page.window, doc = w.document;
    const card = doc.querySelector(".fcard") as any;
    expect(card?.textContent).toContain("on macbook-pro");
    expect(card?.textContent).not.toContain("no Builder");
    card.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await new Promise((res) => setTimeout(res, 40));
    const runs = [...doc.querySelectorAll(".ud-runs, .fcd-runs")].map((e: any) => e.textContent).join("|");
    expect(runs).toContain("· on macbook-pro");
    expect(page.errors).toEqual([]);
  } finally {
    await page.window.happyDOM.close();
  }
});
