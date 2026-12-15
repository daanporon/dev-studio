// board-afk.test.ts — the header's AFK button, its popup and the line above the tiles. The real page in
// happy-dom (board-mount); the end-time rules are afk-switch.test.ts's, the POST board-serve.sh's.
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { settingsPage } from "./board-settings-dom";
import { mount, until } from "./board-mount";

const empty = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/board-empty.json"), "utf8"));
const now = Math.floor(Date.now() / 1000);
const off = { on: false, since: null, until: null, note: "" };
const board = (afk?: unknown) => ({ ...empty, project: "fixture", ...(afk ? { afk } : {}) });

const windows: any[] = [];
afterEach(async () => { for (const w of windows.splice(0)) await w.happyDOM.close(); });

async function rig(afk?: unknown) {
  const fixtures: Record<string, any> = {};
  const r = await mount(board(afk), false, fixtures);
  const w = r.window, doc = w.document;
  windows.push(w);
  const posts: any[] = [], read = w.fetch;
  // The POST answers without an id, so the page waits for no request_done.
  w.fetch = async (url: string, o?: any) => {
    if (o?.method !== "POST") return read(url, o);
    posts.push([String(url), JSON.parse(o.body)]);
    return { ok: true, status: 202, json: async () => ({ ok: true }) };
  };
  const wait = () => new Promise((x) => setTimeout(x, 40));
  const $ = (q: string) => doc.querySelector(q) as any;
  // A selector waits for the element, and for it to be enabled (it is not while an AFK request is saving); the click then waits for the page to take it.
  const click = async (q: string) => { (await until(() => { const e = $(q); return e && !e.disabled ? e : null; })).click(); await wait(); };
  // The next poll reads a board with this `afk`.
  const serve = async (next: unknown) => { fixtures["board.json"] = board(next); for (const s of w.__streams) s.onmessage?.({ data: '{"kind":"zz"}' }); await new Promise((x) => setTimeout(x, 800)); };
  return { r, w, doc, $, click, posts, serve };
}

test("AFK off: the button is first of the header's right buttons, there is no line", async () => {
  const t = await rig(off);
  const b = t.$(".hdr .afk-btn");
  expect(b.classList.contains("ico")).toBe(true);
  expect(b.classList.contains("on")).toBe(false);
  expect(t.$(".hdr .sp").nextElementSibling).toBe(b);
  expect(t.$(".afk-line")).toBeNull();
  expect(t.r.errors).toEqual([]);
});

test("a board without `afk` (all projects, an older loop.db) has no button", async () => {
  const t = await rig();
  expect(t.$(".afk-btn")).toBeNull();
});

test("the popup: 8 hours by default, and each span posts what `ds afk` takes", async () => {
  const t = await rig(off);
  const send = async (value: string | null) => {
    await t.click(".afk-btn");
    if (value) await t.click(`#afk input[value="${value}"]`);
    await t.click("#afk .btn.pri");
    await until(() => t.$("#afk") === null);
    return t.posts.pop();
  };
  expect(await send(null)).toEqual(["api/afk", { project: "fixture", on: true, note: "", for: "8h" }]);
  expect((await send("tomorrow"))[1].until).toBe("tomorrow");
  expect((await send("back"))[1].until).toBe("back");
  await t.click(".afk-btn");
  expect(t.$("#afk .afk-date")).toBeNull();
  expect(t.$("#afk .afk-off")).toBeNull();
  await t.click('#afk input[value="date"]');
  expect(t.r.errors).toEqual([]);
});

test("a date and time: 09:00 filled in, today pickable, a past moment refused in the popup, the picked moment sent", async () => {
  const t = await rig(off);
  const day = (d: Date) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  const type = async (q: string, value: string) => { t.$(q).value = value; t.$(q).dispatchEvent(new t.w.Event("input", { bubbles: true })); await new Promise((x) => setTimeout(x, 40)); };
  await t.click(".afk-btn");
  await t.click('#afk input[value="date"]');
  expect(t.$("#afk .afk-time").value).toBe("09:00");
  expect(t.$("#afk .afk-date").getAttribute("min")).toBe(day(new Date()));
  await type("#afk .afk-date", day(new Date()));
  await type("#afk .afk-time", "00:00");
  await t.click("#afk .btn.pri");
  expect(t.$("#afk .afk-past").textContent).toContain("already passed");
  expect(t.posts).toEqual([]);
  const later = new Date(Date.now() + 3 * 86400000);
  later.setHours(17, 45, 0, 0);
  await type("#afk .afk-date", day(later));
  await type("#afk .afk-time", "17:45");
  expect(t.$("#afk .afk-past")).toBeNull();
  await t.click("#afk .btn.pri");
  expect(t.posts).toEqual([["api/afk", { project: "fixture", on: true, note: "", until: later.toISOString() }]]);
  expect(t.r.errors).toEqual([]);
});

