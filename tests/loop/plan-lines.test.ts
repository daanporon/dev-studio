// The plan docs and the unit-line parser agree: every `Lane:` form the docs tell a Thinker to write parses.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePlanLine } from "../../bin/loop/squad/plan-lines.ts";

const ROOT = join(import.meta.dir, "../..");

describe("documented lane forms", () => {
  for (const doc of ["conventions/plan-shape.md", "roles/thinker.md"]) {
    test(`${doc}: each documented Lane: form registers`, () => {
      const text = readFileSync(join(ROOT, doc), "utf8");
      // Backticked `Lane: …` / `— Lane: …` snippets that give a value, and any bare `(rule: …)` form.
      const lanes = [...text.matchAll(/`(?:— )?(Lane: (?:light|normal)[^`]*)`/g)].map((m) => m[1]);
      const rules = [...text.matchAll(/`(\(rule: [^`]*\))`/g)].map((m) => `Lane: light ${m[1]}`);
      expect(lanes.some((l) => l.includes("(rule:"))).toBe(true);
      for (const lane of [...lanes, ...rules]) {
        const line = `U1 — Contracts — deps: none — ${lane.replace("<id>", "contracts-only")} — Tier: standard`;
        expect(parsePlanLine(1, line).lane).toMatch(/^(light|normal)$/);
      }
    });
  }
});

describe("Merge: person", () => {
  const base = "U3 — Release flow — deps: none — Tier: hard";
  test("marks the unit; a line without it does not", () => {
    expect(parsePlanLine(1, `${base} — Merge: person`).person).toBe(true);
    expect(parsePlanLine(1, `${base} — merge: Person`).person).toBe(true);
    expect(parsePlanLine(1, base).person).toBe(false);
  });
  test("any other value, or two Merge: fields, refuses the line", () => {
    expect(() => parsePlanLine(4, `${base} — Merge: bot`)).toThrow("line 4: U3 Merge: must be person, got: bot");
    expect(() => parsePlanLine(4, `${base} — Merge: person — Merge: person`)).toThrow("line 4: U3 has two Merge: fields");
  });
  test("the documented example registers", () => {
    const text = readFileSync(join(ROOT, "conventions/plan-shape.md"), "utf8");
    const ex = text.match(/`- (U3 — [^`]*Merge: person)`/)?.[1];
    expect(ex).toBeDefined();
    expect(parsePlanLine(1, ex!).person).toBe(true);
  });
});
