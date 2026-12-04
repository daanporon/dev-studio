// board-settings-page.test.ts — settings-screen-layout-redesign U1: Settings is a full-window page with a left menu
// (a drawer under 900px) in place of the popup. The real page runs in happy-dom.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const ROOT = join(import.meta.dir, "..", "..");
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const LIMITS = [{ group: "Review", key: "review_rounds", comment: "how many rounds", value: "3", source: "default", env: "" }];
const SECTIONS = [["general", "General"], ["roles", "Roles"], ["skills", "Skills"], ["pins", "Pins"], ["accounts", "Accounts"], ["hosts", "Hosts"], ["doctor", "Doctor"], ["mcp", "MCP"], ["import", "Import"], ["danger", "Danger zone"]];

async function start({ width = 1280, hash = "", extra = {} }: { width?: number; hash?: string; extra?: any } = {}) {
  const board = { ...JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8")), project: "p", page_version: "v1", ...extra };
  const r = await mount(board, false, { "api/limits": { limits: LIMITS, groups: ["Review"] } }, (w) => {
    w.happyDOM.setViewport({ width, height: 800 });
    if (hash) w.location.hash = hash;
    // The other sections' reads never answer, so each stays on its loading line.
    const f = w.fetch;
    w.fetch = (url: string, init?: any) => (String(url).startsWith("api/") && !/^api\/(limits|messages)/.test(String(url)) ? new Promise(() => {}) : f(url, init));
  });
  const w = r.window, doc = w.document;
  const $ = (sel: string) => doc.querySelector(sel) as any;
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await tick(); };
  const esc = async (el: any = doc.body) => { el.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await tick(); };
  const item = (name: string) => [...doc.querySelectorAll("#settings .set-tab")].find((b: any) => b.textContent === name) as any;
  const current = () => [...doc.querySelectorAll('#settings [aria-current="page"]')].map((b: any) => b.textContent);
  const gear = () => $(".set-open");
  const type = async (el: any, value: string) => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new w.Event("input", { bubbles: true })); await tick();
  };
  // Counts the calls that move through history, and runs them.
  const calls: string[] = [];
  for (const k of ["pushState", "back", "go"]) { const f = w.history[k].bind(w.history); w.history[k] = (...a: any[]) => { calls.push(k === "go" ? "go " + a[0] : k); return f(...a); }; }
  return { r, w, doc, $, click, esc, item, current, gear, type, calls };
}
const run = (name: string, opts: Parameters<typeof start>[0], body: (p: Awaited<ReturnType<typeof start>>) => Promise<void>) =>
  test(name, async () => {
    const p = await start(opts);
    try { await body(p); expect(p.r.errors).toEqual([]); } finally { await p.w.happyDOM.close(); }
  });

run("the page has no dimmed backdrop, no backdrop-click close, and hides the board under it", {}, async (p) => {
  await p.click(p.gear());
  await p.click(p.$("#settings"));
  expect(p.$("#settings")).not.toBeNull();
  const css = readFileSync(join(ROOT, "web/board.html"), "utf8");
  expect(css).toContain(".modal#settings{padding:0;align-items:stretch;background:var(--bg)}");
  expect(css).toContain(".wrap.set-on>:not(#settings):not(.modal):not(.toast){visibility:hidden}");
  expect(p.$(".wrap").classList.contains("set-on")).toBe(true);
  expect(p.$('#settings .mbox[role="dialog"] .mclose').textContent).toBe("← Back to board");
});

run("the menu has the three headings and every section", { extra: { project: "demo" } }, async (p) => {
  await p.click(p.gear());
  const nav = p.$("#settings nav");
  expect([...nav.querySelectorAll(".set-head")].map((e: any) => e.textContent)).toEqual(["demo", "Squads", "This machine"]);
  expect([...nav.querySelectorAll(".set-tab")].map((e: any) => e.textContent)).toEqual(SECTIONS.map(([, l]) => l));
  expect(p.$("#settings-export").getAttribute("href")).toBe("api/settings-export?project=demo");
  expect(p.$("#settings-export").className).toBe("set-link");
});

run("each #settings/<tab> and import selects its section; an unknown name falls to General", {}, async (p) => {
  for (const [key, label] of [...SECTIONS].reverse()) {
    p.w.location.hash = "#settings/" + key; await tick();
    expect(p.current()).toEqual([label]);
    expect(p.$("#settings .set-title").textContent).toBe(label);
  }
  p.w.location.hash = "#settings/roles"; await tick();
  p.w.location.hash = "#settings/limits"; await tick();
  expect(p.current()).toEqual(["General"]);
});

run("⚙ adds one history entry, section switches none, and Back to board goes back through it", {}, async (p) => {
  const n = p.w.history.length;
  await p.click(p.gear());
  expect(p.w.history.length).toBe(n + 1);
  for (const name of ["Roles", "Hosts", "Import", "Doctor"]) await p.click(p.item(name));
  expect(p.w.location.hash).toBe("#settings/doctor");
  expect(p.w.history.length).toBe(n + 1);
  await p.click(p.$("#settings .mclose"));
  expect(p.calls).toEqual(["pushState", "back"]);
  expect(p.$("#settings")).toBeNull();
  expect(p.w.location.hash).toBe("");
  expect(p.doc.activeElement).toBe(p.gear());
});

run("the browser's back button returns to the board from any section", {}, async (p) => {
  await p.click(p.gear());
  await p.click(p.item("Pins"));
  p.w.history.back(); await tick(80);
  expect(p.$("#settings")).toBeNull();
  expect(p.doc.activeElement).toBe(p.gear());
});