test("AFK on with an end: the button is highlighted with the time, the line has the note and I'm back", async () => {
  const end = now + 3 * 86400, at = new Date(end * 1000).toTimeString().slice(0, 5);
  const t = await rig({ on: true, since: now - 60, until: end, note: "ship the notes" });
  const b = t.$(".afk-btn");
  expect(b.classList.contains("on")).toBe(true);
  expect(b.textContent).toContain("until");
  expect(b.textContent).toContain(at);
  const line = t.$(".afk-line");
  expect(line.textContent).toContain("until");
  expect(line.textContent).toContain(at);
  expect(line.textContent).toContain("ship the notes");
  expect(line.compareDocumentPosition(t.$(".tiles")) & 4).toBe(4);   // the line comes before the tiles
  await t.click(".afk-back");
  expect(t.posts.pop()).toEqual(["api/afk", { project: "fixture", on: false }]);
  await t.click(".afk-btn");
  await until(() => t.$("#afk .afk-note"));
  expect(t.$("#afk .afk-note").value).toBe("ship the notes");
  expect(t.$("#afk .afk-off")).not.toBeNull();
  await t.click("#afk .btn.pri");   // saving as it opens keeps the end
  expect(t.posts.pop()).toEqual(["api/afk", { project: "fixture", on: true, note: "ship the notes", until: "keep" }]);
});

test("a spell the working hours opened: the line says outside working hours; one of yours does not", async () => {
  const t = await rig({ on: true, since: now, until: now + 3600, note: "", schedule: true });
  expect(t.$(".afk-line").textContent).toContain("You are AFK outside working hours, until");
  await t.serve({ on: true, since: now, until: now + 3600, note: "", schedule: false });
  expect(t.$(".afk-line").textContent).not.toContain("working hours");
});

test("AFK on with no end: the line says since when, the button shows no time", async () => {
  const t = await rig({ on: true, since: now, until: null, note: "" });
  expect(t.$(".afk-line").textContent).toContain("since " + new Date(now * 1000).toTimeString().slice(0, 5));
  expect(t.$(".afk-btn").textContent).not.toContain("until");
});

test("AFK ends while the popup is open: it falls back from keeping the current end to 8 hours", async () => {
  const t = await rig({ on: true, since: now - 60, until: now + 86400, note: "" });
  await t.click(".afk-btn");
  expect(t.$('#afk input[value="keep"]').checked).toBe(true);
  await t.serve(off);
  expect(t.$('#afk input[value="keep"]')).toBeNull();
  expect(t.$('#afk input[value="8h"]').checked).toBe(true);
  await t.click("#afk .btn.pri");
  expect(t.posts.pop()).toEqual(["api/afk", { project: "fixture", on: true, note: "", for: "8h" }]);
});

// afk-all-projects: Go AFK picks This project (the default) or All projects; I'm back asks only when another project is AFK.
test("Go AFK: This project by default, All projects posts scope all and has no current end to keep", async () => {
  const t = await rig({ on: true, since: now - 60, until: now + 86400, note: "", others: 0 });
  await t.click(".afk-btn");
  const scopes = [...t.doc.querySelectorAll('#afk input[name="afk-scope"]')].map((i: any) => [i.value, i.checked]);
  expect(scopes).toEqual([["project", true], ["all", false]]);
  expect(t.$('#afk input[value="keep"]').checked).toBe(true);
  await t.click('#afk input[value="all"]');
  expect(t.$('#afk input[value="keep"]')).toBeNull();
  expect(t.$('#afk input[value="8h"]').checked).toBe(true);
  expect(t.$("#afk").textContent).toContain("all projects");
  await t.click('#afk input[value="back"]');
  await t.click("#afk .btn.pri");
  expect(t.posts.pop()).toEqual(["api/afk", { project: "fixture", on: true, note: "", scope: "all", until: "back" }]);
  expect(t.r.errors).toEqual([]);
});

