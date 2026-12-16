// board-skills-page.test.ts — U230: the Skills tab of Settings, tested the way the Roles tab is: the page's
// own helpers cut out of web/board.html, and the markup it must carry.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./board-mount";
import { settingsPage, tick } from "./board-settings-dom";

const page = readFileSync(join(import.meta.dir, "../../web/board.html"), "utf8");
const cut = (name: string) => { const i = page.indexOf(`function ${name}(`); return page.slice(i, page.indexOf("\n}\n", i) + 2); };
const lib = new Function(`${cut("tokensOf")} ${cut("skillSummary")} ${cut("skillSetOf")} async ${cut("saveRoleRows")} return { tokensOf, skillSummary, skillSetOf, saveRoleRows };`)();

test("a role's collapsed line reads required, on, name-only, off and the tokens saved", () => {
  expect(lib.skillSummary({ required: 11, on: 6, name_only: 40, off: 29, user_invocable_only: 0, saved_tokens: 6200 })).toBe("11 required · 6 on · 40 name-only · 29 off · ≈6k tokens saved");
  expect(lib.tokensOf(480)).toBe("≈480");
});
test("Skills is the third tab, grouped by the same kind of role groups, one collapsed line per role", () => {
  expect(page).toContain('["skills", "Skills"]');
  expect(page).toContain("SKILL_ROLE_GROUPS");
  expect(page).toContain('aria-expanded=${isOpen}');
  for (const t of ["How this works", "name-only", "applies at the next start", 'icon("lock")', ">new<", "Restart ${running} running"]) expect(page).toContain(t);
});
test("an edit marks the role, a required skill has no picker, and the page posts to api/skills", () => {
  expect(page).toContain('post("api/skills", { project, role, ...body })');
  expect(page).toContain('it.required ? html`<span class="lock" title=${it.reason}>');
  expect(page).toContain('<span class="tag dirty">edited</span>');
  expect(page).toContain("if (level === shown && busy[x.role]?.[name] === undefined) delete mine[name]");
});
test("Save posts only the edited roles, each once", async () => {
  const draft: Record<string, Record<string, string>> = { builder: { run: "off" }, thinker: {} };
  const dirty = ["builder", "thinker", "lead"].filter((r) => draft[r] && Object.keys(draft[r]).length);
  const filed: any[] = [];
  const r = await lib.saveRoleRows(dirty.map((role) => ({ role, body: { set: lib.skillSetOf(role, draft[role]) } })), async (role: string, body: any) => { filed.push({ role, body }); return {}; }, async () => null, () => {});
  expect(filed).toEqual([{ role: "builder", body: { set: { run: "off" } } }]);
  expect(r).toEqual({ ok: 1, failed: [] });
});

test("the Skills tab shows an MCP servers group with on/off toggles only (U283)", () => {
  expect(page).toContain('>MCP servers</div>');
  expect(page).toContain("mcp.map((it) => row(x, it, true))");
  expect(page).toContain('/^(hook|mcp):/.test(name) ? ["on", "off"] : SKILL_PICK');
});

test("the Roles tab has a Move back up box per always/ondemand row (configurable-role-elevation U2)", () => {
  for (const t of ["Move back up when there is room", "restarts the agent once, when it is idle", "use inherited", 'set("return", "")', 'set("return", e.target.checked ? "up" : "stay")', "set on this row", 'class="tag back-up"', "back-up-row"]) expect(page).toContain(t);
  expect(page).toContain('const canBack = d.spawn === "always" || d.spawn === "ondemand";');
  // configurable-role-elevation U3: the studio row has the box too, with its own hint.
  expect(page).not.toContain('x.role !== "studio"');
  expect(page).toContain("closes the Studio tab and opens a fresh one from its journal, when idle; follows studio_move");
  expect(page).toContain('if (d.spawn === "elevate")');
  // return is no base field of a row, so an unrelated save never pins the inherited value
  expect(page.slice(page.indexOf("const rowOf = (x) => ({ agent: x.agent"), page.indexOf("const rowBad")).includes("return")).toBe(false);
});

const SKILLS = { groups: ["Flow"], roles: [{ role: "builder", override: false, other: { level: "on" }, hooks: [], mcp: [],
  summary: { required: 0, on: 1, name_only: 0, off: 0, user_invocable_only: 0, saved_tokens: 0 }, skills: [{ name: "run", group: "Flow", level: "on", description: "run it" }] }] };
test("the Skills Save bar shows only after a change, and goes once it is saved", async () => {
  const p = await settingsPage({ hash: "#settings/skills", fixtures: { "api/skills": SKILLS } });
  try {
    const name = await until(() => p.$("#settings .role-name"));
    expect(p.$("#settings .rt-save")).toBeNull();
    await p.click(name);
    const sel = p.$('#settings select[aria-label="run level"]');
    Object.getOwnPropertyDescriptor(p.w.HTMLSelectElement.prototype, "value")!.set!.call(sel, "off");
    sel.dispatchEvent(new p.w.Event("change", { bubbles: true })); await tick();
    expect(p.$("#settings .rt-save button").textContent).toBe("Save 1 change");
    await p.click(p.$("#settings .rt-save button"));
    await until(() => p.$("#settings .rt-save") === null);
    expect(p.r.errors).toEqual([]);
  } finally { await p.w.happyDOM.close(); }
});
