// board-settings-page.test.ts — settings-screen-layout-redesign U1: Settings is a full-window page with a left menu
// (a drawer under 900px) in place of the popup. The real page runs in happy-dom.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount, until } from "./board-mount";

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
  // A function waits for the element it finds (the page shows rows only once its reads answer); an element is clicked at once.
  const click = async (el: any) => { el = typeof el === "function" ? await until(el) : el; el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await tick(); };
  const esc = async (el: any = doc.body) => { el.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await tick(); };
  const item = (name: string) => [...doc.querySelectorAll("#settings .set-tab")].find((b: any) => b.textContent === name) as any;
  const current = () => [...doc.querySelectorAll('#settings [aria-current="page"]')].map((b: any) => b.textContent);
  const gear = () => $(".set-open");
  const type = async (el: any, value: string) => {
    el = typeof el === "function" ? await until(el) : el;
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
  await p.click(() => p.gear());
  await p.click(() => p.$("#settings"));
  expect(p.$("#settings")).not.toBeNull();
  const css = readFileSync(join(ROOT, "web/board.html"), "utf8");
  expect(css).toContain(".modal#settings{padding:0;align-items:stretch;background:var(--bg)}");
  expect(css).toContain(".wrap.set-on>:not(#settings):not(.modal):not(.toast){visibility:hidden}");
  expect(p.$(".wrap").classList.contains("set-on")).toBe(true);
  expect([...p.doc.querySelectorAll('#settings .mbox[role="dialog"] .mclose')].map((e: any) => e.textContent)).toEqual(["✕"]);
  expect(p.$("#settings .set-back")).toBeNull();
});