test("I'm back asks This project or All projects only when another project is AFK too", async () => {
  const t = await rig({ on: true, since: now - 60, until: null, note: "", others: 1 });
  await t.click(".afk-line .afk-back");
  expect(t.posts).toEqual([]);
  await t.click(".afk-line .afk-back-all");
  expect(t.posts.pop()).toEqual(["api/afk", { project: "fixture", on: false, scope: "all" }]);
  await t.click(".afk-btn");
  await t.click("#afk .afk-off");
  expect(t.posts).toEqual([]);
  await t.click("#afk .afk-back-one");
  expect(t.posts.pop()).toEqual(["api/afk", { project: "fixture", on: false }]);
  expect(t.r.errors).toEqual([]);
});
// fix-afk-scope-stale: from an AFK request until the board is read again, I'm back would ask from old data.
async function saving(result: unknown) {
  const t = await rig({ on: true, since: now - 60, until: null, note: "", others: 0 });
  const read = t.w.fetch;
  let release = () => {}, gate: Promise<void> | null = null;
  t.w.fetch = async (url: string, o?: any) => {
    if (o?.method === "POST") { t.posts.push([String(url), JSON.parse(o.body)]); return { ok: true, status: 202, json: async () => ({ id: 7 }) }; }
    if (String(url).startsWith("board.json") && gate) await gate;
    return read(url, o);
  };
  await t.click(".afk-btn");
  await t.click('#afk input[value="all"]');
  await t.click("#afk .btn.pri");
  expect(t.posts.splice(0).map((p) => p[1].scope)).toEqual(["all"]);
  const done = async () => {
    gate = new Promise((x) => { release = x; });
    for (const s of t.w.__streams) s.onmessage?.({ data: JSON.stringify({ kind: "request_done", payload: { id: 7, kind: "afk", result } }) });
    await new Promise((x) => setTimeout(x, 40));
  };
  const held = async () => {
    for (const q of [".afk-btn", ".afk-line .afk-back", "#afk .afk-off", "#afk .btn.pri"]) {
      expect(t.$(q).disabled).toBe(true);
      expect(t.$(q).textContent).toContain("Saving…");
      t.$(q).click();   // a disabled button takes no click, and the test must not wait for it to be enabled
      await new Promise((x) => setTimeout(x, 40));
    }
    expect(t.posts).toEqual([]);
  };
  return { ...t, done, held, release: async () => { release(); gate = null; await new Promise((x) => setTimeout(x, 100)); } };
}

test("after saving All projects, I'm back waits for the new data and then asks this project or all", async () => {
  const t = await saving({ ok: true });
  await t.held();
  await t.serve({ on: true, since: now - 60, until: null, note: "", others: 0 });   // a poll before the request is done enables nothing
  await t.held();
  await t.done();
  await t.held();   // done, but the board is not read again yet
  const next = t.serve({ on: true, since: now - 60, until: null, note: "", others: 1 });
  await t.release();
  await next;
  await until(() => t.$("#afk") === null && t.$(".afk-btn").disabled === false);
  await t.click(".afk-line .afk-back");
  expect(t.posts).toEqual([]);
  await until(() => t.$(".afk-line .afk-back-all"));
  expect(t.r.errors).toEqual([]);
});

test("a failed AFK request enables the buttons again and says why", async () => {
  const t = await saving({ ok: false, error: "no such project" });
  await t.done();
  await t.release();
  await until(() => t.doc.body.textContent.includes("AFK not changed: no such project"));
  for (const q of [".afk-btn", ".afk-line .afk-back", "#afk .afk-off", "#afk .btn.pri"]) await until(() => t.$(q).disabled === false);
});

