// The top tiles' rule (web/board.html tileView and the four tiles that use it), cut out of the page: a problem is the big
// value in its level's colour with the normal numbers below; with none, the normal number has no colour.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const page = readFileSync(join(import.meta.dir, "..", "..", "web", "board.html"), "utf8");
const cut = (from: string, to: string) => { const i = page.indexOf(from), j = page.indexOf(to, i); if (i < 0 || j < 0) throw new Error("not in the page: " + from); return page.slice(i, j); };
// html`…` becomes its text, so a tile's line reads as a string here.
const html = (s: TemplateStringsArray, ...v: unknown[]) => s.reduce((out, part, i) => out + part + (i < v.length ? String(v[i]) : ""), "");
const T: any = new Function("html", `${cut("function buildersDetail(", "\n// The tile's big value")}
  ${cut("const buildersSeats", "function buildersTip(")}
  ${cut("function tileView(", "function Tile(")}
  return { tileView, buildersTile, prsTile, accountsTile, machineTile };`)(html);
const texts = (v: any) => v.lines.map((l: any) => [l.text, l.level]);

const machine = (levels: Record<string, string> = {}) => ({
  load: { x: 0.8, level: levels.load ?? "ok" }, mem: { pct: 40, level: levels.mem ?? "ok" },
  swap: { pct: 71, total_kb: 1000, level: levels.swap ?? "ok" }, disk: { free_pct: 8, level: levels.disk ?? "ok" },
});
const header = { builders_total: 6, builders_normal: 3, builders_light: 0, builders_of: 6, ci_running: 1, ci_failing: 0, drafts: 0 };
const flow = { stuckBuilding: 0, builders: 3, prs: 5, prsDetail: "PR open 5" };
const accounts = (over: any = {}) => ({ total: 6, free: 6, limited: [], near: [], credits: [], login: [], ...over });

test("no problem: the normal value, no level", () => {
  const m = T.machineTile(machine(), "", false);
  expect([m.value, m.level, texts(m)]).toEqual(["0.8×", "", [["mem 40% · swap 71%", ""]]]);
  expect(T.prsTile(header, flow, { level: "" })).toEqual({ value: 5, level: "", bad: false, lines: [{ text: "PR open 5", level: "" }] });
  expect(T.accountsTile(accounts())).toEqual({ value: "6/6", level: "", bad: false, lines: [{ text: "all free", level: "" }] });
  const b = T.buildersTile(header, flow);
  expect([b.value, b.level, texts(b)]).toEqual(["3/6", "", [["normal 3/6 · 0 stuck", ""]]]);
});

test("swap at warning level only: swap is big and amber, load and memory below", () => {
  const m = T.machineTile(machine({ swap: "warn" }), "", false);
  expect([m.value, m.level, texts(m)]).toEqual(["swap 71%", "warn", [["load 0.8× · mem 40%", ""]]]);
});

test("disk critical and swap at warning: disk is big and red, swap right below in amber", () => {
  const m = T.machineTile(machine({ swap: "warn", disk: "crit" }), "", false);
  expect([m.value, m.level]).toEqual(["disk 8% free", "crit"]);
  expect(texts(m)).toEqual([["swap 71%", "warn"], ["load 0.8× · mem 40%", ""]]);
});

test("equally bad: disk, memory, swap, load, and the worse level wins over that order", () => {
  expect(T.machineTile(machine({ mem: "warn", swap: "warn" }), "", false).value).toBe("mem 40%");
  expect(T.machineTile(machine({ mem: "warn", load: "crit" }), "", false).value).toBe("load 0.8×");
  const all = T.machineTile(machine({ disk: "warn", mem: "warn", swap: "warn" }), "", false);
  expect(all.value).toBe("disk 8% free");
  expect(texts(all).slice(0, 2)).toEqual([["mem 40%", "warn"], ["swap 71%", "warn"]]);
});

test("a machine whose numbers are old or missing says so and shows no problem", () => {
  const old = T.machineTile(machine({ disk: "crit" }), "", true);
  expect([old.value, old.level, texts(old)]).toEqual(["—", "", [["numbers are old", ""]]]);
  const none = T.machineTile({ load: { x: null, level: "ok" }, mem: { pct: null, level: "ok" }, swap: { total_kb: null, level: "ok" }, disk: null }, "", false);
  expect([none.value, none.level, texts(none)]).toEqual(["—", "", [["no numbers yet", ""]]]);
});

test("one failing PR of five: '1 failing' is big, '5 open' below", () => {
  const p = T.prsTile({ ...header, ci_failing: 1 }, flow, { level: "" });
  expect([p.value, p.level, texts(p)]).toEqual(["1 failing", "crit", [["5 open", ""], ["PR open 5", ""]]]);
});

test("the GitHub budget: big on its own, below a failing PR in its own colour", () => {
  const low = { level: "warn", value: "GitHub 8%", note: "resets 14:00" };
  const p = T.prsTile(header, flow, low);
  expect([p.value, p.level, texts(p)[0]]).toEqual(["GitHub 8%", "warn", ["resets 14:00", ""]]);
  expect(texts(T.prsTile({ ...header, ci_failing: 2 }, flow, low))[0]).toEqual(["GitHub 8% · resets 14:00", "warn"]);
});

test("two stuck Builders: '2 stuck' is big, the working count below; a holding brake is worse", () => {
  const b = T.buildersTile(header, { ...flow, stuckBuilding: 2 });
  expect([b.value, b.level, texts(b)]).toEqual(["2 stuck", "warn", [["3/6 working", ""], ["normal 3/6", ""]]]);
  const held = T.buildersTile({ ...header, brake: { on: true, holding: true } }, { ...flow, stuckBuilding: 2 });
  expect([held.value, held.level, texts(held)[0]]).toEqual(["host brake", "crit", ["2 stuck", "warn"]]);
  expect(T.buildersTile({ ...header, brake: { on: true } }, flow).value).toBe("brake on");
});

test("one ended login: '1 login ended' is big, the account and the free count below", () => {
  const a = T.accountsTile(accounts({ free: 4, login: [{ label: "work" }], limited: [{ label: "home", reset: "15:00" }] }));
  expect([a.value, a.level]).toEqual(["1 login ended", "warn"]);
  expect(texts(a)).toEqual([["work", ""], ["1 at limit · home → 15:00", "warn"], ["4/6 free", ""]]);
});

test("no account free is red and comes before the reason", () => {
  const a = T.accountsTile(accounts({ total: 1, free: 0, credits: [{ label: "work" }] }));
  expect([a.value, a.level, texts(a)[0]]).toEqual(["0 free", "crit", ["1 out of credits · work", "warn"]]);
});