run("the menu has the three headings and every section", { extra: { project: "demo" } }, async (p) => {
  await p.click(() => p.gear());
  const nav = p.$("#settings nav");
  await until(() => p.item("Review"));   // the groups come with the limits read
  expect([...nav.querySelectorAll(".set-head")].map((e: any) => e.textContent)).toEqual(["demo", "Squads", "This machine"]);
  expect([...nav.querySelectorAll(".set-tab")].map((e: any) => e.textContent)).toEqual(["General", "Review", ...SECTIONS.slice(1).map(([, l]) => l)]);
  expect(p.$("#settings-export").getAttribute("href")).toBe("api/settings-export?project=demo");
  expect(p.$("#settings-export").className).toBe("set-link");
  expect(p.item("Review").className).toBe("set-tab");   // a group is an entry like any other
  for (const e of nav.querySelectorAll(".set-tab,.set-link")) expect([e.textContent, e.firstElementChild?.matches("svg.set-ico"), e.querySelector("svg").innerHTML !== ""]).toEqual([e.textContent, true, true]);
  expect(p.$("#settings nav .set-dot")).toBeNull();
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

run("⚙ adds one history entry, section switches none, and ✕ goes back through it", {}, async (p) => {
  const n = p.w.history.length;
  await p.click(() => p.gear());
  expect(p.w.history.length).toBe(n + 1);
  for (const name of ["Roles", "Hosts", "Import", "Doctor"]) await p.click(() => p.item(name));
  expect(p.w.location.hash).toBe("#settings/doctor");
  expect(p.w.history.length).toBe(n + 1);
  await p.click(() => p.$("#settings .mclose"));
  expect(p.calls).toEqual(["pushState", "back"]);
  expect(p.$("#settings")).toBeNull();
  expect(p.w.location.hash).toBe("");
  expect(p.doc.activeElement).toBe(p.gear());
});

run("the browser's back button returns to the board from any section", {}, async (p) => {
  await p.click(() => p.gear());
  await p.click(() => p.item("Pins"));
  p.w.history.back(); await tick(80);
  expect(p.$("#settings")).toBeNull();
  expect(p.doc.activeElement).toBe(p.gear());
});

run("a link that changed the address is left with history.back too", {}, async (p) => {
  p.w.location.hash = "#settings/accounts"; await tick();
  await p.click(() => p.item("Roles"));
  await p.esc();
  expect(p.calls).toEqual(["back"]);
  expect(p.$("#settings")).toBeNull();
});

run("a page loaded on a Settings address is left by clearing the hash", { hash: "#settings/hosts" }, async (p) => {
  expect(p.current()).toEqual(["Hosts"]);
  await p.click(() => p.$("#settings .mclose"));
  expect(p.calls).toEqual([]);
  expect(p.$("#settings")).toBeNull();
  expect(p.w.location.hash).toBe("");
});

run("a group page's draft survives a section switch", {}, async (p) => {
  await p.click(() => p.gear());
  await p.click(() => p.item("Review"));
  await p.type(() => p.$("#settings table.lim input"), "7");
  await p.click(() => p.item("Roles"));
  expect(p.$("#settings table.lim")).toBeNull();
  await p.click(() => p.item("Review"));
  await until(() => p.$("#settings table.lim input")?.value === "7");
});

run("going back to a group page reads its rows again and keeps the unsaved edit", {}, async (p) => {
  await p.click(() => p.gear());
  await p.click(() => p.item("Review"));
  await p.type(() => p.$("#settings table.lim input"), "7");
  await p.click(() => p.item("Roles"));
  const base = p.w.fetch;
  p.w.fetch = (url: string, init?: any) => (String(url).startsWith("api/limits") ? Promise.resolve({ ok: true, status: 200, json: async () => ({ limits: [...LIMITS, { ...LIMITS[0], key: "added_since" }], groups: ["Review"] }) }) : base(url, init));
  await p.click(() => p.item("Review"));
  await until(() => p.$("#settings table.lim")?.textContent.includes("added_since"));
  expect(p.$("#settings table.lim input").value).toBe("7");
});

run("Esc with another dialog over Settings leaves Settings open", {}, async (p) => {
  await p.click(() => p.gear());
  const other = p.doc.createElement("div"); other.className = "modal"; p.doc.body.appendChild(other);
  await p.esc();
  expect(p.$("#settings")).not.toBeNull();
  other.remove();
  await p.esc();
  expect(p.$("#settings")).toBeNull();
});

run("Esc takes an open dialog first, then the drawer, then the search word, then leaves", { width: 375, extra: { account_kinds: [{ agent: "claude", label: "Claude" }] } }, async (p) => {
  await p.click(() => p.gear());
  await p.click(() => p.item("Accounts"));
  await p.click(() => p.$("#settings button.acct-add"));
  await p.esc();
  expect(p.$("#settings .acct-dlg")).toBeNull();
  expect(p.$("#settings")).not.toBeNull();
  await p.click(() => p.$("#settings .set-burger"));
  await p.click(() => p.$("#settings .set-burger"));
  await p.esc();
  expect(p.$("#settings .set-burger").getAttribute("aria-expanded")).toBe("false");
  expect(p.$("#settings")).not.toBeNull();
  await p.click(() => p.$("#settings .set-burger"));
  await p.click(() => p.item("General"));
  await p.type(() => p.$('#settings input[aria-label="Search settings"]'), "rounds");
  await p.click(() => p.$("#settings .set-burger"));
  await p.esc();
  expect(p.$('#settings input[aria-label="Search settings"]').value).toBe("rounds");
  await p.esc();
  expect(p.$('#settings input[aria-label="Search settings"]').value).toBe("");
  expect(p.$("#settings")).not.toBeNull();
  await p.esc();
  expect(p.$("#settings")).toBeNull();
});

run("under 900px a plain #settings opens on the drawer; ☰ toggles it and a section or the dim closes it", { width: 375 }, async (p) => {
  await p.click(() => p.gear());
  const burger = () => p.$("#settings .set-burger"), main = () => p.$("#settings .set-main");
  const state = () => [burger().getAttribute("aria-expanded"), p.$("#settings nav").classList.contains("open"), main().hasAttribute("inert")];
  expect(state()).toEqual(["true", true, true]);
  expect(p.doc.activeElement).toBe(p.item("General"));
  await p.click(() => p.item("Roles"));
  expect(state()).toEqual(["false", false, false]);
  expect(p.doc.activeElement).toBe(burger());
  await p.click(burger());
  expect(state()).toEqual(["true", true, true]);
  expect(p.doc.activeElement).toBe(p.item("Roles"));
  await p.click(() => p.$("#settings .set-dim"));
  expect(state()).toEqual(["false", false, false]);
  expect(p.doc.activeElement).toBe(burger());
});

run("under 900px a section link opens the page, not the drawer", { width: 375, hash: "#settings/pins" }, async (p) => {
  expect(p.$("#settings .set-burger").getAttribute("aria-expanded")).toBe("false");
  expect(p.current()).toEqual(["Pins"]);
});

run("a wide window opens with no drawer", {}, async (p) => {
  await p.click(() => p.gear());
  expect(p.$("#settings .set-burger").getAttribute("aria-expanded")).toBe("false");
  expect(p.$("#settings .set-main").hasAttribute("inert")).toBe(false);
});

// settings-screen-layout-redesign U3: the chat's ✕ at the right end of the header, on every width.
for (const width of [1280, 375]) {
  run(`at ${width}px the header ends in ✕, and it leaves through history`, { width, hash: "" }, async (p) => {
    const n = p.w.history.length;
    await p.click(() => p.gear());
    expect(p.w.history.length).toBe(n + 1);
    if (width < 900) await p.click(() => p.$("#settings .set-dim"));
    const x = p.$("#settings .set-top .set-close");
    expect([x.textContent, x.getAttribute("aria-label"), x.title, x.className]).toEqual(["✕", "Close settings", "Close (Esc)", "btn sm mclose set-close"]);
    // ☰, title, count, ✕ on the first row; under 900px the search follows on its own row, at 900px and up it stays in the menu.
    const kids = [...p.$("#settings .set-top").children].map((e: any) => e.className.split(" ").pop());
    expect(kids).toEqual(width < 900 ? ["set-burger", "set-heading", "set-close", "set-search"] : ["set-burger", "set-heading", "set-close"]);
    expect(p.$("#settings nav .set-search") !== null).toBe(width >= 900);
    await p.click(() => p.item("Doctor"));
    await p.click(x);
    expect(p.calls).toEqual(["pushState", "back"]);
    expect(p.$("#settings")).toBeNull();
    expect(p.doc.activeElement).toBe(p.gear());
  });
}

run("opening the drawer focuses the current section, else the menu's first entry, never the header ✕", { width: 375, hash: "#settings/pins" }, async (p) => {
  await p.click(() => p.$("#settings .set-burger"));
  expect(p.doc.activeElement).toBe(p.item("Pins"));
  await p.click(() => p.$("#settings .set-dim"));
  await p.type(() => p.$("#settings .set-top .set-search input"), "zzz");
  await p.click(() => p.$("#settings .set-burger"));
  expect(p.doc.activeElement).toBe(p.item("General"));
});

run("phone tidy-ups: dark number fields, General's groups as › rows, Doctor's all-checks a text link", {}, async (p) => {
  const css = readFileSync(join(ROOT, "web/board.html"), "utf8");
  expect(css).toContain(".lim input,.lim select{width:110px;font:inherit;padding:2px 6px;background:var(--bg);color:inherit;border:1px solid var(--line);border-radius:6px}");
  expect(css).toContain(".set-top .set-search{flex:1 1 100%;min-width:0;margin-left:0}");
  expect(css).toContain(".set-top .set-close{flex:none;margin-left:auto;min-width:36px}");
  expect(css).toMatch(/\.mbox \.doc-h button\.lnk\{background:none;border:0;line-height:normal;[^}]*padding:14px 2px;margin:-14px 0/);
  expect(css).not.toMatch(/\.set-groups a\{[^}]*font-weight/);
  p.w.happyDOM.setViewport({ width: 375, height: 800 });
  p.w.location.hash = "#settings/general"; await tick(80);
  const a = await until(() => p.$("#settings .set-groups a"));
  expect([...a.children].map((e: any) => [e.className, e.textContent])).toEqual([["set-gname", "Review"], ["set-gn", " 1 setting"], ["set-go", "›"]]);
});

// settings-screen-layout-redesign U4: ⚙ opens General whatever Doctor says; the dot is on the Doctor entry.
const DOCTOR = { open: null, stuck: null, hosts: [{ host: "main", age_s: 5, request: 1, failed: null, checks: [{ check: "tmux", status: "warn", detail: "", fix: "" }] }] };
run("⚙ with a doctor dot opens General, and the Doctor entry has the dot", { extra: { doctor: DOCTOR } }, async (p) => {
  await p.click(() => p.gear());
  expect(p.w.location.hash).toBe("#settings");
  expect(p.current()).toEqual(["General"]);
  const dots = [...p.doc.querySelectorAll("#settings nav .set-dot")] as any[];
  expect(dots.map((d) => [d.parentElement.textContent, d.className, d.title])).toEqual([["Doctor", "set-dot warn", "Doctor: main tmux warning"]]);
});

for (const [width, lists] of [[1280, 0], [375, 1]]) {
  run(`at ${width}px General ${lists ? "lists" : "does not repeat"} the groups`, { width, hash: "#settings/general" }, async (p) => {
    await until(() => p.item("Review"));
    expect(p.doc.querySelectorAll("#settings .set-general .set-groups").length).toBe(lists);
  });
}

run("the drawer's ✕ leaves Settings; the dim only closes the drawer", { width: 390 }, async (p) => {
  await p.click(() => p.gear());
  const open = () => p.$("#settings .set-nav").classList.contains("open");
  expect([open(), p.$("#settings .set-drawer-top b").textContent]).toEqual([true, "Settings"]);
  await p.click(() => p.$("#settings .set-dim"));
  expect([open(), !!p.$("#settings")]).toEqual([false, true]);
  await p.click(() => p.$("#settings .set-burger"));
  await p.click(() => p.$('#settings .set-drawer-close[aria-label="Close settings"]'));
  expect(p.$("#settings")).toBeNull();
});

run("a wide window has no drawer top row", {}, async (p) => {
  await p.click(() => p.gear());
  expect(p.$("#settings .set-drawer-top")).toBeNull();
});

// ticket_watch_events is one checkbox per value; a change saves the comma list in canonical order.
const EVENTS = { group: "Review", key: "ticket_watch_events", comment: "what the watch hands on", value: "mentions", source: "default", env: "", multi: ["assigned", "comments", "mentions"], ticked: ["mentions"] };

test("a multi-choice setting draws checkboxes and saves the ticked values in canonical order", async () => {
  const p = await start({ extra: {} });
  const posts: any[] = [];
  const f = p.w.fetch;
  p.w.fetch = (url: string, init?: any) => {
    if (init?.method === "POST" && String(url) === "api/limits") posts.push(JSON.parse(init.body));
    return String(url).startsWith("api/limits?") ? Promise.resolve({ ok: true, status: 200, json: async () => ({ limits: [EVENTS], groups: ["Review"] }) }) : f(url, init);
  };
  try {
    await p.click(() => p.gear());
    await p.click(() => p.item("Review"));
    const boxes = () => [...p.doc.querySelectorAll('#settings [aria-label="ticket_watch_events"] input[type=checkbox]')] as any[];
    expect(boxes().map((b) => [b.parentElement.textContent.trim(), b.checked])).toEqual([["assigned", false], ["comments", false], ["mentions", true]]);
    await p.click(boxes()[0]);
    expect(boxes().map((b) => b.checked)).toEqual([true, false, true]);
    const save = [...p.doc.querySelectorAll("#settings button")].find((b: any) => /^Save/.test(b.textContent)) as any;
    await p.click(save);
    expect(posts.map((b) => [b.key, b.value])).toEqual([["ticket_watch_events", "assigned,mentions"]]);
    expect(p.r.errors).toEqual([]);
  } finally { await p.w.happyDOM.close(); }
});

// The day keys are weekday checkboxes: any saved spelling shows as boxes, a change saves the canonical form.
const WEEK = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const DAYS = { group: "Review", key: "briefing_days", comment: "days the brief is sent", value: "mon-wed,fri", source: "default", env: "", multi: WEEK, week: true, ticked: ["mon", "tue", "wed", "fri"] };

test("a day setting shows its range as ticked days and saves daily, mon-fri or a list", async () => {
  const p = await start({ extra: {} });
  const posts: any[] = [];
  const f = p.w.fetch;
  p.w.fetch = (url: string, init?: any) => {
    if (init?.method === "POST" && String(url) === "api/limits") {
      const body = JSON.parse(init.body);
      posts.push(body);
      if (body.value === "") return Promise.resolve({ ok: false, status: 400, json: async () => ({ error: "briefing_days must be daily, or days" }) });
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    }
    return String(url).startsWith("api/limits?") ? Promise.resolve({ ok: true, status: 200, json: async () => ({ limits: [DAYS], groups: ["Review"] }) }) : f(url, init);
  };
  try {
    await p.click(() => p.gear());
    await p.click(() => p.item("Review"));
    const boxes = () => [...p.doc.querySelectorAll('#settings [aria-label="briefing_days"] input[type=checkbox]')] as any[];
    const ticked = () => boxes().filter((b) => b.checked).map((b) => b.parentElement.textContent.trim());
    const toggle = async (...days: string[]) => { for (const d of days) await p.click(boxes()[WEEK.indexOf(d)]); };
    const save = () => [...p.doc.querySelectorAll("#settings button")].find((b: any) => /^Save/.test(b.textContent)) as any;
    const saved = async () => { await p.click(save()); return posts.at(-1).value; };
    expect(ticked()).toEqual(["mon", "tue", "wed", "fri"]);
    await toggle("sat"); await toggle("sat");
    expect(save()).toBeFalsy();   // back to what is saved: nothing to save
    await toggle("thu", "sat", "sun");
    expect(await saved()).toBe("daily");
    await toggle("sat");   // the saved mock row is unchanged, so each case starts from it
    await toggle("sat", "thu");
    expect(await saved()).toBe("mon-fri");
    await toggle("sun");
    expect(await saved()).toBe("mon,tue,wed,fri,sun");
    await toggle("mon", "tue", "wed", "fri");
    expect(ticked()).toEqual([]);
    expect(await saved()).toBe("");
    expect(p.$("#settings .lim .err").textContent).toContain("briefing_days must be daily");
  } finally { await p.w.happyDOM.close(); }
});