// ---- working hours in the popup (automatic-afk-working-hours U2) ----
const hrs = (value: string, more: Record<string, unknown> = {}) => ({ ...off, others: 0, schedule: false, hours: { value, env: null, bad: null, next: now + 7200, ...more } });
const typeIn = async (t: any, q: string, value: string) => { t.$(q).value = value; t.$(q).dispatchEvent(new t.w.Event("input", { bubbles: true })); await new Promise((x) => setTimeout(x, 40)); };
const hostBody = (value: string) => ["api/host", { host: "local", key: "afk_working_hours", action: "set", value }];

test("hours: the part shows the hours in use, who they are for and when AFK next comes on; Go AFK does not send them", async () => {
  const t = await rig(hrs("mon-fri@09:00-18:00"));
  await t.click(".afk-btn");
  expect(t.$("#afk .afk-hours legend").textContent).toBe("Go AFK outside my working hours");
  expect(t.$("#afk .afk-hours-tick").checked).toBe(true);
  expect(t.$("#afk .afk-hours-from").value).toBe("09:00");
  expect(t.$("#afk .afk-hours-to").value).toBe("18:00");
  expect([...t.doc.querySelectorAll("#afk .afk-hours-days.set-chips .chip")].map((b: any) => b.getAttribute("aria-pressed"))).toEqual(["true", "true", "true", "true", "true", "false", "false"]);
  const say = t.$("#afk .afk-hours-say").textContent;
  expect(say).toContain("mon-fri@09:00-18:00");
  expect(say).toContain("all projects");
  expect(say).toContain("host's clock");
  expect(say).toContain("AFK next comes on");
  expect(t.$("#afk .afk-hours-save").disabled).toBe(true);   // nothing changed yet
  // One line above the form's fields says how far a change reaches.
  const warn = [...t.doc.querySelectorAll("#afk .scope-warn")] as any[];
  expect(warn.map((w) => w.textContent)).toEqual(["A change here applies to every project on main"]);
  expect(warn[0].compareDocumentPosition(t.$("#afk .afk-hours-tick")) & 4).toBe(4);
  await t.click("#afk .btn.pri");
  expect(t.posts.map((p: any) => p[0])).toEqual(["api/afk"]);
  expect(t.r.errors).toEqual([]);
});

test("hours: Save hours posts the key to api/host and never touches AFK; the popup stays open and says Saved", async () => {
  const t = await rig(hrs("mon-fri@09:00-18:00"));
  await t.click(".afk-btn");
  await typeIn(t, "#afk .afk-hours-to", "17:30");
  await t.click("#afk .afk-hours-days .chip:nth-child(6)");   // Sat on
  expect(t.$("#afk .afk-hours-days .chip:nth-child(6)").getAttribute("aria-pressed")).toBe("true");
  await t.click("#afk .afk-hours-save");
  expect(t.posts).toEqual([hostBody("mon,tue,wed,thu,fri,sat@09:00-17:30")]);
  expect(t.$("#afk")).not.toBeNull();
  await until(() => t.$("#afk .afk-hours-saved"));
  expect(t.$("#afk .afk-hours-saved").textContent).toBe("Saved");
  expect(t.$("#afk .afk-hours-save").disabled).toBe(true);
});

test("hours: Enter in a time field saves the hours when valid, does nothing when not, and never sends Go AFK", async () => {
  const t = await rig(hrs("mon-fri@09:00-18:00"));
  await t.click(".afk-btn");
  const enter = async () => { t.$("#afk .afk-hours-to").dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); await new Promise((x) => setTimeout(x, 60)); };
  await typeIn(t, "#afk .afk-hours-to", "08:00");   // before the start: refused in the part
  await enter();
  expect(t.posts).toEqual([]);
  expect(t.$("#afk .afk-hours-problem").textContent).toContain("start must be before the end");
  expect(t.$("#afk .afk-hours-save").disabled).toBe(true);
  await typeIn(t, "#afk .afk-hours-to", "19:00");
  expect(t.$("#afk .afk-hours-problem")).toBeNull();
  await enter();
  expect(t.posts).toEqual([hostBody("mon-fri@09:00-19:00")]);
  expect(t.posts.some((p: any) => p[0] === "api/afk")).toBe(false);
});

