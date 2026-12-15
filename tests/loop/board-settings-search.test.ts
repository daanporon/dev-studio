// board-settings-search.test.ts — the search box of the board's Settings page: it finds General settings from every
// group, and sections by name, on whichever section is open. The real page runs in happy-dom on a three-group
// api/limits fixture.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount, until } from "./board-mount";

const ROOT = join(import.meta.dir, "..", "..");
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const row = (group: string, key: string, comment: string, value = "1", extra: any = {}) =>
  ({ group, key, comment, value, source: "default", env: "", ...extra });
const LIMITS = [
  row("Context & compaction", "auto_compact_builder", "compaction point of a builder", "80"),
  row("Context & compaction", "context_window", "the window size", "200"),
  row("Review", "review_model", "who reviews", "opus"),
  row("Review", "review_rounds", "how many rounds", "3"),
  row("Machine", "restart_rss_gb", "memory before a restart", "4", { source: "env", env: "DS_RESTART_RSS" }),
  row("Machine", "builder_host_brake", "[host] hold new builders when the machine is loaded", "off", { host: true, env: "DS_LIMIT_BUILDER_HOST_BRAKE" }),
];
const GROUPS = ["Context & compaction", "Review", "Machine"];

async function start(extra: any = {}, width = 1280) {
  const board = { ...JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8")), project: "p", page_version: "v1", ...extra };
  const r = await mount(board, false, { "api/limits": { limits: LIMITS, groups: GROUPS } }, (w) => w.happyDOM.setViewport({ width, height: 800 }));
  const w = r.window, doc = w.document;
  const posts: { url: string; body: any }[] = [];
  const base = w.fetch;
  w.fetch = async (url: string, init?: any) => {
    if (init?.method !== "POST") return base(url, init);
    posts.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  // A function waits for the element it finds; an element is clicked at once.
  const click = async (el: any) => { el = typeof el === "function" ? await until(el) : el; el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await tick(); };
  await click(() => [...doc.querySelectorAll("button")].find((b: any) => b.textContent.includes("Settings")));
  await until(() => [...doc.querySelectorAll(".set-tab")].find((b: any) => b.textContent === "Review"));   // the groups come with the limits read
  const box = () => doc.querySelector('#settings input[aria-label="Search settings"]') as any;
  // React reads a typed value through the prototype setter; a plain assignment would look unchanged to it.
  const setValue = async (el: any, value: string) => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new w.Event("input", { bubbles: true })); await tick();
  };
  const type = (q: string) => setValue(box(), q);
  // A key pressed where focus is.
  const key = async (el: any, k: string) => { el.focus?.(); el.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true })); await tick(); };
  const view = () => [...doc.querySelectorAll("#settings .set-results section")].map((d: any) => ({
    head: d.querySelector(".set-h").textContent, keys: [...d.querySelectorAll(".srow")].map((r: any) => r.getAttribute("data-key")),
  }));
  const links = () => [...doc.querySelectorAll("#settings .set-names a")].map((a: any) => a.getAttribute("href"));
  const tab = (name: string) => click(() => [...doc.querySelectorAll(".set-tab")].find((b: any) => b.textContent === name));
  const title = () => doc.querySelector("#settings .set-title")!.textContent;
  const status = () => doc.querySelector('#settings [role="status"]')!.textContent;
  return { r, w, doc, posts, click, box, type, setValue, key, view, links, tab, title, status };
}
type Page = Awaited<ReturnType<typeof start>>;
const run = (name: string, body: (p: Page) => Promise<void>, extra: any = {}, width = 1280) =>
  test(name, async () => {
    const p = await start(extra, width);
    try { await body(p); expect(p.r.errors).toEqual([]); } finally { await p.w.happyDOM.close(); }
  });

run("typing shows the matching rows of every group under their headings; Esc clears and keeps the page", async (p) => {
  await p.type("auto compact");
  expect(p.view()).toEqual([{ head: "Context & compaction · 1 of 2 match", keys: ["auto_compact_builder"] }]);
  expect(p.title()).toBe("Search");
  expect(p.doc.querySelector('#settings [aria-current="page"]')).toBeNull();
  await p.type("re"); // key, meaning and env-name hits across groups
  expect(p.view().length).toBe(2);
  await p.key(p.box(), "Escape");
  expect(p.box().value).toBe("");
  expect(p.title()).toBe("General");
  await p.key(p.doc.body, "Escape");
  expect(p.doc.getElementById("settings")).toBeNull();
});

