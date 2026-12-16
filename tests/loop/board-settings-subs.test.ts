// board-settings-subs.test.ts — the long categories are split under sub-headings, search reads a setting's readable
// title, and the Notifications page is rows like every other page.
import { afterAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIMIT_GROUPS, limitGroup, limitsJson } from "../../bin/board/board-data.ts";
import { open as openStore } from "../../bin/loop/core/store.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { mount, until } from "./board-mount";

const ROOT = join(import.meta.dir, "..", "..");
const keys = readFileSync(join(ROOT, "conventions/limits.conf"), "utf8").split("\n")
  .filter((l) => l.trim() && !/^\s*#/.test(l)).map((l) => l.trim().split(/\s+/)[0]);
const inSub = (s: { keys?: string[]; prefixes?: string[] }, k: string) => !!(s.keys?.includes(k) || s.prefixes?.some((p) => k.startsWith(p)));

test("Agents & nudges and the other long categories have sub-headings", () => {
  const split = LIMIT_GROUPS.filter((g) => g.subs);
  expect(split.map((g) => g.slug)).toEqual(["context", "models", "agents", "board"]);
  for (const g of split) expect([g.slug, g.subs!.length >= 3 && g.subs!.length <= 5]).toEqual([g.slug, true]);
});
test("every key of a split category is in exactly one sub-section", () => {
  const wrong: string[] = [];
  for (const g of LIMIT_GROUPS.filter((x) => x.subs)) {
    for (const k of keys.filter((k) => limitGroup(k) === g.name)) {
      const n = g.subs!.filter((s) => inSub(s, k)).length;
      if (n !== 1) wrong.push(`${k} is in ${n} sub-sections of ${g.name}`);
    }
    for (const k of g.subs!.flatMap((s) => s.keys ?? [])) if (!keys.includes(k) || limitGroup(k) !== g.name) wrong.push(`${k} is listed under ${g.name} and is not its key`);
  }
  expect(wrong).toEqual([]);
});

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
function realLimits() {
  const d = mkdtempSync(join(tmpdir(), "setsub-")); temps.push(d);
  const state = join(d, "state"), conv = join(d, "conv");
  mkdirSync(join(state, "p", "squads"), { recursive: true });
  cpSync(join(ROOT, "conventions"), conv, { recursive: true });
  importConfig(openStore(state), state, conv);
  return limitsJson("p", state)!;
}
const REAL = realLimits();

test("limitsJson names each row's sub-section and orders a category's rows as the sub-headings go", () => {
  const rows = REAL.limits as any[];
  expect(rows.find((l) => l.key === "max_builders").sub).toBe("Seats & working hours");
  expect(rows.find((l) => l.key === "expected_checks").sub).toBeUndefined();
  const agents = LIMIT_GROUPS.find((g) => g.slug === "agents")!;
  expect([...new Set(rows.filter((l) => l.group === agents.name).map((l) => l.sub))]).toEqual(agents.subs!.map((s) => s.name));
});

async function open(hash: string, api: any, backend = "orca") {
  const board = { ...JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8")), project: "p", page_version: "v1", backend };
  const r = await mount(board, false, { "api/limits": api }, (w) => { w.location.hash = hash; (w as any).Notification = class { static permission = "default"; static requestPermission = async () => "default"; }; Object.defineProperty(w, "isSecureContext", { value: true, configurable: true }); w.happyDOM.setViewport({ width: 1280, height: 800 }); });
  const w = r.window, doc = w.document as any;
  const all = (sel: string) => [...doc.querySelectorAll(sel)] as any[];
  // The page's headings and rows in the order they are drawn.
  const drawn = (scope = "#settings") => all(`${scope} .srows-sub, ${scope} .srow`).map((e) => e.classList.contains("srow") ? e.getAttribute("data-key") : "# " + e.textContent);
  const type = async (value: string) => {
    const box = doc.querySelector('#settings input[aria-label="Search settings"]');
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value")!.set!.call(box, value);
    box.dispatchEvent(new w.Event("input", { bubbles: true })); await new Promise((res) => setTimeout(res, 40));
  };
  return { r, w, doc, all, drawn, type };
}
const run = (name: string, hash: string, api: any, body: (p: Awaited<ReturnType<typeof open>>) => Promise<void>) =>
  test(name, async () => {
    const p = await open(hash, api);
    try { await body(p); expect(p.r.errors).toEqual([]); } finally { await p.w.happyDOM.close(); }
  });

const row = (key: string, extra: any = {}) => ({ group: "Agents & nudges", key, comment: "a setting", value: "1", source: "default", env: "", ...extra });
const API = { groups: ["Agents & nudges"], group_slugs: { "Agents & nudges": "agents" }, limits: [
  row("max_builders", { sub: "Seats" }), row("stale_min", { sub: "Idle agents" }), row("loose_key"), row("focus_squad", { sub: "Seats" }),
  row("restart_rss_gb", { host: true, sub: "Idle agents", comment: "[host] memory" }),
] };

run("a category page draws its sub-headings, the rows without one first, each list labelled by its heading", "#settings/agents", API, async (p) => {
  await until(() => p.all("#settings .srow").length > 0);
  expect(p.drawn()).toEqual(["loose_key", "# Seats", "max_builders", "focus_squad", "# Idle agents", "stale_min"]);
  expect(p.all("#settings .srows").map((l) => l.getAttribute("role"))).toEqual(["list", "list", "list"]);
});

run("search shows the same sub-headings, and host rows last under their own heading without one", "#settings/agents", API, async (p) => {
  await until(() => p.all("#settings .srow").length > 0);
  await p.type("memory");
  expect(p.drawn(".set-hosthits")).toEqual(["restart_rss_gb"]);
  await p.type("min");
  expect(p.drawn(".set-results")).toEqual(["# Idle agents", "stale_min"]);
});

run("search finds a setting by its readable title", "#settings/agents", { ...API, limits: [...API.limits, row("reset_auto_use_h", { comment: "x" })] }, async (p) => {
  await until(() => p.all("#settings .srow").length > 0);
  await p.type("use (hours)");
  expect(p.drawn(".set-results")).toEqual(["reset_auto_use_h"]);
});

run("searching max builders finds max_builders, and a host key shows under Host with its badge", "#settings/agents", REAL, async (p) => {
  await until(() => p.all("#settings .srow").length > 0);
  await p.type("max builders");
  expect(p.drawn(".set-results")).toContain("max_builders");
  await p.type("restart_rss_gb");
  expect(p.doc.querySelector(".set-hosthits .set-h").textContent).toBe("Host (every project) · 1 match");
  expect(p.doc.querySelector('.set-hosthits .srow[data-key="restart_rss_gb"] .srow-scope').textContent).toBe("Host · every project");
  await p.type("zzzz nothing");
  expect(p.doc.querySelector("#settings .set-results").textContent).toContain("No setting matches");
});

run("the Notifications page is rows: the switch, the sound note and herdr_sound, with no table frame", "#settings/notifications",
  { groups: ["Notifications"], group_slugs: { Notifications: "notifications" }, limits: [row("herdr_sound", { group: "Notifications", value: "on", allowed: ["on", "off"] })] }, async (p) => {
  await until(() => p.doc.querySelector('#settings .srow[data-key="herdr_sound"]'));
  expect(p.all("#settings #pane-panel .srow").map((r) => r.id || r.getAttribute("data-key"))).toEqual(["set-notify", "set-orca-sound", "herdr_sound"]);
  expect(p.all("#set-notify .srow-ctl button").map((b) => b.textContent)).toEqual(["Off", "Silent", "On"]);
  expect(p.doc.querySelector("#set-notify .srow-title").textContent).toBe("Desktop notifications");
  expect(p.all("#settings #pane-panel table, #settings #pane-panel .set-note")).toEqual([]);
});