test("hours: no day picked is refused in the part; unticking greys the fields, keeps them, and saves off", async () => {
  const t = await rig(hrs("mon-fri@09:00-18:00"));
  await t.click(".afk-btn");
  for (const n of [1, 2, 3, 4, 5]) await t.click(`#afk .afk-hours-days .chip:nth-child(${n})`);
  expect(t.$("#afk .afk-hours-problem").textContent).toContain("at least one day");
  expect(t.$("#afk .afk-hours-save").disabled).toBe(true);
  await t.click("#afk .afk-hours-days .chip:nth-child(1)");
  await t.click("#afk .afk-hours-tick");
  expect(t.$("#afk .afk-hours-from").disabled).toBe(true);
  expect(t.$("#afk .afk-hours-from").value).toBe("09:00");
  await t.click("#afk .afk-hours-save");
  expect(t.posts).toEqual([hostBody("off")]);
});

test("hours: a refusal by the loop shows its reason in the part", async () => {
  const t = await rig(hrs("off"));
  const read = t.w.fetch;
  t.w.fetch = async (url: string, o?: any) => o?.method === "POST" && String(url) === "api/host" ? { ok: false, status: 409, json: async () => ({ error: "afk_working_hours: no such luck" }) } : read(url, o);
  await t.click(".afk-btn");
  expect(t.$("#afk .afk-hours-tick").checked).toBe(false);
  await t.click("#afk .afk-hours-tick");
  await t.click("#afk .afk-hours-save");
  await until(() => t.$("#afk .afk-hours-err"));
  expect(t.$("#afk .afk-hours-err").textContent).toContain("no such luck");
  expect(t.$("#afk .afk-hours-saved")).toBeNull();
});

test("hours: set by env is read-only and says so; with AFK already on it says the spell keeps its end", async () => {
  const t = await rig(hrs("mon-fri@09:00-18:00", { env: "DS_LIMIT_AFK_WORKING_HOURS" }));
  await t.click(".afk-btn");
  expect(t.$("#afk .afk-hours-tick").disabled).toBe(true);
  expect(t.$("#afk .afk-hours-days .chip").disabled).toBe(true);
  expect(t.$("#afk .afk-hours-save").disabled).toBe(true);
  expect(t.$("#afk .afk-hours-say").textContent).toContain("DS_LIMIT_AFK_WORKING_HOURS");
  const on = await rig({ on: true, since: now - 60, until: now + 3600, note: "", others: 0, schedule: false, hours: { value: "mon-fri@09:00-18:00", env: null, bad: null, next: now + 3600 } });
  await on.click(".afk-btn");
  expect(on.$("#afk .afk-hours-say").textContent).toContain("AFK is already on and keeps its end");
});

test("hours: edits not saved survive a board refresh and are dropped when the popup closes", async () => {
  const t = await rig(hrs("mon-fri@09:00-18:00"));
  await t.click(".afk-btn");
  await typeIn(t, "#afk .afk-hours-from", "08:15");
  await t.serve(hrs("mon-fri@09:00-18:00", { next: now + 9000 }));
  expect(t.$("#afk .afk-hours-from").value).toBe("08:15");
  await t.click("#afk .mclose");
  await t.click(".afk-btn");
  expect(t.$("#afk .afk-hours-from").value).toBe("09:00");
});

// ---- the same form on the Host tab of Agents & nudges ----
test("hours: the Host tab draws the same day chips and says once, outside the form, how far a change reaches", async () => {
  const limits = { limits: [{ group: "Agents & nudges", key: "afk_working_hours", comment: "[host] working hours", value: "off", source: "default", env: "", host: true }], groups: ["Agents & nudges"], group_slugs: { "Agents & nudges": "agents" } };
  const hosts = { hosts: [{ name: "local", main: true, keys: [{ key: "afk_working_hours", value: "mon-fri@09:00-18:00", source: "default", env: "", override: null, comment: "working hours" }] }], pending: [], join: { command: null, note: null, hint: null } };
  const p = await settingsPage({ hash: "#settings/host-agents", limits, fixtures: { "api/hosts": hosts } });
  await until(() => p.$("#settings .afk-hours .set-chips .chip"));
  expect(p.doc.querySelectorAll("#settings .afk-hours .set-chips .chip").length).toBe(7);
  expect(p.doc.querySelectorAll("#settings .scope-warn").length).toBe(1);
  expect(p.doc.querySelector("#settings .afk-hours .scope-warn")).toBeNull();
  expect(p.r.errors).toEqual([]);
});
