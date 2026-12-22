// board-settings-clean.test.ts — every Settings screen (the menu's panes and each category's Host tab) mounts without
// an error and says whose settings it shows. The category panes use the real keys, so a new category is covered too.
import { afterAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { limitsJson } from "../../bin/board/board-data.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { open as openStore } from "../../bin/loop/core/store.ts";
import { mount, until } from "./board-mount";

const ROOT = join(import.meta.dir, "..", "..");
const temp = mkdtempSync(join(tmpdir(), "setclean-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function realLimits() {
  const state = join(temp, "state"), conv = join(temp, "conventions");
  mkdirSync(state, { recursive: true });
  cpSync(join(ROOT, "conventions"), conv, { recursive: true });
  importConfig(openStore(state), state, conv);
  return limitsJson("p", state)!;
}

const SCOPES = ["This project: p", "This host: every project"];
const ROLES = { roles: [], catalog: [], plans: {} };
const SKILLS = { groups: [], roles: [] };

test("each of the 26 Settings screens mounts without an error and its pane header names a scope", async () => {
  const board = { ...JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8")), project: "p", page_version: "v1" };
  const r = await mount(board, false, { "api/limits": realLimits(), "api/roles": ROLES, "api/skills": SKILLS }, (w) => {
    w.location.hash = "#settings";
    const f = w.fetch;
    w.fetch = (url: string, init?: any) => (String(url).startsWith("api/") && !/^api\/(limits|roles|skills|messages)/.test(String(url)) ? new Promise(() => {}) : f(url, init));   // a pane says whose it is before its read answers
  });
  const w = r.window, doc = w.document as any;
  const press = (el: any) => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  const tabs = () => [...doc.querySelectorAll("#settings .set-tab")] as any[];
  const seen: string[] = [];
  const check = async (screen: string) => {
    const scope = await until(() => doc.querySelector("#settings .set-body .pane-scope")).catch(() => { throw new Error(screen + ": no pane header with a scope; " + doc.querySelector("#settings .set-body")?.textContent.slice(0, 200) + " / " + r.errors.join(";")); });
    expect(`${screen}: ${SCOPES.includes(scope.textContent) ? "scoped" : scope.textContent}`).toBe(`${screen}: scoped`);
    seen.push(screen);
  };
  try {
    await until(() => tabs().some((t) => t.textContent === "Review"));
    for (let i = 0; i < tabs().length; i++) {
      const name = tabs()[i].textContent;
      press(tabs()[i]);
      await until(() => doc.querySelector("#settings .set-tab.on")?.textContent === name && doc.querySelector("#settings .set-title").textContent === name);
      await check(name);
      const host = [...doc.querySelectorAll("#settings .pane-tab")].find((t: any) => t.textContent.startsWith("Host")) as any;
      if (!host) continue;
      press(host);
      await until(() => doc.querySelector("#settings .set-body .pane-scope")?.textContent === SCOPES[1]);
      await check(name + " › Host");
    }
    expect(seen.length).toBe(26);
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
}, 60_000);

test("a key's title writes its acronyms in capitals, and a host's load at most two decimals", async () => {
  const board = { ...JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8")), project: "p", page_version: "v1" };
  const row = (key: string) => ({ group: "Review", key, comment: "about it", value: "1", source: "default", env: "" });
  const limits = { limits: ["machine_outside_ram_pct", "machine_psi_warn", "pick_ttl_s", "loop_stall_banner_n"].map(row), groups: ["Review"], group_slugs: { Review: "review" } };
  const host = { name: "local", main: true, online: true, seats: { used: 1, total: 3, free: 2 }, load: { load1: 4.1865234375, pct: 52, cores: 8, state: "fresh" }, brake: { on: false, hit: null }, moves: [], keys: [] };
  const r = await mount(board, false, { "api/limits": limits, "api/hosts": { hosts: [host], pending: [], join: { command: "ds join main" } } }, (w) => { w.location.hash = "#settings/review"; });
  const w = r.window, doc = w.document as any;
  try {
    await until(() => doc.querySelector("#settings .srow"));
    expect([...doc.querySelectorAll("#settings .srow-title")].map((e: any) => e.textContent)).toEqual(["Machine outside RAM (%)", "Machine PSI warn", "Pick TTL (seconds)", "Loop stall banner count"]);
    w.location.hash = "#settings/hosts";
    const load = await until(() => doc.querySelector('#settings [data-fact="Load"] dd'));
    expect(load.textContent).toBe("4.19 (52% of 8 cores)");
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});