run("a link that changed the address is left with history.back too", {}, async (p) => {
  p.w.location.hash = "#settings/accounts"; await tick();
  await p.click(p.item("Roles"));
  await p.esc();
  expect(p.calls).toEqual(["back"]);
  expect(p.$("#settings")).toBeNull();
});

run("a page loaded on a Settings address is left by clearing the hash", { hash: "#settings/hosts" }, async (p) => {
  expect(p.current()).toEqual(["Hosts"]);
  await p.click(p.$("#settings .mclose"));
  expect(p.calls).toEqual([]);
  expect(p.$("#settings")).toBeNull();
  expect(p.w.location.hash).toBe("");
});

run("a General draft survives a section switch", {}, async (p) => {
  await p.click(p.gear());
  const d = p.$("#settings details.set-cat");
  d.open = true; d.dispatchEvent(new p.w.Event("toggle")); await tick();
  const input = () => p.$("#settings details.set-cat tbody input");
  await p.type(input(), "7");
  await p.click(p.item("Roles"));
  expect(p.$("#settings .set-general").hidden).toBe(true);
  expect(p.$('#settings input[aria-label="Search settings"]')).toBeNull();
  await p.click(p.item("General"));
  expect(p.$("#settings .set-general").hidden).toBe(false);
  expect(input().value).toBe("7");
});

run("going back to General reads its rows again and keeps the unsaved edit", {}, async (p) => {
  await p.click(p.gear());
  const d = p.$("#settings details.set-cat");
  d.open = true; d.dispatchEvent(new p.w.Event("toggle")); await tick();
  const input = () => p.$("#settings details.set-cat tbody input");
  await p.type(input(), "7");
  await p.click(p.item("Roles"));
  const base = p.w.fetch;
  p.w.fetch = (url: string, init?: any) => (String(url).startsWith("api/limits") ? Promise.resolve({ ok: true, status: 200, json: async () => ({ limits: [...LIMITS, { ...LIMITS[0], key: "added_since" }], groups: ["Review"] }) }) : base(url, init));
  await p.click(p.item("General"));
  expect(p.$("#settings .set-general").textContent).toContain("added_since");
  expect(input().value).toBe("7");
});

run("Esc with another dialog over Settings leaves Settings open", {}, async (p) => {
  await p.click(p.gear());
  const other = p.doc.createElement("div"); other.className = "modal"; p.doc.body.appendChild(other);
  await p.esc();
  expect(p.$("#settings")).not.toBeNull();
  other.remove();
  await p.esc();
  expect(p.$("#settings")).toBeNull();
});

run("Esc takes an open dialog first, then the drawer, then the search word, then leaves", { width: 375, extra: { account_kinds: [{ agent: "claude", label: "Claude" }] } }, async (p) => {
  await p.click(p.gear());
  await p.click(p.item("Accounts"));
  await p.click(p.$("#settings button.acct-add"));
  await p.esc();
  expect(p.$("#settings .acct-dlg")).toBeNull();
  expect(p.$("#settings")).not.toBeNull();
  await p.click(p.$("#settings .set-burger"));
  await p.click(p.$("#settings .set-burger"));
  await p.esc();
  expect(p.$("#settings .set-burger").getAttribute("aria-expanded")).toBe("false");
  expect(p.$("#settings")).not.toBeNull();
  await p.click(p.$("#settings .set-burger"));
  await p.click(p.item("General"));
  await p.type(p.$('#settings input[aria-label="Search settings"]'), "rounds");
  await p.click(p.$("#settings .set-burger"));
  await p.esc();
  expect(p.$('#settings input[aria-label="Search settings"]').value).toBe("rounds");
  await p.esc();
  expect(p.$('#settings input[aria-label="Search settings"]').value).toBe("");
  expect(p.$("#settings")).not.toBeNull();
  await p.esc();
  expect(p.$("#settings")).toBeNull();
});

run("under 900px a plain #settings opens on the drawer; ☰ toggles it and a section or the dim closes it", { width: 375 }, async (p) => {
  await p.click(p.gear());
  const burger = () => p.$("#settings .set-burger"), main = () => p.$("#settings .set-main");
  const state = () => [burger().getAttribute("aria-expanded"), p.$("#settings nav").classList.contains("open"), main().hasAttribute("inert")];
  expect(state()).toEqual(["true", true, true]);
  expect(p.doc.activeElement).toBe(p.item("General"));
  await p.click(p.item("Roles"));
  expect(state()).toEqual(["false", false, false]);
  expect(p.doc.activeElement).toBe(burger());
  await p.click(burger());
  expect(state()).toEqual(["true", true, true]);
  expect(p.doc.activeElement).toBe(p.item("Roles"));
  await p.click(p.$("#settings .set-dim"));
  expect(state()).toEqual(["false", false, false]);
  expect(p.doc.activeElement).toBe(burger());
});

run("under 900px a section link opens the page, not the drawer", { width: 375, hash: "#settings/pins" }, async (p) => {
  expect(p.$("#settings .set-burger").getAttribute("aria-expanded")).toBe("false");
  expect(p.current()).toEqual(["Pins"]);
});

run("a wide window opens with no drawer", {}, async (p) => {
  await p.click(p.gear());
  expect(p.$("#settings .set-burger").getAttribute("aria-expanded")).toBe("false");
  expect(p.$("#settings .set-main").hasAttribute("inert")).toBe(false);
});
