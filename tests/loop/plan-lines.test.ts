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
