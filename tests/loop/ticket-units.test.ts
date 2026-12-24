// ticket-units.test.ts — tickets on units: a leading `[ID]` stays in the unit's slug, and with the project
// setting `ticket_required on` register-plan and add-unit refuse a unit without a ticket.
import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open } from "../../bin/loop/core/store.ts";
import { slugHasTicket } from "../../bin/loop/squad/plan-lines.ts";

const SS = join(import.meta.dir, "..", "..", "bin", "role", "squad-state.sh");
const temps: string[] = [];
afterEach(() => { for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true }); });

// A marked state root with project `p`, and `ticket_required` set to `value` when given.
function rig(value?: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "zzticket-")));
  temps.push(root);
  const squads = join(root, "p", "squads");
  mkdirSync(squads, { recursive: true });
  writeFileSync(join(root, ".loop-migrated"), "");
  const s = open(root);
  if (value) s.upsert("config", { project: "p", file: "limits.conf", key: "ticket_required" }, { value, observed_at: 1 });
  s.close();
  const file = join(squads, "s.json"), plan = join(squads, "s-x-plan.md");
  const env: Record<string, string | undefined> = { ...process.env, DS_STATE_ROOT: root, BACKEND: "true" };
  delete env.DS_LIMIT_TICKET_REQUIRED;
  const ss = (...args: string[]) => {
    const p = Bun.spawnSync([SS, ...args], { stdout: "pipe", stderr: "pipe", env });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  };
  ss(file, "set-framing", "t");
  const units = (f = file): any[] => JSON.parse(readFileSync(f, "utf8")).units;
  return { root, file, plan, ss, units, write: (...lines: string[]) => writeFileSync(plan, lines.join("\n") + "\n") };
}
const line = (id: string, title: string) => `${id} — ${title} — deps: none — Tier: standard`;

describe("the slug", () => {
  test("keeps a leading [ID] in lowercase, with the cap raised by what it takes", () => {
    const r = rig();
    r.write(line("U1", "[PRD-123] Fix the toast"), line("U2", "Fix the toast"), line("U3", "[#12] Fix the toast"), line("U4", "[WIP] Fix the toast"),
      line("U5", "[PRD-123] Extraordinarily complicated notification rendering"), line("U6", "Extraordinarily complicated notification rendering"));
    expect(r.ss(r.file, "register-plan", r.plan).code).toBe(0);
    const slugs = r.units().map((u) => u.slug);
    expect(slugs.slice(0, 4)).toEqual(["u1-prd-123-fix-the-toast", "u2-fix-the-toast", "u3-12-fix-the-toast", "u4-fix-the-toast"]);
    expect(slugs[5]).toBe("u6-extraordinarily-complicated-n");
    expect(slugs[4]).toBe("u5-prd-123-extraordinarily-complicated-n");
  });

  test("a slug registered earlier stays", () => {
    const r = rig();
    r.write(line("U1", "Fix the toast"));
    r.ss(r.file, "register-plan", r.plan);
    r.write(line("U1", "[PRD-123] Fix the toast"));
    expect(r.ss(r.file, "register-plan", r.plan).code).toBe(0);
    expect(r.units().map((u) => u.slug)).toEqual(["u1-fix-the-toast"]);
  });

  test("a hand-typed slug carries an ID after the unit id or at its start", () => {
    for (const s of ["u3-prd-123-fix-the-toast", "prd-123", "u3-12-fix", "PRD-9-x"]) expect([s, slugHasTicket(s)]).toEqual([s, true]);
    for (const s of ["u3-fix-the-toast", "u3", "fix-the-http-2-toast", "u3-2fa-login", "fix"]) expect([s, slugHasTicket(s)]).toEqual([s, false]);
  });
});

describe("register-plan and ticket_required", () => {
  const fixture = [line("U1", "[PRD-1] Ticketed by id"), line("U2", "Ticketed by link"), "  Link: https://tracker.example/issue/PRD-2", line("U3", "No ticket [PRD-3]")];

  test("on: refuses the whole plan, naming the ticketless line, also on a scratch copy of the state", () => {
    const r = rig("on");
    r.write(...fixture);
    const scratch = join(r.root, "scratch.json");
    copyFileSync(r.file, scratch);
    for (const f of [r.file, scratch]) {
      const res = r.ss(f, "register-plan", r.plan);
      expect(res.code).toBe(1);
      expect(res.err).toContain("ticket_required is on for p");
      expect(res.err).toContain(`line 4: ${fixture[3]}`);
      expect(res.err).not.toContain("line 1:");
      expect(res.err).not.toContain("line 2:");
      expect(r.units(f)).toEqual([]);
    }
  });

  test("on: a plan whose every unit has an [ID] or a Link: registers", () => {
    const r = rig("on");
    r.write(...fixture.slice(0, 3));
    expect(r.ss(r.file, "register-plan", r.plan).code).toBe(0);
    expect(r.units().map((u) => u.slug)).toEqual(["u1-prd-1-ticketed-by-id", "u2-ticketed-by-link"]);
  });

  test("off or unset: the ticketless plan registers", () => {
    for (const value of ["off", undefined]) {
      const r = rig(value);
      r.write(...fixture);
      expect(r.ss(r.file, "register-plan", r.plan).code).toBe(0);
      expect(r.units()).toHaveLength(3);
    }
  });
});

describe("add-unit and ticket_required", () => {
  test("on: refuses a new unit without --link or an [ID] slug; a registered one stays", () => {
    const r = rig("on");
    const res = r.ss(r.file, "add-unit", "fix-toast", "--tier", "standard", "--hold");
    expect(res.code).toBe(2);
    expect(res.err).toContain("'fix-toast' has no ticket");
    expect(r.units()).toEqual([]);
    expect(r.ss(r.file, "add-unit", "u1-prd-4-fix", "--tier", "standard", "--hold").code).toBe(0);
    expect(r.ss(r.file, "add-unit", "linked", "--tier", "standard", "--hold", "--link", "https://tracker.example/issue/PRD-5").code).toBe(0);
    expect(r.ss(r.file, "add-unit", "linked").code).toBe(0);
    expect(r.units().map((u) => u.slug)).toEqual(["u1-prd-4-fix", "linked"]);
  });

  test("off: a ticketless unit is added", () => {
    const r = rig("off");
    expect(r.ss(r.file, "add-unit", "fix-toast", "--tier", "standard", "--hold").code).toBe(0);
  });
});