run("a key typed on another section shows its row there; it is edited and saved from the results", async (p) => {
  await p.tab("Context & compaction");
  await p.type("review_rounds");
  expect(p.view()).toEqual([{ head: "Review · 1 of 2 match", keys: ["review_rounds"] }]);
  await p.setValue(p.doc.querySelector("#settings .set-results .srow-ctl input"), "5");
  expect(p.doc.querySelector("#settings .set-bar-n")!.textContent).toBe("1 unsaved change");
  await p.click(p.doc.querySelector("#settings .set-save"));
  expect(p.posts).toEqual([{ url: "api/limits", body: { project: "p", key: "review_rounds", value: "5" } }]);
});

// A host key is found too, last, read-only, with its badge and a link to the Host tab that edits it.
run("a host key comes after the project rows, read-only, and links to its Host tab", async (p) => {
  await p.type("machine");
  expect(p.view()).toEqual([{ head: "Machine · 1 of 1 match", keys: ["restart_rss_gb"] }, { head: "Host (every project) · 1 match", keys: ["builder_host_brake"] }]);
  const host = p.doc.querySelector('#settings .set-hosthits .srow[data-key="builder_host_brake"]') as any;
  expect([host.dataset.scope, host.querySelector(".srow-scope").textContent, host.querySelector("input, select")]).toEqual(["host", "Host · every project", null]);
  expect(host.querySelector(".srow-mean").textContent).toBe("hold new builders when the machine is loaded");
  const link = host.querySelector(".srow-ctl a");
  expect([link.getAttribute("href"), link.textContent]).toEqual(["#settings/host-machine", "Change in Machine › Host"]);
});

run("a section's name links to it, and picking one clears the word", async (p) => {
  await p.type("context");
  expect(p.links()).toEqual(["#settings/context-compaction"]);
  await p.type("pins");
  expect(p.links()).toEqual(["#settings/pins"]);
  await p.click(p.doc.querySelector("#settings .set-names a"));
  expect([p.title(), p.box().value, p.w.location.hash]).toEqual(["Pins", "", "#settings/pins"]);
  await p.type("opus");
  await p.tab("Pins"); // the section already open
  expect(p.box().value).toBe("");
});

run("no match says so, and ✕ clears and focuses the box", async (p) => {
  await p.type("zzz");
  expect(p.view()).toEqual([]);
  expect(p.status()).toBe("No setting matches “zzz”");
  await p.click(p.doc.querySelector('[aria-label="Clear search"]'));
  expect(p.box().value).toBe("");
  expect(p.doc.activeElement).toBe(p.box());
  expect(p.doc.querySelector('[aria-label="Clear search"]')).toBeNull();
});

run("/ focuses the box, except from a field", async (p) => {
  await p.tab("Review");
  const field = p.doc.querySelector("#settings .srow-ctl input") as any;
  await p.key(field, "/");
  await tick();
  expect(p.doc.activeElement).toBe(field);
  field.blur();
  await p.key(p.doc.body, "/");
  await tick();
  expect(p.doc.activeElement).toBe(p.box());
});

run("under 900px the box is in the page header, not the drawer", async (p) => {
  await p.tab("Review");
  expect(p.box().closest(".set-top")).not.toBeNull();
  expect(p.doc.querySelectorAll('#settings input[aria-label="Search settings"]').length).toBe(1);
  await p.type("compact");
  expect(p.view()[0].keys).toEqual(["auto_compact_builder", "context_window"]);
}, {}, 375);

run("with the Add account dialog open, Esc closes it", async (p) => {
  await p.tab("Accounts");
  await p.click(p.doc.querySelector("#settings button.acct-add"));
  expect(p.doc.querySelector("#settings .acct-dlg")).not.toBeNull();
  await p.key(p.doc.body, "Escape");
  expect(p.doc.querySelector("#settings .acct-dlg")).toBeNull();
  expect(p.doc.getElementById("settings")).not.toBeNull();
}, { account_kinds: [{ agent: "claude", label: "Claude" }] });
