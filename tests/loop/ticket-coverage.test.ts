// ticket-coverage.test.ts — watch-ticket-mentions U2: which live squads cover a ticket
// (bin/loop/squad/ticket-coverage.ts). A unit titled [PRD-12], a topic prd-12 and a framing naming PRD-12 each
// cover it; a closed, gone or archived squad does not, a suspended one does; PRD-12 does not cover PRD-1;
// coveredTickets gives the union for the asked projects and agrees with coveringSquads.
import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { onTestEnd, tempRoot } from "./temp-roots.ts";
import { coveredTickets, coveringSquads } from "../../bin/loop/squad/ticket-coverage.ts";

const T = 1_800_000_000;

function root(): Store {
  const d = tempRoot("zzcoverage-");
  for (const p of ["pa", "pb"]) mkdirSync(join(d, p, "squads"), { recursive: true });
  const s = open(d);
  onTestEnd(() => s.close());
  return s;
}
const squad = (s: Store, project: string, topic: string, o: { status?: string; framing?: string } = {}) =>
  s.upsert("squads", { project, topic }, { status: o.status ?? "running", framing: o.framing ?? null, observed_at: T, updated_at: T });
const unit = (s: Store, project: string, sq: string, slug: string, title: string, links: string[] = []) =>
  s.upsert("units", { project, squad: sq, slug }, { doc: JSON.stringify({ title, links }), observed_at: T, updated_at: T });

describe("coveringSquads", () => {
  test("a unit [PRD-12], a topic prd-12 and a framing naming PRD-12 each cover PRD-12", () => {
    const s = root();
    squad(s, "pa", "export-fix"); unit(s, "pa", "export-fix", "u1", "[PRD-12] Fix the export");
    squad(s, "pa", "prd-12");
    squad(s, "pb", "cleanup", { framing: "Clean up after prd-12, see the thread." });
    squad(s, "pb", "other", { framing: "Look at PRD-120 and xPRD-12 and PRD-1" });
    expect(coveringSquads(s, "PRD-12")).toEqual([{ project: "pa", squad: "export-fix" }, { project: "pa", squad: "prd-12" }, { project: "pb", squad: "cleanup" }]);
    expect(coveringSquads(s, "prd-12")).toHaveLength(3);
  });

  test("a Link: naming /issue/<ID> covers the ticket", () => {
    const s = root();
    squad(s, "pa", "linked"); unit(s, "pa", "linked", "u1", "Fix it", ["https://linear.app/example/issue/OPS-7/fix-it"]);
    expect(coveringSquads(s, "OPS-7")).toEqual([{ project: "pa", squad: "linked" }]);
  });

  test("PRD-12 does not cover PRD-1", () => {
    const s = root();
    squad(s, "pa", "export-fix", { framing: "Work on PRD-12." }); unit(s, "pa", "export-fix", "u1", "[PRD-12] Fix the export");
    expect(coveringSquads(s, "PRD-1")).toEqual([]);
  });

  test("a closed, gone or archived squad covers nothing; a suspended one still does", () => {
    const s = root();
    for (const status of ["closed", "gone", "archived"]) {
      squad(s, "pa", `sq-${status}`, { status, framing: "Fix PRD-12" });
      unit(s, "pa", `sq-${status}`, "u1", "[PRD-12] Fix");
    }
    squad(s, "pa", "prd-12", { status: "closed" });
    squad(s, "pb", "held", { status: "suspended", framing: "Fix PRD-12" });
    expect(coveringSquads(s, "PRD-12")).toEqual([{ project: "pb", squad: "held" }]);
  });
});

describe("coveredTickets", () => {
  test("the union of the asked projects' live squads, upper case, agreeing with coveringSquads", () => {
    const s = root();
    squad(s, "pa", "export-fix", { framing: "Fix PRD-12, then ops-3 (APPROVE-409 is no ticket)." }); unit(s, "pa", "export-fix", "u1", "Clean [PRD-14]");
    squad(s, "pa", "prd-20");
    squad(s, "pa", "gone-one", { status: "gone", framing: "PRD-99" });
    squad(s, "pb", "other", { framing: "OPS-8" });
    expect(coveredTickets(s, ["pa"])).toEqual(["APPROVE-409", "OPS-3", "PRD-12", "PRD-14", "PRD-20"]);
    expect(coveredTickets(s, ["pa", "pb"])).toContain("OPS-8");
    expect(coveredTickets(s, [])).toEqual([]);
    for (const t of coveredTickets(s, ["pa", "pb"])) expect(coveringSquads(s, t).length).toBeGreaterThan(0);
    expect(coveringSquads(s, "PRD-99")).toEqual([]);
  });
});
