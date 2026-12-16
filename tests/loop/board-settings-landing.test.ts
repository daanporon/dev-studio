// board-settings-landing.test.ts — Settings → General: the project's scope in the pane header, its backend, and a link to
// every category with its count of this project's settings, at every width. Split from board-settings-page.test.ts
// (the settings rows plan, KTD7) so the unit that rebuilds General owns its own file. The real page runs in happy-dom.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./board-mount";
import { control, ROOT, settingsPage as start, tick } from "./board-settings-dom";

const run = (name: string, opts: Parameters<typeof start>[0], body: (p: Awaited<ReturnType<typeof start>>) => Promise<void>) =>
  test(name, async () => {
    const p = await start(opts);
    try { await body(p); expect(p.r.errors).toEqual([]); } finally { await p.w.happyDOM.close(); }
  });

for (const width of [1280, 375]) {
  run(`at ${width}px General names its scope and lists the categories as › rows`, { width, hash: "#settings/general", extra: { project: "demo" } }, async (p) => {
    await until(() => p.item("Review"));
    expect(p.$("#settings .pane-head .pane-scope").textContent).toBe("This project: demo");
    expect(p.doc.querySelectorAll("#settings .set-general .set-groups").length).toBe(1);
    const a = await until(() => p.$("#settings .set-groups a"));
    expect(a.getAttribute("href")).toBe("#settings/review");
    expect([...a.children].map((e: any) => [e.className, e.textContent])).toEqual([["set-gname", "Review"], ["set-gn", " 1 setting"], ["set-go", "›"]]);
  });
}

// A category's count on General is of this project's settings: its host keys are counted in its Host tab.
const MIXED = { limits: [{ group: "Review", key: "review_rounds", comment: "", value: "3", source: "default", env: "" },
  { group: "Review", key: "restart_rss_gb", comment: "[host] restart above", value: "4", source: "host", env: "", host: true }], groups: ["Review"] };
run("General counts a category's project settings only", { hash: "#settings/general" }, async (p) => {
  const f = p.w.fetch;
  p.w.fetch = (url: string, init?: any) => String(url).startsWith("api/limits") ? Promise.resolve({ ok: true, status: 200, json: async () => MIXED }) : f(url, init);
  p.w.location.hash = "#settings/pins"; await tick(80);
  p.w.location.hash = "#settings/general"; await tick(80);
  await until(() => p.$("#settings .set-groups .set-gn")?.textContent === " 1 setting");
});

run("General's dark fields and › rows keep their look", {}, async () => {
  const css = readFileSync(join(ROOT, "web/board.html"), "utf8");
  expect(css).toContain(".srow-ctl>:is(input,select){width:12em;max-width:100%;box-sizing:border-box;font:inherit;padding:4px 8px;background:var(--bg);color:inherit;border:1px solid var(--line);border-radius:6px}");
  expect(css).toContain(".set-top .set-search{flex:1 1 100%;min-width:0;margin-left:0}");
  expect(css).toContain(".set-top .set-close{flex:none;margin-left:auto;min-width:36px}");
  expect(css).not.toMatch(/\.set-groups a\{[^}]*font-weight/);
});

run("General counts an unsaved edit in its category", { hash: "#settings/review" }, async (p) => {
  await p.type(() => control(p.doc, "review_rounds"), "4");
  p.w.location.hash = "#settings/general";
  const n = await until(() => p.$("#settings .set-groups .set-gn-edit"));
  expect(n.textContent).toBe("1 unsaved");
  expect(p.$("#settings .set-groups .set-gn").textContent).toBe(" 1 setting · 1 unsaved");
});

run("Pins with no pins says what a pin is and how to add one", { hash: "#settings/pins" }, async (p) => {
  const e = await until(() => p.$("#settings .pane-empty"));
  expect(e.textContent).toContain("No project or role pins.");
  expect(e.textContent).toContain("press pin on a squad member");
});

const PIN = { id: 7, scope: "role", target: "p/builder", model: "opus", effort: "high" };
run("Pins are rows, and Clear files the role's clear", { hash: "#settings/pins", extra: { overrides: [PIN] } }, async (p) => {
  const bodies: any[] = [], f = p.w.fetch;
  p.w.fetch = (url: string, init?: any) => { if (String(url) === "api/override") bodies.push(JSON.parse(init.body)); return f(url, init); };
  const row = await until(() => p.$("#settings .pins .pin-row"));
  expect(row.querySelector(".pin-what").textContent).toBe("every builder in p");
  expect(row.querySelector(".pin-val").textContent).toBe("opus high");
  expect(p.$("#settings table.pins")).toBeNull();
  await p.click(row.querySelector("button.ovr-clear"));
  await until(() => bodies.length);
  expect(bodies).toEqual([{ project: "p", scope: "role", clear: true, role: "builder" }]);
});

run("General says error on a category with a refused value", { hash: "#settings/review" }, async (p) => {
  const f = p.w.fetch;
  p.w.fetch = (url: string, init?: any) => init?.method === "POST" && String(url) === "api/limits"
    ? Promise.resolve({ ok: false, status: 400, json: async () => ({ error: "not a number" }) }) : f(url, init);
  await p.type(() => control(p.doc, "review_rounds"), "4");
  await p.click(p.$("#settings .set-save"));
  p.w.location.hash = "#settings/general";
  expect((await until(() => p.$("#settings .set-groups .set-gn-bad"))).textContent).toBe("error");
});
