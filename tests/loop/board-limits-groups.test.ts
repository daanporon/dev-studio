// board-limits-groups.test.ts — U241: every key of conventions/limits.conf sits in a named Limits category,
// and the page's folded-line helper reads as the plan says.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIMIT_GROUPS, limitGroup } from "../../bin/board/board-data.ts";

const root = join(import.meta.dir, "../..");
const keys = readFileSync(join(root, "conventions/limits.conf"), "utf8").split("\n")
  .filter((l) => l.trim() && !/^\s*#/.test(l)).map((l) => l.trim().split(/\s+/)[0]);
const page = readFileSync(join(root, "web/board.html"), "utf8");
const cut = (name: string) => { const i = page.indexOf(`function ${name}(`), eol = page.indexOf("\n", i), line = page.slice(i, eol); return line.endsWith("}") ? line : page.slice(i, page.indexOf("\n}\n", i) + 2); };
const summary = new Function(`${cut("limitGroupSummary")} return limitGroupSummary;`)();
const match = new Function(`${cut("settingWords")}\n${cut("settingMatch")} return settingMatch;`)();

test("every limits.conf key has a named category, none Other", () => {
  expect(keys.length).toBe(145);
  expect(keys.filter((k) => limitGroup(k) === "Other")).toEqual([]);
});
test("the eleven categories hold the planned counts", () => {
  const n: Record<string, number> = {};
  for (const k of keys) n[limitGroup(k)] = (n[limitGroup(k)] ?? 0) + 1;
  expect(LIMIT_GROUPS[0].name).toBe("Context & compaction");
  expect(LIMIT_GROUPS.map((g) => n[g.name])).toEqual([18, 17, 37, 11, 6, 36, 4, 7, 1, 3, 4]);
});
test("every category has its own page address", () => {
  const slugs = LIMIT_GROUPS.map((g) => g.slug);
  expect(slugs).toEqual(["context", "models", "agents", "prs", "review", "board", "brief", "tidy", "notifications", "feedback", "self-review"]);
  expect(new Set(slugs).size).toBe(LIMIT_GROUPS.length);
  expect(slugs.every((s) => /^[a-z-]+$/.test(s))).toBe(true);
});
test("herdr_sound sits on the Notifications page", () => { expect(limitGroup("herdr_sound")).toBe("Notifications"); });
test("watch_folders sits on the Morning brief page", () => { expect(limitGroup("watch_folders")).toBe("Morning brief"); });
test("an unknown key is Other", () => { expect(limitGroup("brand_new_key")).toBe("Other"); });
test("the folded line counts overridden, unsaved (not env) and error", () => {
  const rows = [{ key: "a", value: "1", source: "override" }, { key: "b", value: "2", source: "default" }, { key: "c", value: "3", source: "env" }];
  expect(summary("Review", rows.slice(1), {}, {})).toBe("Review · 2 settings");
  expect(summary("Review", rows, { a: "9", b: "2", c: "7" }, { b: "bad" })).toBe("Review · 3 settings · 1 overridden · 1 unsaved · error");
  expect(summary("X", [rows[0]], {}, {})).toBe("X · 1 setting · 1 overridden");
});
test("the folded line counts matches while searching", () => {
  const rows = [{ key: "a", value: "1", source: "override" }, { key: "b", value: "2", source: "default" }];
  expect(summary("Review", rows, {}, {}, 1)).toBe("Review · 1 of 2 match · 1 overridden");
  expect(summary("Review", rows, {}, {}, undefined)).toBe("Review · 2 settings · 1 overridden");
});
test("the search matches every word in any text, with _ and - read as spaces", () => {
  const texts = ["auto_compact_builder", "when a Review starts", "Context & compaction", "opus", "DS_AUTO_COMPACT"];
  for (const q of ["auto compact", "auto-compact", "Review", "opus", "ds auto", "review opus", "", "  "]) expect([q, match(q, ...texts)]).toEqual([q, true]);
  for (const q of ["review sonnet", "zzz"]) expect([q, match(q, ...texts)]).toEqual([q, false]);
});
test("a word joined by - or _ matches as one phrase inside one text", () => {
  expect(match("ce-plan", "ce-brainstorm", "write a plan")).toBe(false);
  expect(match("ce-plan", "ce-plan")).toBe(true);
  expect(match("ce-plan", "the source", "plan it")).toBe(false);
  for (const q of ["auto_compact", "auto-compact"]) expect(match(q, "auto_compact_builder")).toBe(true);
  expect(match("compact-auto", "auto_compact_builder")).toBe(false);
});
